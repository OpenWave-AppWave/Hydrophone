import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveFieldAction, undoFieldAction } from "./actions";

const mocks = vi.hoisted(() => ({ requireMember: vi.fn(), saveField: vi.fn(), undoField: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireMember: mocks.requireMember }));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("@/lib/field-text", () => ({ fieldText: vi.fn() }));
vi.mock("@/lib/inline-edit", async (original) => ({ ...(await original<typeof import("@/lib/inline-edit")>()), saveField: mocks.saveField, undoField: mocks.undoField }));

const input = { type: "company", id: "00000000-0000-4000-8000-000000000001", field: "city", loaded: { city: "" }, value: { city: "Gdynia" } };
let member = 0;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requireMember.mockResolvedValue({ user: { id: `member-${++member}` } });
  mocks.saveField.mockResolvedValue({ ok: true, values: { city: "Gdynia" }, undo: null });
  mocks.undoField.mockResolvedValue({ ok: false, error: "invalid" });
});

describe("inline actions", () => {
  it("signed out: nothing is saved", async () => {
    mocks.requireMember.mockRejectedValue(new Error("NEXT_REDIRECT"));
    await expect(saveFieldAction(input)).rejects.toThrow("NEXT_REDIRECT");
    await expect(undoFieldAction("token")).rejects.toThrow("NEXT_REDIRECT");
    expect(mocks.saveField).not.toHaveBeenCalled();
    expect(mocks.undoField).not.toHaveBeenCalled();
  });

  it("the 61st save or Undo in a minute is rate_limited without touching the data (SR-009)", async () => {
    for (let i = 0; i < 30; i++) await saveFieldAction(input);
    for (let i = 0; i < 30; i++) await undoFieldAction("token");
    expect(await saveFieldAction(input)).toEqual({ ok: false, error: "rate_limited" });
    expect(await undoFieldAction("token")).toEqual({ ok: false, error: "rate_limited" });
    expect(mocks.saveField).toHaveBeenCalledTimes(30);
    expect(mocks.undoField).toHaveBeenCalledTimes(30);
  });

  it("malformed input never reaches the save", async () => {
    expect(await saveFieldAction({ ...input, id: "../x" })).toEqual({ ok: false, error: "not_found" });
    expect(await saveFieldAction({ ...input, value: { city: "x".repeat(8_001) } })).toEqual({ ok: false, error: "too_long" });
    expect(await saveFieldAction({ ...input, extra: 1 })).toEqual({ ok: false, error: "not_found" });
    expect(mocks.saveField).not.toHaveBeenCalled();
  });
});
