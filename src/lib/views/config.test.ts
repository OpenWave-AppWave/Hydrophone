import { describe, expect, it } from "vitest";
import { boardPipeline, type Catalog, checkConfig, decodeFilters, encodeFilters, type FieldMeta, type Filter, legacyParams, MAX_F, parseOverrides, resolveDay, viewConfig } from "@/lib/views/config";

const SELECT = "11111111-1111-4111-8111-111111111111";
const field = (key: string, type: FieldMeta["type"], extra: Partial<FieldMeta> = {}): [string, FieldMeta] => [key, { key, type, filter: true, sort: true, column: true, ...extra }];
const catalog: Catalog = new Map([
  field("name", "text", { first: true, column: false }),
  field("city", "text"),
  field("people", "number"),
  field("amount", "money"),
  field("dueDate", "date"),
  field("ownerId", "member"),
  field("stageId", "ref", { ref: "stage" }),
  field("stageKind", "enum", { values: ["open", "won", "lost"] }),
  field(`cf:${SELECT}`, "select", { options: [{ id: "a", label: "A", archived: false }, { id: "b", label: "B", archived: true }] }),
  field("cf:22222222-2222-4222-8222-222222222222", "multi_select", { options: [{ id: "x", label: "X", archived: false }], sort: false }),
  field("cf:33333333-3333-4333-8333-333333333333", "checkbox"),
]);
const config = (filters: Filter[], rest: Partial<{ columns: string[]; sort: { field: string; dir: "asc" | "desc" }[] }> = {}) => ({ columns: [], sort: [], filters, ...rest });
const strict = (filters: Filter[]) => checkConfig(config(filters), catalog, "strict").ok;
const UUID = "33333333-3333-4333-8333-333333333333";

describe("view configuration shape (SR-002)", () => {
  it("caps filters at 20, sorts at 3, columns at 30, text at 200 and lists at 50; no duplicates", () => {
    const f = (n: number) => Array.from({ length: n }, () => ({ field: "city", op: "contains" as const, value: "x" }));
    expect(viewConfig.safeParse(config(f(20))).success).toBe(true);
    expect(viewConfig.safeParse(config(f(21))).success).toBe(false);
    expect(viewConfig.safeParse(config([], { sort: ["a", "b", "c", "d"].map((k) => ({ field: k, dir: "asc" })) })).success).toBe(false);
    expect(viewConfig.safeParse(config([], { sort: [{ field: "a", dir: "asc" }, { field: "a", dir: "desc" }] })).success).toBe(false);
    expect(viewConfig.safeParse(config([], { columns: Array.from({ length: 31 }, (_, i) => `c${i}`) })).success).toBe(false);
    expect(viewConfig.safeParse(config([], { columns: ["city", "city"] })).success).toBe(false);
    expect(viewConfig.safeParse(config([{ field: "city", op: "contains", value: "x".repeat(201) }])).success).toBe(false);
    expect(viewConfig.safeParse(config([{ field: "stageId", op: "any_of", value: Array(51).fill(UUID) }])).success).toBe(false);
    expect(viewConfig.safeParse({ ...config([]), extra: 1 }).success).toBe(false);
  });
});

