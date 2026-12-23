import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/assistant/[id]/relay/route";
import { assistantConversation, session, task, voiceChange } from "@/db/schema";
import { forgetAll, noteForModel, openConversation } from "@/lib/assistant/conversations";
import { COST_CAP_USD } from "@/lib/assistant/realtime";
import { signRelayRequest } from "@/lib/assistant/relay-auth";
import { fallback, heard, recordFallback, reply, start, TAP_NOTES, tool, turn } from "@/lib/assistant/relay-ops";
import { db } from "@/lib/db";
import { createMember, deactivateMember } from "@/lib/team";
import { signedIn } from "@/test/signed-in";

vi.stubEnv("ENCRYPTION_KEYS", process.env.ENCRYPTION_KEYS ?? `k1:${Buffer.alloc(32, 7).toString("base64")}`);
const t = randomBytes(3).toString("hex");
let me = "";
let other = "";

async function member(label: string) {
  const created = await createMember(`relayops.${label}.${t}@db-test.example`, `Relay ${label}`, `db-test-${randomBytes(8).toString("hex")}`);
  if (!created.ok) throw new Error(created.error);
  return created.userId;
}
/** A realtime conversation in memory with its row, as the open route makes it. */
async function conversation(memberId = me, engine: "realtime" | "cascaded" = "realtime") {
  const [row] = await db.insert(assistantConversation).values({ memberId, mode: "voice", engine }).returning({ id: assistantConversation.id });
  return openConversation({ id: row.id, memberId, memberName: "Jan Testowy", locale: "pl", mode: "voice", liveSessionId: null, page: null, turnsLeft: 100, engine, sessionId: (await signedIn(memberId)).sessionId });
}
const toolOp = (name: string, args: unknown) => ({ op: "tool" as const, memberId: me, seq: 1, callId: "call_1", name, arguments: JSON.stringify(args) });
const title = () => `Zadzwonić do Kowalskiego ${randomBytes(3).toString("hex")}`;
async function propose(state: Awaited<ReturnType<typeof conversation>>, name = title()) {
  const answer = await tool(state, me, toolOp("propose_create_task", { title: name, due: "2026-12-24", dueTime: "10:00" }));
  if (!answer.readBack) throw new Error("no read-back");
  return { ...answer.readBack, name };
}
const taskRows = (name: string) => db.select({ id: task.id }).from(task).where(eq(task.title, name));

beforeAll(async () => {
  me = await member("me");
  other = await member("other");
});
afterAll(async () => {
  forgetAll();
  await db.$client.end();
});

describe("schema (T004)", () => {
  it("defaults to cascaded with no fallback and no cost; refuses unknown engines, reasons and negative cost", async () => {
    const [row] = await db.insert(assistantConversation).values({ memberId: me, mode: "voice" }).returning();
    expect(row).toMatchObject({ engine: "cascaded", fallbackReason: null, fallbackAt: null, realtimeCost: 0 });
    await expect(db.execute(`update assistant_conversation set engine = 'turbo' where id = '${row.id}'`)).rejects.toThrow();
    await expect(db.execute(`update assistant_conversation set fallback_reason = 'gremlins' where id = '${row.id}'`)).rejects.toThrow();
    await expect(db.execute(`update assistant_conversation set realtime_cost = -1 where id = '${row.id}'`)).rejects.toThrow();
  });
});

