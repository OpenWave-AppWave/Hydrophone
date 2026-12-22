import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, deal, externalRef, note, oceanOutbox, pipelineStage } from "@/db/schema";
import { db } from "@/lib/db";
import { postEvent } from "@/lib/ocean/client";
import { buildEvent, type EventData, type EventType } from "@/lib/ocean/contract";
import { classify, LEASE_MS, nextAttemptAt, type Outcome } from "@/lib/ocean/delivery";
import { actorIsActive, type Result } from "@/lib/team";
import { knownCode, noteOutcome, peerOf } from "./connections";
import { client } from "./peer";
import { recordUrl } from "./receive";

// 017 (US3, US4): events on their way to the app a record came from, written by triggers and sent by the worker: every
// minute what is due, again after a failure (from 1 minute up to 6 hours apart, about 3 days), each time under the same id.

type Ref = EventData<"record.erased">["ref"];
type Row = typeof oceanOutbox.$inferSelect;
const AT_ONCE = 5;
const ROUND_MS = 50_000;
const KEEP_MS = 90 * 86_400_000;

/** What each event says, read when it is sent; null: nothing to say any more. */
const CONTENT: { [T in EventType]?: (row: Row) => Promise<EventData<T> | null> } = {
  "record.status": async (row) => {
    const [now] = await db
      .select({ ref: { type: externalRef.remoteType, id: externalRef.remoteId }, stage: { id: pipelineStage.id, name: pipelineStage.name }, state: pipelineStage.kind, amountMinor: deal.amountMinor, currency: deal.currency })
      .from(deal)
      .innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId))
      .innerJoin(externalRef, and(eq(externalRef.localId, deal.id), eq(externalRef.localType, "deal"), eq(externalRef.connectionId, row.connectionId), isNull(externalRef.erasedAt), sql`${externalRef.status}->>'erasedBy' is distinct from 'remote'`))
      .where(eq(deal.id, row.subjectId));
    return now ? { ...now, ref: now.ref as Ref, currency: now.amountMinor === null ? null : now.currency, deal: { id: row.subjectId, url: recordUrl("deals", row.subjectId) }, changedAt: row.occurredAt.toISOString() } : null;
  },
  "recording.status": async (row) => {
    const { recordingId, code } = row.params as { recordingId: string; code: string | null };
    const [now] = await db.select({ personId: note.personId }).from(note).where(eq(note.id, row.subjectId));
    return now?.personId ? { recordingId, state: code ? "failed" : "stored", url: `${recordUrl("people", now.personId)}#note-${row.subjectId}`, code } : null;
  },
  "record.erased": async (row) => ({ scope: row.subjectType as "person" | "deal" | "recording", ref: { type: row.subjectType as Ref["type"], id: row.subjectId }, peer: (row.params as { peer: Ref }).peer }),
};

/** Takes what is due, so that no other process sends it for two minutes. The attempt counts from here on (K10). */
function claim(connectionId: string): Promise<Row[]> {
  const now = new Date();
  const free = and(
    eq(oceanOutbox.state, "pending"),
    lte(oceanOutbox.nextAttemptAt, now),
    or(isNull(oceanOutbox.notBefore), lte(oceanOutbox.notBefore, now)),
    or(isNull(oceanOutbox.leaseUntil), lte(oceanOutbox.leaseUntil, now)),
    eq(oceanOutbox.connectionId, connectionId),
  );
  const due = db.select({ id: oceanOutbox.id }).from(oceanOutbox).where(free).orderBy(asc(oceanOutbox.nextAttemptAt)).limit(AT_ONCE).for("update", { skipLocked: true });
  return db
    .update(oceanOutbox)
    .set({ attempts: sql`${oceanOutbox.attempts} + 1`, leaseUntil: new Date(now.getTime() + LEASE_MS), leaseToken: randomUUID() })
    .where(inArray(oceanOutbox.id, due))
    .returning();
}