describe("checkConfig", () => {
  it("refuses a configuration over 16 KB in strict mode (SR-006, F3)", () => {
    const ids = (n: number) => Array.from({ length: 50 }, (_, i) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const big = Array.from({ length: 20 }, (_, n) => ({ field: "stageId", op: "any_of" as const, value: ids(n) }));
    expect(viewConfig.safeParse(config(big)).success).toBe(true);
    expect(checkConfig(config(big), catalog, "strict").ok).toBe(false);
    expect(checkConfig(config(big.slice(0, 2)), catalog, "strict").ok).toBe(true);
  });

  it("allows only the operators of the field's type, with values of that type (A9)", () => {
    expect(strict([{ field: "city", op: "contains", value: "Krak" }])).toBe(true);
    expect(strict([{ field: "city", op: "gte", value: "Krak" }])).toBe(false);
    expect(strict([{ field: "people", op: "gte", value: 10 }])).toBe(true);
    expect(strict([{ field: "people", op: "gte", value: "ten" }])).toBe(false);
    expect(strict([{ field: "people", op: "gte", value: 1e16 }])).toBe(false);
    expect(strict([{ field: "people", op: "between", value: [5, 1] }])).toBe(false);
    expect(strict([{ field: "people", op: "between", value: [1, 5] }])).toBe(true);
    expect(strict([{ field: "amount", op: "gte", value: { currency: "PLN", minor: 1_000_000 } }])).toBe(true);
    expect(strict([{ field: "amount", op: "gte", value: { currency: "GBP", minor: 1 } }])).toBe(false);
    expect(strict([{ field: "amount", op: "gte", value: { currency: "PLN", minor: 100_000_000_001 } }])).toBe(false);
    expect(strict([{ field: "ownerId", op: "any_of", value: ["me"] }])).toBe(true);
    expect(strict([{ field: "stageId", op: "any_of", value: ["lead"] }])).toBe(false);
    expect(strict([{ field: "stageKind", op: "any_of", value: ["open", "maybe"] }])).toBe(false);
    expect(strict([{ field: `cf:${SELECT}`, op: "any_of", value: ["b"] }])).toBe(true);
    expect(strict([{ field: `cf:${SELECT}`, op: "all_of", value: ["a"] }])).toBe(false);
    expect(strict([{ field: "cf:22222222-2222-4222-8222-222222222222", op: "all_of", value: ["x"] }])).toBe(true);
    expect(strict([{ field: "cf:33333333-3333-4333-8333-333333333333", op: "checked" }])).toBe(true);
    expect(strict([{ field: "cf:33333333-3333-4333-8333-333333333333", op: "checked", value: "yes" }])).toBe(false);
    expect(strict([{ field: "city", op: "empty" }])).toBe(true);
  });

  it("dates: ISO days or today±N up to 3650 days, a between in order (A9)", () => {
    expect(strict([{ field: "dueDate", op: "before", value: "today" }])).toBe(true);
    expect(strict([{ field: "dueDate", op: "before", value: "today+3650" }])).toBe(true);
    expect(strict([{ field: "dueDate", op: "before", value: "today+3651" }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "before", value: "today+99999" }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "on", value: "2026-02-30" }])).toBe(false);
    // Year 0 is a valid ISO date but not a Postgres one: one such view would break the list for everyone.
    expect(strict([{ field: "dueDate", op: "on", value: "0000-01-01" }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "on", value: "1899-12-31" }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "between", value: ["1900-01-01", "2200-12-31"] }])).toBe(true);
    expect(strict([{ field: "dueDate", op: "on", value: "2201-01-01" }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "between", value: ["2026-03-01", "2026-02-01"] }])).toBe(false);
    expect(strict([{ field: "dueDate", op: "between", value: ["today", "today+6"] }])).toBe(true);
    expect(strict([{ field: "dueDate", op: "between", value: ["today+6", "today"] }])).toBe(false);
    expect(resolveDay("today-30", "2026-03-15")).toBe("2026-02-13");
    expect(resolveDay("2026-01-01", "2026-03-15")).toBe("2026-01-01");
  });

  it("strict refuses unknown keys, SQL-ish keys and unsortable sorts (A1, A10); lenient drops them and counts removed fields", () => {
    const bad = config(
      [
        { field: "1=1); drop table person;--", op: "eq", value: "x" },
        { field: "cf:44444444-4444-4444-8444-444444444444", op: "empty" },
        { field: "city", op: "contains", value: "Krak" },
        { field: `cf:${SELECT}`, op: "any_of", value: ["a", "purged"] },
      ],
      { columns: ["city", "cf:44444444-4444-4444-8444-444444444444", "name"], sort: [{ field: "cf:22222222-2222-4222-8222-222222222222", dir: "asc" }, { field: "city", dir: "desc" }] },
    );
    expect(checkConfig(bad, catalog, "strict").ok).toBe(false);
    expect(checkConfig(config([], { sort: [{ field: "cf:22222222-2222-4222-8222-222222222222", dir: "asc" }] }), catalog, "strict").ok).toBe(false);
    expect(checkConfig(bad, catalog, "lenient")).toEqual({
      ok: true,
      removed: 2,
      config: {
        columns: ["city"],
        filters: [
          { field: "city", op: "contains", value: "Krak" },
          { field: `cf:${SELECT}`, op: "any_of", value: ["a"] },
        ],
        sort: [{ field: "city", dir: "desc" }],
      },
    });
  });
});

