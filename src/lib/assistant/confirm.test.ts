import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetAll, openConversation } from "@/lib/assistant/conversations";
import { confirmPending, HEARD_WINDOW_MS, markHeard, PENDING_MS, type PendingChange, pendingFor, proposeChange, readBack, requireTap, undoAssistantChange } from "@/lib/assistant/confirm";
import { forged } from "@/test/forge";

vi.stubEnv("ENCRYPTION_KEYS", `k1:${Buffer.alloc(32, 7).toString("base64")}`);
vi.mock("@/lib/db", async () => (await import("@/test/fake-db")).fakeDb());
vi.mock("@/lib/team", async (original) => ({ ...(await original<object>()), actorIsActive: async () => true }));
vi.mock("@/lib/live/sessions", () => ({ endSession: vi.fn(async () => true) }));
const apply = vi.fn(async () => ({ stamps: [], changeIds: [] }));
vi.mock("@/lib/assistant/changes", async (original) => ({ ...(await original<typeof import("@/lib/assistant/changes")>()), applyChange: (...args: unknown[]) => apply(...(args as [])), countWrite: async () => undefined }));

const move = (id: string, extra: Partial<PendingChange> = {}): PendingChange => ({
  id,
  kind: "move_deal",
  targets: [],
  rows: [{ record: "Acme – wdrożenie", field: "stage", before: "Kwalifikacja", after: "Negocjacje" }],
  requiresTap: false,
  data: { kind: "move_deal", id: "d", from: "s1", to: "s2", lostReason: null },
  readback: "",
  createdAt: 0,
  expiresAt: 0,
  heardAt: null,
  ...extra,
});
const ID = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const T = Date.now();
const C = "33333333-3333-4333-8333-333333333333";
let state: ReturnType<typeof openConversation>;
beforeEach(() => {
  apply.mockClear();
  state = openConversation({ id: C, memberId: "m1", memberName: "Anna", locale: "pl", mode: "voice", liveSessionId: null, page: null, turnsLeft: 9 }, T + 1_000);
});
afterEach(() => forgetAll());

describe("the pending change (FR-018)", () => {
  it("one at a time: a new proposal replaces the previous; it expires after 2 minutes", () => {
    expect(proposeChange(state, move(ID[0]), T + 1_000).replaced).toBeNull();
    const second = proposeChange(state, move(ID[1]), T + 2_000);
    expect(second.replaced).toBe(ID[0]);
    expect(pendingFor(C, "m1", T + 2_000 + PENDING_MS - 1)?.id).toBe(ID[1]);
    expect(pendingFor(C, "m2", T + 2_001)).toBeNull();
    expect(pendingFor(C, "m1", T + 2_000 + PENDING_MS)).toBeNull();
  });

  it("requiresTap can be raised, never lowered", () => {
    proposeChange(state, move(ID[0]), T + 1_000);
    expect(requireTap(C, "m1", ID[0])).toBe(true);
    proposeChange(state, move(ID[1], { requiresTap: false }), T + 1_000);
    expect(pendingFor(C, "m1", T + 1_001)?.requiresTap).toBe(false);
  });
});

describe("confirmPending (FR-020, FR-021, SR-006, SR-007)", () => {
  it("voice: only an exact yes, only within 10 s (+2 s) of the read-back's end, and not before it was heard", async () => {
    proposeChange(state, move(ID[0]), T + 1_000);
    expect(await confirmPending(C, "m1", "voice", "tak", ID[0], T + 1_500)).toEqual({ ok: false, error: "not_heard" });
    expect(markHeard(C, "m1", ID[0], T + 2_000)).toBe(true);
    expect(await confirmPending(C, "m1", "voice", "tak, ale na piątek", ID[0], T + 2_500)).toEqual({ ok: false, error: "not_pending" });
    expect(await confirmPending(C, "m1", "voice", "tak", ID[0], T + 2_000 + HEARD_WINDOW_MS + 2_001)).toEqual({ ok: false, error: "not_heard" });
    // Refused voice answers leave the change pending.
    expect(pendingFor(C, "m1", T + 3_000)?.id).toBe(ID[0]);
    const done = await confirmPending(C, "m1", "voice", "Tak, potwierdzam.", ID[0], T + 2_000 + HEARD_WINDOW_MS);
    expect(done).toMatchObject({ ok: true, card: { kind: "applied", pendingId: ID[0], undoUntil: T + 2_000 + HEARD_WINDOW_MS + 30_000 } });
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ actorId: "m1", conversationId: C, via: "voice" }), expect.objectContaining({ kind: "move_deal" }));
  });

  it("a change that needs a tap refuses voice; the tap writes it once (atomic take)", async () => {
    proposeChange(state, move(ID[0], { requiresTap: true }), T + 1_000);
    markHeard(C, "m1", ID[0], T + 1_100);
    expect(await confirmPending(C, "m1", "voice", "tak", ID[0], T + 1_200)).toEqual({ ok: false, error: "tap_only" });
    const [first, second] = await Promise.all([confirmPending(C, "m1", "tap", undefined, ID[0], T + 1_300), confirmPending(C, "m1", "tap", undefined, ID[0], T + 1_300)]);
    expect([first.ok, second]).toEqual([true, { ok: false, error: "not_pending" }]);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it("another member, a stale id and an expired change write nothing", async () => {
    proposeChange(state, move(ID[0]), T + 1_000);
    expect(await confirmPending(C, "m2", "tap", undefined, ID[0], T + 1_100)).toEqual({ ok: false, error: "not_found" });
    expect(await confirmPending(C, "m1", "tap", undefined, ID[1], T + 1_100)).toEqual({ ok: false, error: "not_pending" });
    expect(await confirmPending(C, "m1", "tap", undefined, ID[0], T + 1_000 + PENDING_MS)).toEqual({ ok: false, error: "expired" });
    expect(apply).not.toHaveBeenCalled();
  });
});

