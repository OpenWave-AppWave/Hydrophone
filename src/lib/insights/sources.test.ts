import { describe, expect, it } from "vitest";
import { CUT_MARKER, pickSources, renderTurns } from "@/lib/insights/sources";

const PERSON = "00000000-0000-4000-8000-0000000000aa";

describe("pickSources (FR-002 budget)", () => {
  const note = (id: string, length: number) => ({ id, text: "x".repeat(length) });

  it("keeps the newest notes within the budget, oldest first, and counts the older ones left out", () => {
    const { sources, omitted } = pickSources([note("new", 40), note("mid", 40), note("old", 40), note("older", 5)], 100);
    expect(sources.map((s) => s.id)).toEqual(["mid", "new"]);
    expect(omitted).toBe(2);
  });

  it("sends everything that fits", () => {
    expect(pickSources([note("b", 10), note("a", 10)], 100)).toEqual({ sources: [note("a", 10), note("b", 10)], omitted: 0 });
  });

  it("cuts a newest note longer than the budget in the middle with a marker", () => {
    const text = `${"a".repeat(500)}${"b".repeat(500)}`;
    const { sources, omitted } = pickSources([{ id: "long", text }, note("old", 10)], 200);
    expect(omitted).toBe(1);
    const [cut] = sources;
    expect(cut.text.length).toBeLessThanOrEqual(200);
    expect(cut.text).toContain(CUT_MARKER);
    expect(cut.text.startsWith("aaa")).toBe(true);
    expect(cut.text.endsWith("bbb")).toBe(true);
  });
});

describe("renderTurns", () => {
  const turns = [
    { speaker: "speaker_0", start: 0, end: 1, text: "Dzień dobry." },
    { speaker: "speaker_1", start: 1, end: 2, text: "Budżet mamy." },
    { speaker: "speaker_2", start: 2, end: 3, text: "Ja tylko słucham." },
    { speaker: "speaker_3", start: 3, end: 4, text: "Hm." },
  ];

  it("numbers lines from 1 and uses the labels; members are never named, unlabelled speakers are Speaker n", () => {
    const labels = { speaker_0: { role: "member" as const }, speaker_1: { role: "client" as const, personId: PERSON }, speaker_2: { role: "other" as const } };
    expect(renderTurns(turns, labels, new Map([[PERSON, "Jan Kowalski"]]))).toBe(
      ["[1] Our team: Dzień dobry.", "[2] Client (Jan Kowalski): Budżet mamy.", "[3] Other: Ja tylko słucham.", "[4] Speaker 4: Hm."].join("\n"),
    );
  });

  it("a client whose person was deleted is just Client", () => {
    expect(renderTurns(turns.slice(1, 2), { speaker_1: { role: "client", personId: PERSON } }, new Map())).toBe("[1] Client: Budżet mamy.");
  });
});
