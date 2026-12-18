import { describe, expect, it } from "vitest";
import { assignKeys } from "@/lib/live/keys";

const p = (kind: "create_deal" | "create_task" | "add_note", answerKey: string | null) => ({ kind, answerKey });

describe("assignKeys", () => {
  it("numbers new proposals and keeps a key the model repeats for the same kind", () => {
    const first = assignKeys([], [p("create_deal", null), p("add_note", null)], 0);
    expect(first.proposals.map((x) => x.key)).toEqual(["K1", "K2"]);
    expect(first.counter).toBe(2);
    const second = assignKeys(first.proposals, [p("create_deal", "K1"), p("create_task", null), p("add_note", "k2")], first.counter);
    expect(second.proposals.map((x) => x.key)).toEqual(["K1", "K3", "K2"]);
    expect(second.withdrawn).toEqual([]);
  });

  it("withdraws keys missing from the answer and never reuses their number", () => {
    const previous = [
      { key: "K1", kind: "create_deal" as const },
      { key: "K2", kind: "create_task" as const },
    ];
    const next = assignKeys(previous, [p("create_deal", "K1"), p("add_note", null)], 2);
    expect(next.proposals.map((x) => x.key)).toEqual(["K1", "K3"]);
    expect(next.withdrawn).toEqual(["K2"]);
  });

  it("treats unknown keys, duplicate keys and a changed kind as new proposals", () => {
    const previous = [{ key: "K1", kind: "create_deal" as const }];
    const next = assignKeys(previous, [p("create_task", "K1"), p("create_deal", "K9"), p("create_deal", "K1"), p("create_deal", "K1")], 1);
    // K1 changed kind (deal → task): withdrawn and re-issued; K9 never existed; the second K1 deal is a new proposal.
    expect(next.proposals.map((x) => x.key)).toEqual(["K2", "K3", "K1", "K4"]);
    expect(next.withdrawn).toEqual([]);
    expect(next.counter).toBe(4);
  });
});
