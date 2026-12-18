import { type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { CustomField } from "@/lib/custom-fields";
import { compileView } from "@/lib/views/compile";
import { checkConfig, type Filter } from "@/lib/views/config";
import { fieldCatalog } from "@/lib/views/fields";

const dialect = new PgDialect();
const render = (sql: SQL | undefined) => dialect.sqlToQuery(sql!);
const TEXT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const MULTI = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const custom = (id: string, type: CustomField["type"], options: CustomField["options"] = []) =>
  ({ id, entity: "deal", label: id, type, options, position: 0, aiFill: false, aiHint: null, archivedAt: null }) as CustomField;
const catalog = fieldCatalog("deal", [custom(TEXT, "text"), custom(MULTI, "multi_select", [{ id: "opt-1", label: "One", archived: false }])]);
const ctx = { userId: "member-123", today: "2026-12-18" };
const compile = (filters: Filter[], sort: { field: string; dir: "asc" | "desc" }[] = []) => compileView("deal", catalog, { columns: [], filters, sort }, ctx);

describe("compileView (SR-001)", () => {
  it("binds custom field ids and every value; none reaches the SQL text (A1)", () => {
    const evil = "x'); drop table deal;--";
    const { where } = compile([
      { field: `cf:${TEXT}`, op: "contains", value: evil },
      { field: `cf:${MULTI}`, op: "all_of", value: ["opt-1"] },
      { field: "title", op: "eq", value: evil },
      { field: "amount", op: "gte", value: { currency: "EUR", minor: 1_000_000 } },
      { field: "expectedClose", op: "before", value: "today+7" },
    ]);
    const { sql, params } = render(where);
    expect(sql).not.toContain(TEXT);
    expect(sql).not.toContain(MULTI);
    expect(sql).not.toContain("drop table");
    expect(sql).not.toContain("EUR");
    expect(params).toContain(TEXT);
    expect(params).toContain("%x'); drop table deal;--%");
    expect(params).toContain(evil);
    expect(params).toContain(JSON.stringify({ [MULTI]: ["opt-1"] }));
    expect(params).toContain("EUR");
    expect(params).toContain("2026-12-25");
  });

  it("escapes LIKE wildcards in text matches", () => {
    expect(render(compile([{ field: "title", op: "contains", value: "100%_x" }]).where).params).toEqual(["%100\\%\\_x%"]);
  });

  it("reads `me` as the viewer, so one shared view serves every member", () => {
    const { params } = render(compile([{ field: "ownerId", op: "any_of", value: ["me", "other"] }]).where);
    expect(params).toEqual(["member-123", "other"]);
  });

  it("skips keys outside the catalog; nothing sorted means the list's own order", () => {
    const { where, orderBy } = compile([{ field: "1=1; --", op: "eq", value: "x" }]);
    expect(where).toBeUndefined();
    expect(orderBy).toBeUndefined();
  });

  it("sorts with nulls last and the id tie-break; multi-select never sorts (A10)", () => {
    const { orderBy } = compile([], [{ field: "amount", dir: "desc" }]);
    expect(orderBy!.map((o) => render(o).sql)).toEqual(['"deal"."amount_minor" desc nulls last', '"deal"."id" desc']);
    expect(checkConfig({ columns: [], filters: [], sort: [{ field: `cf:${MULTI}`, dir: "asc" }] }, catalog, "strict").ok).toBe(false);
    expect(compile([], [{ field: `cf:${MULTI}`, dir: "asc" }]).orderBy).toBeUndefined();
  });
});
