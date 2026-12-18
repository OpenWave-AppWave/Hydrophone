import { describe, expect, it } from "vitest";
import type { ExtractionContext } from "@/lib/extraction/context";
import { commandAllowed, resolveIntent } from "@/lib/live/intent";
import type { LiveAnswer } from "@/lib/live/schema";

const context: ExtractionContext = {
  records: [
    { alias: "C1", type: "company", id: "c-acme", label: "Acme" },
    { alias: "C2", type: "company", id: "c-acme2", label: "Acme Polska" },
    { alias: "P1", type: "person", id: "p-nowak", label: "Jan Nowak" },
    { alias: "D1", type: "deal", id: "d-crm", label: "Wdrożenie CRM" },
  ],
  home: null,
  stages: [{ alias: "S4", id: "stage-neg", pipelineId: "p", pipelineName: "Sprzedaż", name: "Negocjacje", kind: "open" }],
};
const base: LiveAnswer = { intent: "note", navigate: null, search: null, question: null, proposals: [] };
const resolve = (answer: Partial<LiveAnswer>, text = "Pokaż Acme", seconds = 3, kinds: ("add_note" | "create_task")[] = []) => resolveIntent({ ...base, ...answer }, context, text, seconds, kinds);

describe("commandAllowed (FR-016)", () => {
  it("allows commands of at most 30 words and 30 s with no proposal but the summary note", () => {
    expect(commandAllowed("Pokaż Acme", 2, ["add_note"])).toBe(true);
    expect(commandAllowed(Array(30).fill("słowo").join(" "), 30, [])).toBe(true);
    expect(commandAllowed(Array(31).fill("słowo").join(" "), 5, [])).toBe(false);
    expect(commandAllowed("Pokaż Acme", 31, [])).toBe(false);
    expect(commandAllowed("Pokaż Acme i zapisz zadanie", 4, ["add_note", "create_task"])).toBe(false);
  });
});

describe("resolveIntent", () => {
  it("keeps notes, and turns a command that breaks the guard into a note", () => {
    expect(resolve({})).toEqual({ intent: "note" });
    expect(resolveIntent(null, context, "x", 1, [])).toEqual({ intent: "note" });
    expect(resolve({ intent: "navigate", navigate: { target: ["C1"], page: null } }, "Pokaż Acme", 3, ["create_task"])).toEqual({ intent: "note" });
    expect(resolve({ intent: "navigate", navigate: { target: ["C1"], page: null } }, "Pokaż Acme", 45)).toEqual({ intent: "note" });
  });

  it("builds hrefs only from the route and page maps and known aliases", () => {
    expect(resolve({ intent: "navigate", navigate: { target: ["c1"], page: null } })).toEqual({ intent: "navigate", href: "/companies/c-acme", label: "Acme" });
    expect(resolve({ intent: "navigate", navigate: { target: ["D1"], page: null } })).toEqual({ intent: "navigate", href: "/deals/d-crm", label: "Wdrożenie CRM" });
    expect(resolve({ intent: "navigate", navigate: { target: [], page: "integrations" } })).toEqual({ intent: "navigate", href: "/integrations", label: "integrations", page: "integrations" });
    expect(resolve({ intent: "navigate", navigate: { target: ["C1", "C2", "C1"], page: null } })).toEqual({
      intent: "navigate",
      choices: [
        { href: "/companies/c-acme", label: "Acme" },
        { href: "/companies/c-acme2", label: "Acme Polska" },
      ],
    });
    // An alias the context never had (or a made-up one) opens nothing.
    expect(resolve({ intent: "navigate", navigate: { target: ["C9", "../admin"], page: null } })).toEqual({ intent: "unsupported" });
  });

  it("puts search text into the list's q parameter, encoded", () => {
    expect(resolve({ intent: "search", search: { text: " Kowalski & syn ", list: "people" } }, "szukaj Kowalski & syn")).toEqual({
      intent: "search",
      href: "/people?q=Kowalski%20%26%20syn",
      text: "Kowalski & syn",
      list: "people",
    });
  });

  it("resolves question arguments to ids from the context, and needs a record for last_contact", () => {
    expect(resolve({ intent: "question", question: { name: "open_deals", stage: "s4", about: ["P1", "D1"], mine: true } })).toEqual({
      intent: "question",
      question: { name: "open_deals", stageId: "stage-neg", stageName: "Negocjacje", about: [{ type: "person", id: "p-nowak", label: "Jan Nowak" }], mine: true },
    });
    expect(resolve({ intent: "question", question: { name: "my_tasks", window: "today" } })).toEqual({ intent: "question", question: { name: "my_tasks", window: "today" } });
    expect(resolve({ intent: "question", question: { name: "last_contact", about: ["X1"] } })).toEqual({ intent: "unsupported" });
    expect(resolve({ intent: "unsupported" })).toEqual({ intent: "unsupported" });
  });
});