describe("the Undo token (SR-015)", () => {
  it("is refused for another member, after 30 s and when forged", async () => {
    proposeChange(state, move(ID[0]), T + 1_000);
    const done = await confirmPending(C, "m1", "tap", undefined, ID[0], T + 1_000);
    if (!done.ok) throw new Error("expected a confirm");
    expect(await undoAssistantChange(done.undo, "m2", T + 1_500)).toEqual({ ok: false, error: "invalid" });
    expect(await undoAssistantChange(done.undo, "m1", T + 31_001)).toEqual({ ok: false, error: "expired" });
    expect(await undoAssistantChange(forged(done.undo), "m1", T + 1_500)).toEqual({ ok: false, error: "invalid" });
  });
});

describe("readBack (FR-019)", () => {
  const pl = (p: Partial<PendingChange>) => readBack({ ...move(ID[0]), ...p }, "pl");
  it("templates per kind in Polish and English, ending with how to confirm", () => {
    expect(pl({})).toBe("Przesunąć szansę Acme – wdrożenie z etapu Kwalifikacja do Negocjacje? Powiedz »tak« albo dotknij Potwierdź.");
    expect(readBack(move(ID[0]), "en")).toBe("Move the deal Acme – wdrożenie from Kwalifikacja to Negocjacje? Say “yes” or tap Confirm.");
    expect(pl({ kind: "create_task", rows: [{ record: "Oferta", field: "title", before: null, after: "Oferta" }, { record: "Oferta", field: "due", before: null, after: "2026-12-24 10:00" }, { record: "Oferta", field: "about", before: null, after: "Acme" }] })).toBe(
      "Dodać zadanie „Oferta” na 24 grudnia 2026, 10:00 dla Acme? Powiedz »tak« albo dotknij Potwierdź.",
    );
    expect(pl({ kind: "complete_tasks", requiresTap: true, rows: ["A", "B"].map((r) => ({ record: r, field: "done", before: "no", after: "yes" })) })).toBe("Oznaczyć jako zrobione 2 zadania: „A”, „B”? Dotknij Potwierdź.");
    expect(pl({ kind: "complete_tasks", rows: [{ record: "A", field: "done", before: "no", after: "yes" }] })).toBe("Oznaczyć zadanie „A” jako zrobione? Powiedz »tak« albo dotknij Potwierdź.");
    expect(pl({ kind: "reschedule_task", rows: [{ record: "A", field: "due", before: "2026-12-20", after: "2026-12-22" }] })).toBe("Przenieść zadanie „A” z 20 grudnia 2026 na 22 grudnia 2026? Powiedz »tak« albo dotknij Potwierdź.");
    expect(pl({ kind: "update_deal", rows: [{ record: "Acme", field: "amount", before: "20000.00 PLN", after: "24000.00 PLN" }] }).replace(/\s/g, " ")).toBe("Zmienić w szansie Acme: kwotę z 20 000,00 zł na 24 000,00 zł? Powiedz »tak« albo dotknij Potwierdź.");
    expect(pl({ kind: "add_note", rows: [{ record: "Acme", field: "note", before: null, after: "Demo w piątek." }] })).toBe("Dodać notatkę do Acme: „Demo w piątek.”? Powiedz »tak« albo dotknij Potwierdź.");
  });
});
