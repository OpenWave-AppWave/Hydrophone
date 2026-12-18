import { describe, expect, it } from "vitest";
import { z } from "zod";
import { answerSchema, diarizationSchema, insightSchema, readInsight, SIGNALS } from "@/lib/insights/schema";

const FORBIDDEN = /emotion|sentiment|mood|tone|personality|member|score|rating/i;

/** Every property name anywhere in a JSON schema. */
function keys(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) for (const item of schema) keys(item, out);
  else if (schema && typeof schema === "object") {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && value && typeof value === "object") for (const name of Object.keys(value)) out.add(name);
      keys(value, out);
    }
  }
  return out;
}

const id = "0b6f0c3e-8f0e-4c55-9a52-1b2c3d4e5f60";
const signal = { status: "unknown", text: null, cites: [] };
const stored = {
  summary: [{ text: "Budżet zatwierdzony.", cites: [{ note: id }] }],
  signals: Object.fromEntries(SIGNALS.map((k) => [k, signal])),
  risks: [],
  nextSteps: [{ title: "Wyślij ofertę", why: "Klient czeka.", dueDate: null, cites: [{ note: id, turn: 2 }], proposal: id }],
  sources: [id],
  omitted: 0,
  dropped: 1,
  trigger: "manual",
  model: "google/gemini-3.8-flash",
  at: "2026-12-18T10:00:00.000Z",
};

describe("insight schemas (SC-007)", () => {
  it("have no field about emotions, sentiment, members or scores", () => {
    for (const schema of [answerSchema, insightSchema, diarizationSchema]) {
      const names = [...keys(z.toJSONSchema(schema))];
      expect(names.length).toBeGreaterThan(3);
      expect(names.filter((n) => FORBIDDEN.test(n))).toEqual([]);
    }
  });

  it("parses the stored shape and refuses anything else", () => {
    expect(readInsight(stored)).toEqual(stored);
    expect(readInsight({ ...stored, mood: "nervous" })).toBeNull();
    expect(readInsight({ ...stored, summary: [{ text: "x", cites: [{ note: "N1" }] }] })).toBeNull();
    expect(readInsight(null)).toBeNull();
  });

  it("asks for all seven signals", () => {
    expect(Object.keys(answerSchema.shape.signals.shape)).toEqual(["budget", "authority", "need", "timeline", "decisionProcess", "champion", "competition"]);
  });
});