async function finish(row: Row, outcome: Outcome<EventType> | { kind: "gone" }) {
  const now = new Date();
  // Only while it is ours: after the lease another process may have sent it.
  const ours = and(eq(oceanOutbox.id, row.id), eq(oceanOutbox.leaseToken, row.leaseToken!));
  const free = { leaseUntil: null, leaseToken: null };
  // It waits for the next connection with that app (`takeOver`).
  if (outcome.kind === "closed") return db.update(oceanOutbox).set(free).where(ours);
  const next = outcome.kind === "retry" ? nextAttemptAt(row.attempts, now, outcome.retryAfterS) : null;
  const change = next
    ? { nextAttemptAt: next, errorCode: outcome.kind === "retry" ? knownCode(outcome.code) : null }
    : { finishedAt: now, state: outcome.kind === "delivered" ? ("delivered" as const) : outcome.kind === "retry" ? ("dead" as const) : ("rejected" as const), errorCode: outcome.kind === "delivered" ? null : "code" in outcome ? knownCode(outcome.code) : outcome.kind };
  await db.update(oceanOutbox).set({ ...change, ...free }).where(ours);
  // A state that got through makes an earlier one that did not pointless.
  if (outcome.kind === "delivered" && row.type === "record.status") await db.delete(oceanOutbox).where(and(eq(oceanOutbox.connectionId, row.connectionId), eq(oceanOutbox.subjectId, row.subjectId), eq(oceanOutbox.type, row.type), eq(oceanOutbox.state, "dead")));
}

async function send(row: Row) {
  const type = row.type as EventType;
  const peer = await peerOf(row.connectionId);
  if (!peer) {
    await finish(row, { kind: "closed" });
    return "closed" as const;
  }
  const data = await (CONTENT[type] as (row: Row) => Promise<EventData<EventType> | null>)(row);
  if (!data) return void (await finish(row, { kind: "gone" }));
  const event = buildEvent({ id: row.id, type, origin: "hydrophone", actor: null, occurredAt: row.occurredAt, data });
  if (!event.ok) return void (await finish(row, { kind: "rejected", code: "invalid" }));
  const outcome = classify(type, await postEvent(client, peer, row.id, event.body));
  await finish(row, outcome);
  // Refused because of that one record: the connection itself works.
  if (outcome.kind !== "rejected") await noteOutcome(row.connectionId, outcome);
  return outcome.kind === "closed" ? ("closed" as const) : undefined;
}

async function deliverTo(connectionId: string): Promise<number> {
  let sent = 0;
  // The rest in the next run: the worker starts it only when this one is over, for the other app too.
  const until = Date.now() + ROUND_MS;
  while (Date.now() < until) {
    const rows = await claim(connectionId);
    if (!rows.length) return sent;
    sent += rows.length;
    const outcomes = await Promise.all(
      rows.map((row) =>
        send(row).catch(async (error: unknown) => {
          // Never the message: it could carry the content. Unsettled (the database is away), it is free after its lease.
          console.error(`ocean-outbox: ${row.type} failed (${error instanceof Error ? error.name : "unknown"})`);
          await finish(row, { kind: "retry", code: "internal", retryAfterS: null }).catch(() => {});
        }),
      ),
    );
    if (outcomes.includes("closed")) return sent;
  }
  return sent;
}

/** Every minute (worker): sends what is due, to each app on its own, so that one that hangs does not hold up the other. */
export async function deliverEvents(): Promise<number> {
  const open = await db.select({ id: appConnection.id }).from(appConnection).where(eq(appConnection.state, "active"));
  return (await Promise.all(open.map(({ id }) => deliverTo(id)))).reduce((a, b) => a + b, 0);
}

/** "Send again": what was given up starts anew, as a new event (the other app may know the old id) and with the state of now. */
export async function sendAgain(memberId: string, connectionId: string): Promise<Result<{ count: number }>> {
  if (!z.uuid().safeParse(connectionId).success) return { ok: false, error: "invalid" };
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "unauthorized" };
    const dead = await tx.delete(oceanOutbox).where(and(eq(oceanOutbox.connectionId, connectionId), eq(oceanOutbox.state, "dead"))).returning();
    const now = new Date();
    // `onConflictDoNothing`: a newer state of the same deal already waits, or the same one was given up twice.
    if (dead.length) await tx.insert(oceanOutbox).values(dead.map(({ type, subjectType, subjectId, params }) => ({ connectionId, type, subjectType, subjectId, params, actorId: null, occurredAt: now, nextAttemptAt: now }))).onConflictDoNothing();
    return { ok: true, count: dead.length };
  });
}

/**
 * Daily (worker): a deletion must not be given up on after three days, for example because the other app is older; then
 * what is settled and old goes.
 */
export async function cleanupOutbox(now = new Date()) {
  await db
    .update(oceanOutbox)
    .set({ state: "pending", attempts: 0, nextAttemptAt: now, errorCode: null, finishedAt: null })
    .where(and(eq(oceanOutbox.type, "record.erased"), or(eq(oceanOutbox.state, "dead"), and(eq(oceanOutbox.state, "rejected"), eq(oceanOutbox.errorCode, "unsupported")))));
  await db.delete(oceanOutbox).where(and(ne(oceanOutbox.state, "pending"), lt(oceanOutbox.finishedAt, new Date(now.getTime() - KEEP_MS))));
}
