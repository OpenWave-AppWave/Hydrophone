import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assistantConversation, liveSession, user } from "@/db/schema";
import { db } from "@/lib/db";
import { secondsUsedToday } from "@/lib/live/settings";
import { createMember } from "@/lib/team";
import { consumeTicket, hashTicket, recordMeasured } from "@/relay/ticket";

let memberId = "";
const t = randomBytes(3).toString("hex");

/** A relay session row with a fresh ticket; `expired`: its 30 s are over. */
async function ticketFor(owner: string, { expired = false, ended = false, purpose = "note" as "note" | "assistant" } = {}) {
  const ticket = randomBytes(32).toString("base64url");
  const [row] = await db
    .insert(liveSession)
    .values({
      memberId: owner,
      reservedSeconds: 60,
      transport: "relay",
      language: "pl",
      purpose,
      ticketHash: hashTicket(ticket),
      ticketExpiresAt: sql`now() + make_interval(secs => ${expired ? -1 : 30})`,
      endedAt: ended ? new Date() : null,
    })
    .returning({ id: liveSession.id });
  return { ticket, id: row.id };
}

beforeAll(async () => {
  const created = await createMember(`relay.${t}@db-test.example`, "Relay", `db-test-${randomBytes(8).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  memberId = created.userId;
});

afterAll(async () => {
  await db.$client.end();
});

describe("consumeTicket (SR-010)", () => {
  it("returns the purpose stored on the row (014, SR-014)", async () => {
    const { ticket } = await ticketFor(memberId, { purpose: "assistant" });
    expect((await consumeTicket(ticket))?.purpose).toBe("assistant");
  });

  it("015: an assistant session carries its conversation and engine", async () => {
    const { ticket, id } = await ticketFor(memberId, { purpose: "assistant" });
    const [conversation] = await db.insert(assistantConversation).values({ memberId, mode: "voice", engine: "realtime", liveSessionId: id }).returning({ id: assistantConversation.id });
    expect(await consumeTicket(ticket)).toMatchObject({ id, purpose: "assistant", conversationId: conversation.id, engine: "realtime" });
  });

  it("succeeds once and only once under two concurrent calls", async () => {
    const { ticket, id } = await ticketFor(memberId);
    const results = await Promise.all([consumeTicket(ticket), consumeTicket(ticket)]);
    expect(results.filter(Boolean)).toEqual([{ id, memberId, reservedSeconds: 60, language: "pl", purpose: "note", conversationId: null, engine: null }]);
    expect(await consumeTicket(ticket)).toBeNull();
    const [row] = await db.select().from(liveSession).where(eq(liveSession.id, id));
    expect(row.ticketHash).toBeNull();
    expect(row.connectedAt).not.toBeNull();
  });

  it("refuses an expired ticket, one of an ended session and one of a deactivated member", async () => {
    expect(await consumeTicket((await ticketFor(memberId, { expired: true })).ticket)).toBeNull();
    expect(await consumeTicket((await ticketFor(memberId, { ended: true })).ticket)).toBeNull();
    const other = await createMember(`relay.gone.${t}@db-test.example`, "Gone", `db-test-${randomBytes(8).toString("hex")}`);
    if (!other.ok) throw new Error(other.error);
    const { ticket } = await ticketFor(other.userId);
    await db.update(user).set({ deactivatedAt: new Date() }).where(eq(user.id, other.userId));
    expect(await consumeTicket(ticket)).toBeNull();
  });

  it("writes the measured seconds, capped at the reservation, and usage counts them", async () => {
    const before = await secondsUsedToday(memberId);
    const { ticket, id } = await ticketFor(memberId);
    expect(await consumeTicket(ticket)).not.toBeNull();
    await recordMeasured(id, 4.2);
    expect((await db.select({ m: liveSession.measuredSeconds }).from(liveSession).where(eq(liveSession.id, id)))[0].m).toBe(5);
    expect(await secondsUsedToday(memberId)).toBe(before + 5);
    await recordMeasured(id, 900);
    expect((await db.select({ m: liveSession.measuredSeconds }).from(liveSession).where(eq(liveSession.id, id)))[0].m).toBe(60);
  });
});
