import { afterEach, describe, expect, it, vi } from "vitest";
import { conversationFor, forgetAll, heldConversations, holdSentences, IDLE_MS, MAX_CONVERSATIONS, MAX_TTS_CHARS, openConversation, takePlace, takeSentence } from "@/lib/assistant/conversations";

vi.mock("@/lib/db", async () => (await import("@/test/fake-db")).fakeDb());
vi.mock("@/lib/live/sessions", () => ({ endSession: vi.fn(async () => true) }));

const open = (id: string, memberId = "m1", now = 0) => openConversation({ id, memberId, memberName: "Anna", locale: "pl", mode: "typed", liveSessionId: null, page: null, turnsLeft: 10 }, now);
afterEach(() => forgetAll());

describe("conversation store (SR-002, FR-032)", () => {
  it("binds each conversation to its member: another member's id is like an unknown one", () => {
    open("c1", "m1", 1);
    expect(conversationFor("c1", "m1", 2)?.id).toBe("c1");
    expect(conversationFor("c1", "m2", 2)).toBeNull();
    expect(conversationFor("nope", "m1", 2)).toBeNull();
    open("c2", "m1", 3);
    open("c3", "m2", 3);
    expect(takePlace("m1", 4)).toBeNull();
  });

  it("two places per member, counted from the first check on; idle conversations give theirs back", () => {
    const first = takePlace("m1", 1)!;
    const second = takePlace("m1", 1)!;
    expect(takePlace("m1", 1)).toBeNull();
    expect(takePlace("m2", 1)).not.toBeNull();
    open("c1", "m1", 1);
    first();
    second();
    open("c2", "m1", 1);
    expect(takePlace("m1", 2)).toBeNull();
    expect(takePlace("m1", IDLE_MS + 2)).not.toBeNull();
  });

  it("holds at most 100, dropping the least recently active", () => {
    for (let i = 0; i < MAX_CONVERSATIONS; i++) open(`c${i}`, "m1", i);
    conversationFor("c0", "m1", 500);
    open("new", "m1", 600);
    expect(heldConversations()).toBe(MAX_CONVERSATIONS);
    expect(conversationFor("c0", "m1", 601)).not.toBeNull();
    expect(conversationFor("c1", "m1", 601)).toBeNull();
  });

  it("forgets a conversation idle for 30 minutes", () => {
    open("c1", "m1", 0);
    expect(conversationFor("c1", "m1", IDLE_MS - 1)).not.toBeNull();
    expect(conversationFor("c1", "m1", 2 * IDLE_MS)).toBeNull();
    expect(heldConversations()).toBe(0);
  });
});

describe("sentences to speak (SR-009)", () => {
  it("each sequence number once, only server sentences marked speakable, 12 000 characters per conversation", async () => {
    const state = open("c1", "m1", Date.now());
    const [a, b] = holdSentences(state, [
      { text: "Masz trzy zadania.", speak: true },
      { text: "Reszta na ekranie.", speak: false },
    ]);
    expect([a.seq, b.seq]).toEqual([0, 1]);
    expect(await takeSentence("c1", "m2", 0)).toEqual({ ok: false, error: "not_found" });
    expect(await takeSentence("c1", "m1", 0)).toEqual({ ok: true, text: "Masz trzy zadania.", readback: false });
    expect(await takeSentence("c1", "m1", 0)).toEqual({ ok: false, error: "used" });
    expect(await takeSentence("c1", "m1", 1)).toEqual({ ok: false, error: "not_found" });
    expect(await takeSentence("c1", "m1", 9)).toEqual({ ok: false, error: "not_found" });
    state.ttsChars = MAX_TTS_CHARS - 5;
    const [c] = holdSentences(state, [{ text: "To już za dużo.", speak: true }]);
    expect(await takeSentence("c1", "m1", c.seq)).toEqual({ ok: false, error: "speech_limit" });
  });
});