describe("relay ops (FR-009, FR-013–FR-015, SR-004)", () => {
  it("start: 014's prompt plus the realtime rules, 014's tools, the locale", async () => {
    const state = await conversation();
    const answer = start(state, new Date("2026-12-19T09:00:00Z"));
    expect(answer.instructions).toContain("Hydrophone assistant");
    expect(answer.instructions).toContain("Nigdy nie mów, że zmiana jest zapisana");
    expect(answer.locale).toBe("pl");
    expect(answer.tools.map((t) => t.name)).toContain("propose_create_task");
    expect(answer.tools.every((t) => t.type === "function")).toBe(true);
  });

  it("a voice 'tak' confirms only after a matched read-back was heard; written with assistant history and Undo", async () => {
    const state = await conversation();
    const { pendingId, text, name } = await propose(state);
    // Before the read-back played: a normal turn, nothing written (and it counts).
    expect((await turn(state, me, "tak"))?.action).toBe("respond");
    expect(await taskRows(name)).toHaveLength(0);
    expect(heard(state, me, { op: "heard", memberId: me, seq: 2, pendingId, transcript: text })).toEqual({ voice: true, events: [] });
    const answer = await turn(state, me, "tak");
    expect(answer?.action).toBe("confirmed");
    expect(answer?.notes.at(-1)).toMatch(/It is saved/);
    const card = answer?.events.find((e) => e.type === "card");
    expect(card).toMatchObject({ card: { kind: "applied", pendingId } });
    const [created] = await taskRows(name);
    const [history] = await db.select({ source: voiceChange.source, via: voiceChange.confirmedVia }).from(voiceChange).where(and(eq(voiceChange.recordId, created.id), eq(voiceChange.conversationId, state.id)));
    expect(history).toEqual({ source: "assistant", via: "voice" });
    // "cofnij" within 30 s undoes it (014's rule), as an acknowledged turn.
    expect((await turn(state, me, "cofnij"))?.action).toBe("undone");
    expect(await taskRows(name)).toHaveLength(0);
  });

  it("a paraphrased read-back makes the change tap-only: 'tak' writes nothing and is said back as a note", async () => {
    const state = await conversation();
    const { pendingId, text, name } = await propose(state);
    const answer = heard(state, me, { op: "heard", memberId: me, seq: 2, pendingId, transcript: text.replace("10:00", "11:00").replace("24", "25") });
    expect(answer.voice).toBe(false);
    expect(answer.events).toEqual([{ type: "pending", pending: expect.objectContaining({ id: pendingId, requiresTap: true }) }]);
    const said = await turn(state, me, "tak");
    expect(said).toMatchObject({ action: "refused" });
    expect(said?.notes.at(-1)).toMatch(/only be confirmed by tapping/);
    expect(await taskRows(name)).toHaveLength(0);
    expect(state.pending?.id).toBe(pendingId);
  });

  it("'nie' cancels; a goodbye ends; matcher turns are not counted", async () => {
    const state = await conversation();
    const { pendingId, name } = await propose(state);
    const turns = async () => (await db.select({ turns: assistantConversation.turns }).from(assistantConversation).where(eq(assistantConversation.id, state.id)))[0].turns;
    const before = await turns();
    const cancelled = await turn(state, me, "nie");
    expect(cancelled?.action).toBe("cancelled");
    expect(cancelled?.events).toContainEqual({ type: "card", card: { kind: "cancelled", pendingId, reason: "cancelled" } });
    expect(await taskRows(name)).toHaveLength(0);
    const bye = await turn(state, me, "Dzięki, to wszystko.");
    expect(bye?.action).toBe("goodbye");
    expect(bye?.events.at(-1)).toMatchObject({ type: "done", ended: "goodbye" });
    expect(await turns()).toBe(before);
  });

  it("taps reach the model as notes with the next turn, once", async () => {
    const state = await conversation();
    noteForModel(state, TAP_NOTES.confirmed);
    expect((await turn(state, me, "a co dalej"))?.notes).toEqual([TAP_NOTES.confirmed]);
    expect((await turn(state, me, "i jeszcze"))?.notes).toEqual([]);
    // A cascaded conversation (or one that fell back) collects none.
    const cascaded = await conversation(me, "cascaded");
    noteForModel(cascaded, TAP_NOTES.cancelled);
    expect(cascaded.notes).toEqual([]);
  });

  it("tool: refused past three calls in a turn (toolsExhausted); an invalid name is 014's refusal", async () => {
    const state = await conversation();
    await turn(state, me, "zadania");
    for (let i = 0; i < 3; i++) expect((await tool(state, me, toolOp("list_tasks", { window: "today" }))).toolsExhausted).toBe(i === 2);
    const fourth = await tool(state, me, toolOp("list_tasks", { window: "today" }));
    expect(fourth.output).toContain("tool_limit");
    expect(fourth.toolsExhausted).toBe(true);
    await turn(state, me, "inne");
    expect((await tool(state, me, toolOp("no_such_tool", {}))).output).toContain("unknown_tool");
  });

  it("reply: records the words, captions as 014 say events, the cost on the row and the cap", async () => {
    const state = await conversation();
    const first = await reply(state, me, { op: "reply", memberId: me, seq: 1, responseId: "r1", text: "Masz trzy szanse. Razem siedemdziesiąt dwa tysiące.", readBack: null, costUsd: 0.5 });
    expect(first.capReached).toBe(false);
    expect(first.events).toEqual([{ type: "say", seq: 0, text: "Masz trzy szanse. Razem siedemdziesiąt dwa tysiące.", readback: false, speak: false }]);
    expect(state.history.at(-1)?.message).toEqual({ role: "assistant", content: "Masz trzy szanse. Razem siedemdziesiąt dwa tysiące." });
    expect((await reply(state, me, { op: "reply", memberId: me, seq: 2, responseId: "r2", text: "", readBack: null, costUsd: COST_CAP_USD - 0.5 })).capReached).toBe(true);
    const [row] = await db.select({ cost: assistantConversation.realtimeCost }).from(assistantConversation).where(eq(assistantConversation.id, state.id));
    expect(row.cost).toBeCloseTo(COST_CAP_USD, 6);
  });

  it("fallback: the first reason and time stay; the conversation runs cascaded from then on", async () => {
    const state = await conversation();
    await fallback(state, "upstream_closed");
    await recordFallback(state.id, "cost_cap");
    const [row] = await db.select({ reason: assistantConversation.fallbackReason, at: assistantConversation.fallbackAt }).from(assistantConversation).where(eq(assistantConversation.id, state.id));
    expect(row.reason).toBe("upstream_closed");
    expect(row.at).not.toBeNull();
    expect(state.fellBack).toBe(true);
  });
});

