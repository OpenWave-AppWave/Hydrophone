import { describe, expect, it } from "vitest";
import { z } from "zod";
import { liveAnswerSchema } from "@/lib/live/schema";

const schema = liveAnswerSchema(["S1", "S2"]);
const note = { kind: "add_note", body: "Krótko.", about: [], key: null };
const answer = { intent: "note", navigate: null, search: null, question: null, proposals: [note] };

describe("liveAnswerSchema", () => {
  it("accepts a note, a navigation, a search and each named question", () => {
    expect(schema.safeParse(answer).success).toBe(true);
    expect(schema.safeParse({ ...answer, intent: "navigate", navigate: { target: ["C1"], page: null }, proposals: [] }).success).toBe(true);
    expect(schema.safeParse({ ...answer, intent: "search", search: { text: "Kowalski", list: "people" } }).success).toBe(true);
    for (const question of [
      { name: "open_deals", stage: "S2", about: [], mine: true },
      { name: "deals_closing", window: "overdue" },
      { name: "my_tasks", window: "today" },
      { name: "last_contact", about: ["P1", "P2"] },
      { name: "won_lost", outcome: "won", period: "this_quarter" },
    ]) {
      expect(schema.safeParse({ ...answer, intent: "question", question }).success, question.name).toBe(true);
    }
  });

  it("refuses anything outside the allow-list", () => {
    const refused = [
      { ...answer, intent: "delete" },
      { ...answer, intent: "question", question: { name: "sql", query: "drop table deal" } },
      { ...answer, intent: "question", question: { name: "my_tasks", window: "next_year" } },
      { ...answer, intent: "question", question: { name: "open_deals", stage: "S9", about: [], mine: false } },
      { ...answer, intent: "navigate", navigate: { target: [], page: "https://evil.example" } },
      { ...answer, intent: "navigate", navigate: { target: ["C1-but-much-too-long"], page: null } },
      { ...answer, intent: "search", search: { text: "x".repeat(101), list: "people" } },
      { ...answer, intent: "search", search: { text: "x", list: "notes" } },
      { ...answer, proposals: [{ ...note, key: "K12345" }] },
      { ...answer, extra: true },
      { ...answer, proposals: [{ ...note, url: "https://evil.example" }] },
    ];
    for (const value of refused) expect(schema.safeParse(value).success, JSON.stringify(value).slice(0, 80)).toBe(false);
  });

  it("converts to a strict JSON schema: every property required, enums for every choice", () => {
    const json = z.toJSONSchema(schema as unknown as z.ZodType, { io: "input" }) as { required: string[]; additionalProperties: boolean; properties: Record<string, { anyOf?: { properties?: Record<string, { enum?: string[] }> }[] }> };
    expect(json.required.sort()).toEqual(["intent", "navigate", "proposals", "question", "search"]);
    expect(json.additionalProperties).toBe(false);
    const page = json.properties.navigate.anyOf?.[0].properties?.page as { anyOf?: { enum?: string[] }[] };
    expect(page.anyOf?.[0].enum).toContain("integrations");
  });
});
