import { describe, expect, it } from "vitest";
import { BRIEF_CAP, MAX_SENTENCE, MIN_SENTENCE, SPEECH_CAP, sentences, split } from "@/lib/assistant/sentences";

describe("split (FR-024)", () => {
  it("breaks after . ! ? … followed by a space and at line breaks", () => {
    expect(split("Masz trzy zadania na dziś. Najpilniejsze jest oddzwonienie do Nowaka! Czy mogę pomóc w czymś jeszcze?")).toEqual(["Masz trzy zadania na dziś.", "Najpilniejsze jest oddzwonienie do Nowaka!", "Czy mogę pomóc w czymś jeszcze?"]);
    expect(split("Pierwsza linia bez kropki\nDruga linia, też długa")).toEqual(["Pierwsza linia bez kropki", "Druga linia, też długa"]);
    expect(split("Hmm… to zależy od tego, kto pyta o to.")).toEqual(["Hmm… to zależy od tego, kto pyta o to."]);
  });

  it("keeps abbreviations and numbers together", () => {
    expect(split("Zadzwoń np. do Nowaka, ul. Długa 5. Termin to 24.12 o godz. 10.")).toEqual(["Zadzwoń np. do Nowaka, ul. Długa 5.", "Termin to 24.12 o godz. 10."]);
  });

  it("merges pieces under 20 characters and splits pieces over 250 at the last comma or space", () => {
    expect(split("Tak. Masz dwa zadania na jutro rano.")).toEqual(["Tak. Masz dwa zadania na jutro rano."]);
    const long = `${"słowo ".repeat(30)}, ${"inne ".repeat(40)}`.trim();
    const parts = split(long);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MAX_SENTENCE);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(long.replace(/\s+/g, " "));
    for (const p of split("Krótko. Też krótko. I jeszcze jedno zdanie dłuższe.")) expect(p.length).toBeGreaterThanOrEqual(MIN_SENTENCE);
  });
});

describe("sentences: the speech cap", () => {
  it("speaks up to 600 characters (900 for briefs), the rest only on screen", () => {
    const text = Array.from({ length: 12 }, (_, i) => `To jest zdanie numer ${i + 1}, ma około sześćdziesięciu znaków.`).join(" ");
    const normal = sentences(text);
    const spoken = normal.filter((s) => s.speak).reduce((n, s) => n + s.text.length, 0);
    expect(spoken).toBeLessThanOrEqual(SPEECH_CAP);
    expect(normal.some((s) => !s.speak)).toBe(true);
    // Once off, it stays off: the screen-only part is the end of the answer.
    expect(normal.findIndex((s) => !s.speak)).toBe(normal.filter((s) => s.speak).length);
    const brief = sentences(text, BRIEF_CAP);
    expect(brief.filter((s) => s.speak).length).toBeGreaterThan(normal.filter((s) => s.speak).length);
  });
});
