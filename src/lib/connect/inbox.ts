import { and, eq, inArray, lt } from "drizzle-orm";
import { appConnection, oceanInbox } from "@/db/schema";
import { db } from "@/lib/db";
import { fingerprint } from "@/lib/ocean/signature";
import { derivedKeys } from "@/lib/secrets";
import type { Tx } from "@/lib/team";

export type Failure = { ok: false; status: 400 | 404 | 409 | 422; code: string; message: string };
export type Outcome<T> = { ok: true; value: T; status?: 200 | 201 } | Failure;

const KEEP_MS = 90 * 86_400_000;
/** Daily (worker): a repeat later than this is a new request. */
export const cleanupInbox = (now = new Date()) => db.delete(oceanInbox).where(lt(oceanInbox.receivedAt, new Date(now.getTime() - KEEP_MS)));

class Undo extends Error {
  constructor(readonly failure: Failure) {
    super("undone");
  }
}

/** Runs `work` in one transaction and undoes all of it when it ends in a failure. */
export async function atomically<T>(work: (tx: Tx) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  try {
    return await db.transaction(async (tx) => {
      const outcome = await work(tx);
      if (!outcome.ok) throw new Undo(outcome);
      return outcome;
    });
  } catch (error) {
    if (error instanceof Undo) return error.failure;
    throw error;
  }
}

/**
 * Applies a request once per `source` and `id`: the same one again gets the first answer, another one under the same id
 * is refused. A failure leaves nothing behind, so it can be sent again. `work`'s value is stored: no personal data in it.
 * The id and the request are kept only as fingerprints under a key: a short note or an email used as an id could be
 * guessed from a plain hash.
 */
export async function once<T>(source: string, id: string, type: string, request: unknown, work: (tx: Tx) => Promise<Outcome<T>>): Promise<Outcome<T>> {
  // Under every key, the current one first: a retry after a rotation is still a retry.
  const prints = derivedKeys("ocean_inbox").map((key) => ({ eventId: fingerprint(key, [source, id]), requestHash: fingerprint(key, [type, request]) }));
  const [{ eventId, requestHash }, ...older] = prints;
  return atomically<T>(async (tx) => {
    // A copy sent at the same moment waits here until the first one is done.
    const [fresh] = await tx.insert(oceanInbox).values({ sourceId: source, eventId, type, requestHash, status: 0 }).onConflictDoNothing().returning({ eventId: oceanInbox.eventId });
    const stored = fresh ? older.map((p) => p.eventId) : [eventId];
    const [seen] = stored.length ? await tx.select().from(oceanInbox).where(and(eq(oceanInbox.sourceId, source), inArray(oceanInbox.eventId, stored))) : [];
    if (fresh && !seen) {
      const outcome = await work(tx);
      if (outcome.ok) await tx.update(oceanInbox).set({ status: outcome.status ?? 200, result: outcome.value }).where(and(eq(oceanInbox.sourceId, source), eq(oceanInbox.eventId, eventId)));
      return outcome;
    }
    if (fresh) await tx.delete(oceanInbox).where(and(eq(oceanInbox.sourceId, source), eq(oceanInbox.eventId, eventId)));
    // What it created was deleted since: a late repeat must not bring it back.
    if (seen?.status === 409) return { ok: false, status: 409, code: "erased_here", message: "What this request created was deleted" };
    if (!prints.some((p) => p.requestHash === seen?.requestHash)) return { ok: false, status: 422, code: "idempotency_key_reused", message: "This Idempotency-Key was used for another request" };
    return { ok: true, value: seen.result as T, status: seen.status as 200 | 201 };
  });
}

/** What an event of another app is answered: the result, or a final refusal that sending it again would not change. */
export type Reply<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409 | 422; code: string };
export const refused = <const S extends 400 | 404 | 409 | 422>(status: S, code: string) => ({ ok: false, status, code }) as const;
class RefusedReply extends Error {
  constructor(readonly reply: Extract<Reply<never>, { ok: false }>) {
    super("refused");
  }
}

/**
 * K29: applies an event of a connection once. A repeat, known by its id alone, gets the stored answer, also a refusal; an
 * exception leaves nothing behind, so the event can come again. Null: the connection is closed. It is held until the
 * end, so nothing is linked to one that a member closes meanwhile. No personal data in `work`'s value: it is stored.
 */
export async function receive<T>(connection: string, id: string, type: string, work: (tx: Tx) => Promise<Reply<T>>): Promise<{ repeated: boolean; reply: Reply<T> } | null> {
  const ids = derivedKeys("ocean_inbox").map((key) => fingerprint(key, [connection, id]));
  const [eventId, ...older] = ids;
  return db.transaction(async (tx) => {
    const [open] = await tx.select({ state: appConnection.state }).from(appConnection).where(eq(appConnection.id, connection)).for("share");
    if (open?.state !== "active") return null;
    const row = (one: string) => and(eq(oceanInbox.sourceId, connection), eq(oceanInbox.eventId, one));
    // A copy sent at the same moment waits here until the first one is done.
    const [fresh] = await tx.insert(oceanInbox).values({ sourceId: connection, eventId, type, requestHash: "", status: 0 }).onConflictDoNothing().returning({ eventId: oceanInbox.eventId });
    const stored = fresh ? older : [eventId];
    const [seen] = stored.length ? await tx.select().from(oceanInbox).where(and(eq(oceanInbox.sourceId, connection), inArray(oceanInbox.eventId, stored))) : [];
    if (seen) {
      if (fresh) await tx.delete(oceanInbox).where(row(eventId));
      return { repeated: true, reply: seen.status === 200 ? { ok: true, value: seen.result as T } : { ok: false, status: seen.status as 409, code: (seen.result as { code: string }).code } };
    }
    const reply = await tx
      .transaction(async (inner) => {
        const answer = await work(inner);
        if (!answer.ok) throw new RefusedReply(answer);
        return answer as Reply<T>;
      })
      .catch((error: unknown) => {
        if (error instanceof RefusedReply) return error.reply as Reply<T>;
        throw error;
      });
    await tx.update(oceanInbox).set(reply.ok ? { status: 200, result: reply.value } : { status: reply.status, result: { code: reply.code } }).where(row(eventId));
    return { repeated: false, reply };
  });
}
