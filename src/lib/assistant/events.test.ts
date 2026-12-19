import { describe, expect, it } from "vitest";
import { type AssistantCard, assistantEvent, formatValue, isInternalPath } from "@/lib/assistant/events";

const link = { href: "/deals/11111111-1111-4111-8111-111111111111", label: "Acme" };
const ID = "22222222-2222-4222-8222-222222222222";
const CARDS: AssistantCard[] = [
  { kind: "records", items: [{ ...link, type: "deal", detail: "Negocjacje" }] },
  { kind: "deals", count: 1, totals: [{ currency: "PLN", amountMinor: 2_400_000 }], items: [{ ...link, stage: "Negocjacje", amountMinor: 2_400_000, currency: "PLN", expectedClose: "2026-12-24" }], more: { href: "/deals?layout=list", label: "" } },
  { kind: "tasks", count: 1, items: [{ ...link, due: "2026-12-19", time: "10:00", about: "Acme" }] },
  { kind: "details", record: link, rows: [{ field: "stage", value: "Negocjacje" }] },
  { kind: "timeline", record: link, items: [{ at: "2026-12-19T09:00:00.000Z", author: "Jan", kind: "note", text: "Rozmowa." }] },
  { kind: "insight", record: link, status: "applied", at: null, summary: ["a"], nextSteps: ["b"], risks: [] },
  { kind: "brief", rows: [{ field: "voiceWaiting", value: "2" }], sections: [{ key: "tasksToday", count: 1, items: [{ ...link, detail: "10:00" }] }] },
  { kind: "navigation", link },
  { kind: "choice", reason: "unknown_view", items: [link] },
  { kind: "applied", pendingId: ID, rows: [{ record: "Acme", field: "stage", before: "Lead", after: "Negocjacje" }], undo: "v1.x", undoUntil: 1 },
  { kind: "cancelled", pendingId: ID, reason: "replaced" },
  { kind: "notice", code: "turn_limit" },
];

describe("assistantEvent", () => {
  it("round-trips every card kind and the other events", () => {
    for (const card of CARDS) expect(assistantEvent.parse(JSON.parse(JSON.stringify({ type: "card", card })))).toEqual({ type: "card", card });
    const pending = { id: ID, kind: "move_deal", rows: [{ record: "Acme", field: "stage", before: "Lead", after: "Negocjacje" }], readback: "Przesunąć?", requiresTap: false, expiresAt: 1 };
    for (const event of [{ type: "tool", name: "list_tasks", kind: "read" }, { type: "navigate", ...link }, { type: "pending", pending }, { type: "say", seq: 0, text: "Tak.", readback: false, speak: true }, { type: "done", turnsLeft: 3, ended: "goodbye" }, { type: "error", code: "timeout" }]) {
      expect(assistantEvent.parse(event)).toEqual(event);
    }
  });

  it("refuses external and odd hrefs anywhere", () => {
    for (const href of ["https://evil.example/?d=1", "//evil.example", "/\\evil", "javascript:alert(1)", "/a b", "deals/1"]) {
      expect(isInternalPath(href), href).toBe(false);
      expect(assistantEvent.safeParse({ type: "navigate", href, label: "x" }).success).toBe(false);
      expect(assistantEvent.safeParse({ type: "card", card: { kind: "navigation", link: { href, label: "x" } } }).success).toBe(false);
    }
    expect(isInternalPath("/deals?layout=list&f=abc_-")).toBe(true);
  });
});

describe("formatValue", () => {
  it("dates and amounts in words of the locale, anything else as is", () => {
    expect(formatValue("2026-12-24", "pl")).toBe("24 grudnia 2026");
    expect(formatValue("2026-12-24 10:00", "en")).toBe("December 24, 2026, 10:00");
    expect(formatValue("24000.00 PLN", "pl").replace(/\s/g, " ")).toBe("24 000,00 zł");
    expect(formatValue("Negocjacje", "pl")).toBe("Negocjacje");
  });
});