describe("internal route (SR-001)", () => {
  const call = (id: string, body: Record<string, unknown>, { sign = true, headers = {} as Record<string, string>, at = Date.now() } = {}) => {
    const raw = JSON.stringify(body);
    return POST(
      new Request(`http://web:3000/api/assistant/${id}/relay`, {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)), host: "web:3000", ...(sign && { "x-relay-signature": signRelayRequest(id, Number(body.seq), raw, at) }), ...headers },
        body: raw,
      }),
      { params: Promise.resolve({ id }) } as never,
    );
  };

  it("answers a signed op of the member's realtime conversation, no-store; everything else is a bare 404", async () => {
    const state = await conversation();
    const ok = await call(state.id, { op: "turn", memberId: me, seq: 1, text: "Ile mam szans?" });
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-store");
    expect((await ok.json()).action).toBe("respond");
    const refusals = [
      // replayed and lower seq
      await call(state.id, { op: "turn", memberId: me, seq: 1, text: "x" }),
      // unsigned
      await call(state.id, { op: "turn", memberId: me, seq: 5, text: "x" }, { sign: false }),
      // expired
      await call(state.id, { op: "turn", memberId: me, seq: 6, text: "x" }, { at: Date.now() - 120_000 }),
      // through a proxy or from a browser
      await call(state.id, { op: "turn", memberId: me, seq: 7, text: "x" }, { headers: { "x-real-ip": "1.2.3.4" } }),
      await call(state.id, { op: "turn", memberId: me, seq: 8, text: "x" }, { headers: { origin: "http://localhost:3003" } }),
      // another member's id for this conversation
      await call(state.id, { op: "turn", memberId: other, seq: 9, text: "x" }),
      // an unknown op
      await call(state.id, { op: "write", memberId: me, seq: 10 }),
    ];
    for (const response of refusals) {
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("");
    }
    // A cascaded conversation has no relay route.
    const cascaded = await conversation(me, "cascaded");
    expect((await call(cascaded.id, { op: "start", memberId: me, seq: 1 })).status).toBe(404);
    // After a fallback neither.
    expect((await call(state.id, { op: "fallback", memberId: me, seq: 11, reason: "stalled", retryText: null })).status).toBe(200);
    expect((await call(state.id, { op: "start", memberId: me, seq: 12 })).status).toBe(404);
  });

  it("ends with the access: a change waiting for a spoken yes is not written after the session or the member is gone", async () => {
    const gone = await member("gone");
    for (const end of [(id: string) => db.delete(session).where(eq(session.id, id)), () => deactivateMember(me, gone)]) {
      const state = await conversation(gone);
      expect((await call(state.id, { op: "start", memberId: gone, seq: 1 })).status).toBe(200);
      const name = title();
      const args = JSON.stringify({ title: name, due: "2026-12-24", dueTime: "10:00" });
      const { readBack } = await (await call(state.id, { op: "tool", memberId: gone, seq: 2, callId: "call_1", name: "propose_create_task", arguments: args })).json();
      expect(readBack).toBeTruthy();
      await end(state.sessionId as string);
      expect((await call(state.id, { op: "turn", memberId: gone, seq: 3, text: "Tak" })).status).toBe(404);
      expect(state.turn).toBe(0);
      expect(await taskRows(name)).toEqual([]);
    }
  });
});
