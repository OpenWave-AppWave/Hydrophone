import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolCall } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import type { PendingChange } from "@/lib/assistant/confirm";
import type * as Conversations from "@/lib/assistant/conversations";
import { forgetAll, openConversation } from "@/lib/assistant/conversations";
import type { AssistantEvent } from "@/lib/assistant/events";
import { MAX_REQUESTS, runTurn } from "@/lib/assistant/loop";
import type * as Tools from "@/lib/assistant/tools";

vi.mock("@/lib/db", async () => (await import("@/test/fake-db")).fakeDb());
vi.mock("@/lib/team", async (original) => ({ ...(await original<object>()), actorIsActive: async () => true }));
vi.mock("@/lib/live/sessions", () => ({ endSession: vi.fn(async () => true) }));
vi.mock("@/lib/ai/settings", () => ({ aiConfig: async () => ({ assistant: { provider: "openrouter", model: "anthropic/claude-haiku-5.5", key: "sk-or" } }) }));
const counters = vi.fn(async () => undefined);
const begin = vi.fn();
vi.mock("@/lib/assistant/conversations", async (original) => {
  const real = await original<typeof Conversations>();
  return {
    ...real,
    addCounters: (...args: unknown[]) => counters(...(args as [])),
    beginTurn: async (id: string, memberId: string) => {
      begin(id);
      const state = real.conversationFor(id, memberId)!;
      if (state.turn >= 2 && state.memberName === "Limit") return { ok: false, error: "turn_limit" };
      state.turn += 1;
      state.turnTools = 0;
      state.turnsLeft = 7;
      return { ok: true, turnsLeft: 7 };
    },
  };
});
const tool = vi.fn();
vi.mock("@/lib/assistant/tools", async (original) => ({ ...(await original<typeof Tools>()), runTool: (...args: unknown[]) => tool(...args) }));

