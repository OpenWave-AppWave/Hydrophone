import { describe, expect, it } from "vitest";
import en from "../../../messages/en.json";
import pl from "../../../messages/pl.json";
import type { CustomField } from "@/lib/custom-fields";
import { OPS_BY_TYPE, type ViewEntity } from "@/lib/views/config";
import { PgDialect } from "drizzle-orm/pg-core";
import { compileView } from "@/lib/views/compile";
import { BUILT_INS, type BuiltIn, fieldCatalog } from "@/lib/views/fields";

const custom = (fields: Partial<CustomField>[]) =>
  fields.map((f, i) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, entity: "company", label: `F${i}`, type: "text", options: [], position: i, aiFill: false, aiHint: null, archivedAt: null, ...f }) as CustomField);

describe("field catalog", () => {
  it("every built-in has a type with operators and a label in both languages; exactly one name column per list", () => {
    for (const [entity, fields] of Object.entries(BUILT_INS)) {
      const catalog = fieldCatalog(entity as ViewEntity, []);
      expect([...catalog.values()].filter((f) => f.first)).toHaveLength(1);
      for (const [key, field] of Object.entries(fields) as [string, BuiltIn][]) {
        expect(OPS_BY_TYPE[field.type].length).toBeGreaterThan(0);
        for (const messages of [en, pl]) expect((messages.views.fields as Record<string, Record<string, string>>)[entity][key], `${entity}.${key}`).toBeTruthy();
      }
    }
  });

  it("adds `cf:` keys only for active custom fields of the same record type; multi-select is not sortable", () => {
    const catalog = fieldCatalog("company", custom([{ type: "multi_select" }, { entity: "deal" }, { archivedAt: new Date() }, { type: "number" }]));
    const keys = [...catalog.keys()].filter((k) => k.startsWith("cf:"));
    expect(keys).toEqual(["cf:00000000-0000-4000-8000-000000000000", "cf:00000000-0000-4000-8000-000000000003"]);
    expect(catalog.get(keys[0])).toMatchObject({ type: "multi_select", sort: false, filter: true, column: true });
    expect(catalog.get(keys[1])).toMatchObject({ type: "number", sort: true });
  });
});

describe("company registry fields (013)", () => {
  it("are in the catalog with their types; VAT status and sources are choices", () => {
    const catalog = fieldCatalog("company", custom([{ type: "text" }]));
    for (const key of ["nip", "regon", "krs", "legalName", "legalForm", "pkd", "registeredAddress", "description"]) expect(catalog.get(key), key).toMatchObject({ type: "text", filter: true, sort: true, column: true });
    expect(catalog.get("vatStatus")).toMatchObject({ type: "enum", values: ["active", "exempt", "not_registered", "not_found"], filter: true });
    expect(catalog.get("registrySources")).toMatchObject({ type: "enum", values: ["vat", "gus", "krs"], filter: true, sort: false });
    expect(catalog.get("registryCheckedAt")).toMatchObject({ type: "timestamp", sort: true });
    expect(catalog.has("cf:00000000-0000-4000-8000-000000000000")).toBe(true);
    for (const messages of [en, pl]) {
      const enums = messages.views.enums as Record<string, Record<string, string>>;
      for (const v of ["active", "exempt", "not_registered", "not_found"]) expect(enums.vatStatus[v]).toBeTruthy();
      for (const v of ["vat", "gus", "krs"]) expect(enums.registrySources[v]).toBeTruthy();
    }
  });

  it("filters bind their values", () => {
    const catalog = fieldCatalog("company", []);
    const { where } = compileView("company", catalog, { columns: [], sort: [], filters: [
      { field: "nip", op: "eq", value: "7251234561" },
      { field: "vatStatus", op: "any_of", value: ["active"] },
      { field: "registrySources", op: "any_of", value: ["krs", "gus"] },
    ] }, { userId: "m", today: "2026-12-18" });
    const { sql, params } = new PgDialect().sqlToQuery(where!);
    expect(sql).not.toMatch(/7251234561|'active'|'krs'/);
    expect(params).toEqual(expect.arrayContaining(["7251234561", "active", ["krs", "gus"]]));
    expect(sql).toContain('"company"."registry_sources" &&');
  });
});