describe("URL overrides (FR-012)", () => {
  it("round-trips filters as base64url, Polish letters included", () => {
    const filters: Filter[] = [{ field: "city", op: "contains", value: "Łódź żółć" }];
    const encoded = encodeFilters(filters);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeFilters(encoded)).toEqual(filters);
    expect(parseOverrides({ f: encoded, sort: "city:desc,name:asc", cols: "city,people" })).toEqual({
      overrides: { filters, sort: [{ field: "city", dir: "desc" }, { field: "name", dir: "asc" }], columns: ["city", "people"] },
      unreadable: false,
    });
    expect(parseOverrides({ cols: "" })).toEqual({ overrides: { columns: [] }, unreadable: false });
  });

  it("flags malformed, oversized or wrongly shaped overrides as unreadable", () => {
    expect(parseOverrides({ f: "not base64!" }).unreadable).toBe(true);
    expect(parseOverrides({ f: encodeFilters([]).padEnd(MAX_F + 1, "A") }).unreadable).toBe(true);
    expect(parseOverrides({ f: btoa("{not json") }).unreadable).toBe(true);
    expect(parseOverrides({ f: btoa(JSON.stringify([{ field: "city", op: "drop", value: 1 }])) }).unreadable).toBe(true);
    expect(parseOverrides({ sort: "city:sideways" }).unreadable).toBe(true);
    expect(parseOverrides({ sort: "city:asc,city:desc" }).unreadable).toBe(true);
  });
});

describe("old list links (FR-013)", () => {
  const filtersOf = (href: string | null) => decodeFilters(new URL(href!, "http://x").searchParams.get("f") ?? "");
  const STAGE = "55555555-5555-4555-8555-555555555555";
  const PIPE = "66666666-6666-4666-8666-666666666666";

  it("deals: view=list → layout=list, owner=me → owner filter on the built-in view, an old stage key is dropped", () => {
    expect(legacyParams("deal", { view: "list" })).toBe("/deals?layout=list");
    const mine = legacyParams("deal", { view: "list", owner: "me" });
    expect(new URL(mine!, "http://x").searchParams.get("view")).toBe("all");
    expect(new URL(mine!, "http://x").searchParams.get("layout")).toBe("list");
    expect(filtersOf(mine)).toEqual([{ field: "ownerId", op: "any_of", value: ["me"] }]);
    expect(legacyParams("deal", { stage: "lead" })).toBe("/deals");
    expect(legacyParams("deal", { layout: "list" })).toBeNull();
    expect(legacyParams("deal", { pipeline: PIPE })).toBeNull();
  });

  it("deals list: pipeline and stage ids become filters; on the board the pipeline stays", () => {
    const href = legacyParams("deal", { layout: "list", pipeline: PIPE, stage: STAGE });
    expect(filtersOf(href)).toEqual([
      { field: "stageId", op: "any_of", value: [STAGE] },
      { field: "pipelineId", op: "any_of", value: [PIPE] },
    ]);
    expect(new URL(legacyParams("deal", { pipeline: PIPE, stage: STAGE })!, "http://x").searchParams.get("pipeline")).toBe(PIPE);
  });

  it("tasks: assignee, status and due become the built-in filters changed accordingly", () => {
    expect(filtersOf(legacyParams("task", { due: "overdue" }))).toEqual([
      { field: "assigneeId", op: "any_of", value: ["me"] },
      { field: "status", op: "any_of", value: ["open"] },
      { field: "dueDate", op: "before", value: "today" },
    ]);
    expect(filtersOf(legacyParams("task", { assignee: "anyone", status: "done", due: "today" }))).toEqual([
      { field: "status", op: "any_of", value: ["done"] },
      { field: "dueDate", op: "on", value: "today" },
    ]);
    expect(filtersOf(legacyParams("task", { due: "week" }))![2]).toEqual({ field: "dueDate", op: "between", value: ["today", "today+6"] });
    expect(legacyParams("task", { view: "all" })).toBeNull();
    expect(legacyParams("person", { owner: "me" })).toBeNull();
  });
});

describe("boardPipeline (FR-013a)", () => {
  const pipelines = [{ id: "p1" }, { id: "p2" }, { id: "p3" }];
  const on = (...ids: string[]): Filter[] => [{ field: "pipelineId", op: "any_of", value: ids }];
  it("the ?pipeline= wins, else the one filtered pipeline, else the first", () => {
    expect(boardPipeline("p3", on("p2"), pipelines).id).toBe("p3");
    expect(boardPipeline(undefined, on("p2"), pipelines).id).toBe("p2");
    expect(boardPipeline(undefined, on("p3", "p2"), pipelines).id).toBe("p1");
    expect(boardPipeline(undefined, [], pipelines).id).toBe("p1");
    // Archived or unknown: not among the active ones.
    expect(boardPipeline("archived", on("p2"), pipelines).id).toBe("p2");
  });
});