const PENDING: PendingChange = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "move_deal",
  targets: [],
  rows: [{ record: "Acme", field: "stage", before: "Lead", after: "Negocjacje" }],
  requiresTap: false,
  data: { kind: "move_deal", id: "d", from: "s1", to: "s2", lostReason: null },
  readback: "",
  createdAt: 0,
  expiresAt: 0,
  heardAt: null,
};
const call = (name: string, args: unknown = {}): ToolCall => ({ id: `c${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } });
type Reply = { content: string; toolCalls: ToolCall[]; cost: number };

function run(text: string, replies: (Reply | Error)[], via: "voice" | "typed" = "voice", name = "Anna") {
  openConversation({ id: "c1", memberId: "m1", memberName: name, locale: "pl", mode: "voice", liveSessionId: null, page: null, turnsLeft: 8 });
  const events: AssistantEvent[] = [];
  const sent: { toolChoice?: string; messages: unknown[] }[] = [];
  const chat = vi.fn(async (_t: unknown, _m: string, messages: unknown[], _tools: unknown, options: { toolChoice?: string } = {}) => {
    sent.push({ toolChoice: options.toolChoice, messages: [...messages] });
    const reply = replies.shift() ?? { content: "Koniec.", toolCalls: [], cost: 0 };
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const done = runTurn("c1", "m1", text, via, (e) => events.push(e), { chat: chat as never });
  return { done, events, sent, chat };
}

beforeEach(() => {
  tool.mockReset();
  tool.mockImplementation(async (_ctx: unknown, name: string) => (name.startsWith("propose") ? { data: { pending: true }, pending: { ...PENDING }, kind: "propose" } : { data: { count: 2 }, kind: "read" }));
  counters.mockClear();
  begin.mockClear();
});
afterEach(() => forgetAll());

describe("runTurn (FR-011)", () => {
  it("runs the tools, sends their data back as untrusted tool messages and speaks the answer", async () => {
    const r = run("Co mam dziś do zrobienia?", [{ content: "", toolCalls: [call("list_tasks", { window: "today" })], cost: 0.001 }, { content: "Masz dwa zadania na dziś.", toolCalls: [], cost: 0.002 }]);
    await r.done;
    expect(r.sent.map((s) => s.toolChoice)).toEqual(["auto", "auto"]);
    const toolMessage = r.sent[1].messages.at(-1) as { role: string; content: string };
    expect(toolMessage).toMatchObject({ role: "tool", content: '<tool_data untrusted="true">{"count":2}</tool_data>' });
    expect(r.events).toEqual([
      { type: "tool", name: "list_tasks", kind: "read" },
      { type: "say", seq: 0, text: "Masz dwa zadania na dziś.", readback: false, speak: true },
      { type: "done", turnsLeft: 7 },
    ]);
    expect(counters).toHaveBeenCalledWith("c1", { toolCalls: 1, llmCost: 0.003 });
  });

  it("caps tool calls at 3 per turn: the rest get tool_limit and the next request has tool_choice none", async () => {
    const five = Array.from({ length: 5 }, () => call("list_tasks"));
    const r = run("flood", [{ content: "", toolCalls: five, cost: 0 }, { content: "Za dużo naraz.", toolCalls: [], cost: 0 }]);
    await r.done;
    expect(tool).toHaveBeenCalledTimes(3);
    expect(r.sent[1].toolChoice).toBe("none");
    const limited = (r.sent[1].messages as { role: string; content?: string }[]).filter((m) => m.role === "tool" && m.content?.includes("tool_limit"));
    expect(limited).toHaveLength(2);
  });

  it("caps model requests at 4, the last with tool_choice none", async () => {
    const r = run("ciągle narzędzia", Array.from({ length: 6 }, () => ({ content: "", toolCalls: [call("list_tasks")], cost: 0 })));
    await r.done;
    expect(r.chat).toHaveBeenCalledTimes(MAX_REQUESTS);
    expect(r.sent.at(-1)!.toolChoice).toBe("none");
  });

  it("a propose turn drops the model's text and answers with the read-back (FR-019)", async () => {
    const r = run("Przesuń Acme do negocjacji", [{ content: "", toolCalls: [call("propose_move_deal")], cost: 0 }, { content: "Zrobione, przesunąłem!", toolCalls: [], cost: 0 }]);
    await r.done;
    const says = r.events.filter((e) => e.type === "say");
    expect(says.map((e) => e.text).join(" ")).toBe("Przesunąć szansę Acme z etapu Lead do Negocjacje? Powiedz »tak« albo dotknij Potwierdź.");
    expect(says.every((e) => e.readback)).toBe(true);
    expect(r.events.find((e) => e.type === "pending")).toMatchObject({ pending: { kind: "move_deal", requiresTap: false } });
    // The model learns only that a change waits.
    expect((r.sent[1].messages.at(-1) as { content: string }).content).toContain('"pending":true');
  });

  it("maps provider errors and timeouts to a code and a template sentence; the conversation continues", async () => {
    const r = run("stall.", [new AiError("timeout")]);
    await r.done;
    expect(r.events).toEqual([
      { type: "error", code: "timeout" },
      { type: "say", seq: 0, text: "Nie zdążyłem odpowiedzieć, spróbuj jeszcze raz.", readback: false, speak: true },
      { type: "done", turnsLeft: 7 },
    ]);
  });

  it("arguments refused twice in a turn end it with invalid_output", async () => {
    tool.mockResolvedValue({ data: { error: "invalid_arguments" }, invalid: true, kind: "read" });
    const r = run("coś", [{ content: "", toolCalls: [call("list_tasks"), call("list_tasks")], cost: 0 }]);
    await r.done;
    expect(r.events.find((e) => e.type === "error")).toEqual({ type: "error", code: "invalid_output" });
  });
});

describe("matcher turns and limits (FR-020, FR-008, FR-032)", () => {
  it("a goodbye ends the conversation without a model call or a counted turn", async () => {
    const r = run("Dzięki, to wszystko.", []);
    await r.done;
    expect(r.chat).not.toHaveBeenCalled();
    expect(begin).not.toHaveBeenCalled();
    expect(r.events.at(-1)).toEqual({ type: "done", turnsLeft: 8, ended: "goodbye" });
  });

  it("noise under 2 characters is dropped; typed tak never confirms", async () => {
    const noise = run(" a ", []);
    await noise.done;
    expect(noise.events).toEqual([{ type: "done", turnsLeft: 8 }]);
    forgetAll();
    const typed = run("tak", [{ content: "Tego jeszcze nie umiem.", toolCalls: [], cost: 0 }], "typed");
    await typed.done;
    expect(typed.chat).toHaveBeenCalledTimes(1);
    expect(begin).toHaveBeenCalled();
  });

  it("the turn limit ends a voice conversation with a notice", async () => {
    const r = run("pierwsze", [], "voice", "Limit");
    await r.done;
    forgetAll();
    const state = openConversation({ id: "c1", memberId: "m1", memberName: "Limit", locale: "pl", mode: "voice", liveSessionId: null, page: null, turnsLeft: 0 });
    state.turn = 2;
    const events: AssistantEvent[] = [];
    await runTurn("c1", "m1", "kolejne pytanie", "voice", (e) => events.push(e));
    expect(events).toContainEqual({ type: "card", card: { kind: "notice", code: "turn_limit" } });
    expect(events.at(-1)).toMatchObject({ type: "done", ended: "limit" });
  });
});
