import { describe, expect, it } from "vitest";
import { ground, resolveCites, type SentSource } from "@/lib/insights/ground";
import { type Answer, unknownSignals } from "@/lib/insights/schema";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const sources: SentSource[] = [
  { id: A, turns: null },
  { id: B, turns: 3 },
];
const unknown = { status: "unknown" as const, text: null, cites: [] };
const answer = (over: Partial<Answer> = {}): Answer => ({
  summary: [],
  signals: unknownSignals() as unknown as Answer["signals"],
  risks: [],
  nextSteps: [],
  ...over,
});

describe("resolveCites (SR-002)", () => {
  it("maps notes and recording turns, including ranges, and refuses everything else", () => {
    expect(resolveCites(["N1", " n2:3 ", "N2:1-2", "N2:4", "N2:0", "N1:1", "N3", "N99", "D1", "N1", "<N1>"], sources)).toEqual([
      { note: A },
      { note: B, turn: 3 },
      { note: B, turn: 1 },
    ]);
  });
});

describe("ground (FR-004)", () => {
  it("drops and counts statements without a valid cite; an uncited known signal becomes unknown", () => {
    const g = ground(
      answer({
        summary: [
          { text: "Budżet zatwierdzony: 50 tys.", cites: ["N1"] },
          { text: "Klient zna nas od lat.", cites: ["N99"] },
        ],
        signals: { ...answer().signals, budget: { status: "known", text: "50 tys.", cites: ["N1"] }, champion: { status: "known", text: "Zgadywane", cites: [] }, need: { status: "unknown", text: "x", cites: ["N1"] } },
        risks: [{ text: "Konkurencja", cites: ["N2:2", "N7"] }],
      }),
      sources,
      "2026-12-18",
    );
    expect(g.summary).toEqual([{ text: "Budżet zatwierdzony: 50 tys.", cites: [{ note: A }] }]);
    expect(g.signals.budget).toEqual({ status: "known", text: "50 tys.", cites: [{ note: A }] });
    expect(g.signals.champion).toEqual(unknown);
    // Unknown carries neither a reason nor citations.
    expect(g.signals.need).toEqual(unknown);
    expect(g.risks).toEqual([{ text: "Konkurencja", cites: [{ note: B, turn: 2 }] }]);
    expect(g.dropped).toBe(2);
  });

  it("keeps due dates only when they are real days from today on", () => {
    const step = (dueDate: string | null) => ({ title: "Wyślij ofertę", why: "Czeka.", dueDate, cites: ["N1"] });
    const g = ground(answer({ nextSteps: [step("2026-12-18"), step("2026-12-17"), step("2027-02-30"), step("2026-13-01"), step("piątek"), step(null), step("2027-01-04")] }), sources, "2026-12-18");
    expect(g.nextSteps.map((s) => s.dueDate)).toEqual(["2026-12-18", null, null, null, null]);
  });

  it("applies the limits: 6 points, 8 risks, 5 steps, text lengths", () => {
    const claim = { text: "x".repeat(2_000), cites: ["N1"] };
    const g = ground(answer({ summary: Array(9).fill(claim), risks: Array(12).fill(claim), nextSteps: Array(7).fill({ title: "Zadzwoń ".repeat(100), why: "", dueDate: null, cites: ["N2:1"] }) }), sources, "2026-12-18");
    expect([g.summary.length, g.risks.length, g.nextSteps.length, g.dropped]).toEqual([6, 8, 5, 0]);
    expect(g.summary[0].text.length).toBeLessThanOrEqual(600);
    expect(g.nextSteps[0].title.length).toBeLessThanOrEqual(300);
  });
});
