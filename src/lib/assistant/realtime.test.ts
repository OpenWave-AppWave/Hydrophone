import { describe, expect, it } from "vitest";
import { readBack } from "@/lib/assistant/confirm";
import { REALTIME_RULES, readBackMatches, realtimeTools, relayAnswers, relayOp } from "@/lib/assistant/realtime";
import { TOOL_DEFINITIONS } from "@/lib/assistant/tools";

describe("readBackMatches (FR-014, SR-004)", () => {
  const sentence = readBack({ kind: "create_task", rows: [{ record: "", field: "title", before: null, after: "Zadzwonić do Kowalskiego" }, { record: "", field: "due", before: null, after: "2026-12-20 10:00" }], requiresTap: false, targets: [] }, "pl");

  it("accepts the template spoken back with other case, punctuation and diacritics", () => {
    expect(readBackMatches(sentence, sentence)).toBe(true);
    expect(readBackMatches(sentence.toUpperCase().replace(/[.,?«»„”]/g, ""), sentence)).toBe(true);
    expect(readBackMatches(sentence.replace(/ą/g, "a").replace(/ł/g, "l"), sentence)).toBe(true);
  });

  it("tolerates one word in ten, not more, and never a changed word in a short sentence", () => {
    const long = "Dodam zadanie zadzwonić do Kowalskiego na jutro na dziesiątą przy Janie Kowalskim potwierdzasz";
    expect(long.split(" ")).toHaveLength(13);
    expect(readBackMatches(long.replace("dziesiątą", "10"), long)).toBe(true);
    expect(readBackMatches(long.replace("dziesiątą", "10").replace("jutro", "pojutrze"), long)).toBe(false);
    // A changed date in a sentence under ten words is a different change.
    expect(readBackMatches("Przesunę zadanie na środę. Potwierdzasz?", "Przesunę zadanie na czwartek. Potwierdzasz?")).toBe(false);
    expect(readBackMatches("Przesunę zadanie. Potwierdzasz?", "Przesunę zadanie na czwartek. Potwierdzasz?")).toBe(false);
  });

  it("every word of a name, date or amount must be there, in order, however long the sentence", () => {
    const expected = "Zmienić w szansie Wdrożenie systemu dla sieci sklepów Acme: kwotę z 20 000,00 zł na 24 000,00 zł? Powiedz »tak« albo dotknij Potwierdź.";
    const values = ["Wdrożenie systemu dla sieci sklepów Acme", "24 000,00 zł"];
    expect(readBackMatches(expected, expected, values)).toBe(true);
    // A template word may differ, a value may not.
    expect(readBackMatches(expected.replace("albo", "lub"), expected, values)).toBe(true);
    for (const [from, to] of [["24 000", "42 000"], ["Acme", "Akme"], ["sklepów ", ""]]) {
      expect(readBackMatches(expected.replace(from, to), expected)).toBe(true);
      expect(readBackMatches(expected.replace(from, to), expected, values), to).toBe(false);
    }
  });

  it("refuses empty speech", () => {
    expect(readBackMatches("", sentence)).toBe(false);
    expect(readBackMatches("…", sentence)).toBe(false);
  });
});

describe("realtime tools and rules (FR-011, plan)", () => {
  it("maps 014's definitions to flat function tools, one each", () => {
    const tools = realtimeTools(TOOL_DEFINITIONS);
    expect(tools).toHaveLength(TOOL_DEFINITIONS.length);
    expect(tools[0]).toEqual({ type: "function", name: TOOL_DEFINITIONS[0].name, description: TOOL_DEFINITIONS[0].description, parameters: TOOL_DEFINITIONS[0].parameters });
    expect(relayAnswers.start.safeParse({ instructions: "x", locale: "pl", tools }).success).toBe(true);
  });

  it("forbids claiming saves and asking for confirmation, in both languages", () => {
    expect(REALTIME_RULES.en).toMatch(/Never say a change is saved/);
    expect(REALTIME_RULES.en).toMatch(/Never ask for confirmation/);
    expect(REALTIME_RULES.pl).toMatch(/Nigdy nie mów, że zmiana jest zapisana/);
    expect(REALTIME_RULES.pl).toMatch(/Nigdy nie proś o potwierdzenie/);
  });
});

describe("relay ops (SR-002 bounds)", () => {
  const base = { memberId: "m1", seq: 1 };
  it("bounds tool names, arguments and ids; refuses unknown ops and fields", () => {
    expect(relayOp.safeParse({ op: "tool", ...base, callId: "call_1", name: "list_deals", arguments: "{}" }).success).toBe(true);
    expect(relayOp.safeParse({ op: "tool", ...base, callId: "call_1", name: "List-Deals", arguments: "{}" }).success).toBe(false);
    expect(relayOp.safeParse({ op: "tool", ...base, callId: "call_1", name: "list_deals", arguments: "x".repeat(8_193) }).success).toBe(false);
    expect(relayOp.safeParse({ op: "tool", ...base, callId: "c".repeat(65), name: "list_deals", arguments: "{}" }).success).toBe(false);
    expect(relayOp.safeParse({ op: "write", ...base }).success).toBe(false);
    expect(relayOp.safeParse({ op: "start", ...base, extra: 1 }).success).toBe(false);
    expect(relayOp.safeParse({ op: "reply", ...base, responseId: "r1", text: "", readBack: null, costUsd: 6 }).success).toBe(false);
  });
});
