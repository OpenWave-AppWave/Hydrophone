import { randomBytes } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { company, customField, deal, pipelineStage, savedView, savedViewDefault } from "@/db/schema";
import { createCompany, listCompanies } from "@/lib/companies";
import { dealInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { BOARD_COLUMN_CAP, boardDeals, createDeal, listDeals } from "@/lib/deals";
import { encryptSecret } from "@/lib/secrets";
import { createMember } from "@/lib/team";
import { compileView } from "@/lib/views/compile";
import { BUILT_IN, type Filter, type Sort, type ViewConfig } from "@/lib/views/config";
import { fieldCatalog } from "@/lib/views/fields";
import { resolveView, viewList } from "@/lib/views/resolve";
import { createView, deleteView, getVisibleView, listViews, MAX_PERSONAL, restoreView, setDefaultView, updateView } from "@/lib/views/store";
import { forged } from "@/test/forge";
import { type Sales, sales } from "@/test/sales";

const t = randomBytes(4).toString("hex");
const today = "2026-12-18";
let actor = "";
let other = "";
let st: Sales;
const fields: Record<string, string> = {};
const companies: Record<string, string> = {};

async function member(name: string) {
  const result = await createMember(`views.${randomBytes(4).toString("hex")}@db-test.example`, name, `db-test-${t}${randomBytes(6).toString("hex")}`);
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}

beforeAll(async () => {
  actor = await member("View maker");
  other = await member("View colleague");
  st = await sales();
  // Direct inserts: a busy test database may be at the 50-field cap. Labelled with this run's tag, removed afterwards.
  const defs = [
    ["text", "text", []],
    ["number", "number", []],
    ["money", "money", []],
    ["date", "date", []],
    ["select", "select", [{ id: "log", label: "Logistics", archived: false }, { id: "ret", label: "Retail", archived: true }]],
    ["multi", "multi_select", [{ id: "a", label: "A", archived: false }, { id: "b", label: "B", archived: false }]],
    ["check", "checkbox", []],
  ] as const;
  for (const [key, type, options] of defs) {
    const [row] = await db
      .insert(customField)
      .values({ entity: "company", label: `View ${key} ${t}`, type, options: [...options], position: 20_000 })
      .returning({ id: customField.id });
    fields[key] = row.id;
  }
  const make = async (name: string, city: string | null, custom: Record<string, unknown>) => {
    companies[name] = await createCompany(actor, { name: `${name} ${t}`, website: null, phone: null, city }, db, custom);
  };
  await make("alpha", "Kraków", { [fields.text]: "Hello world", [fields.number]: 10, [fields.money]: { minor: 500_000, currency: "PLN" }, [fields.date]: "2026-12-10", [fields.select]: "log", [fields.multi]: ["a", "b"], [fields.check]: true });
  await make("beta", "Warszawa", { [fields.number]: 3.5, [fields.money]: { minor: 900_000, currency: "EUR" }, [fields.date]: "2026-12-25", [fields.select]: "ret", [fields.multi]: ["b"] });
  await make("gamma", null, {});
  await make("delta", "x'); drop table company;--", { [fields.text]: "100%" });
});

afterAll(async () => {
  await db.delete(savedView).where(inArray(savedView.ownerId, [actor, other]));
  await db.delete(company).where(like(company.name, `% ${t}`));
  await db.delete(customField).where(like(customField.label, `% ${t}`));
  await db.$client.end();
});

const catalog = async () => fieldCatalog("company", await db.select().from(customField).where(like(customField.label, `% ${t}`)));
/** Names (without the tag) of this run's companies matching the filters, in the given order. */
async function names(filters: Filter[], sort: Sort[] = [{ field: "name", dir: "asc" }]) {
  const config: ViewConfig = { columns: [], filters: [{ field: "name", op: "contains", value: t }, ...filters], sort };
  const { rows } = await listCompanies(compileView("company", await catalog(), config, { userId: actor, today }));
  return rows.map((r) => r.name.replace(` ${t}`, ""));
}
const cf = (key: string) => `cf:${fields[key]}`;

describe("filters on real rows (US1, FR-003)", () => {
  it("text: contains, does not contain, is, empty (an absent key) and not empty", async () => {
    expect(await names([{ field: cf("text"), op: "contains", value: "WORLD" }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("text"), op: "not_contains", value: "world" }])).toEqual(["beta", "delta", "gamma"]);
    expect(await names([{ field: cf("text"), op: "eq", value: "hello WORLD" }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("text"), op: "empty" }])).toEqual(["beta", "gamma"]);
    expect(await names([{ field: cf("text"), op: "not_empty" }])).toEqual(["alpha", "delta"]);
    expect(await names([{ field: "city", op: "empty" }])).toEqual(["gamma"]);
  });

  it("numbers and money: ranges, no value never matches, another currency never matches", async () => {
    expect(await names([{ field: cf("number"), op: "gte", value: 10 }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("number"), op: "lte", value: 10 }])).toEqual(["alpha", "beta"]);
    expect(await names([{ field: cf("number"), op: "between", value: [3, 4] }])).toEqual(["beta"]);
    expect(await names([{ field: cf("number"), op: "eq", value: 3.5 }])).toEqual(["beta"]);
    expect(await names([{ field: cf("money"), op: "gte", value: { currency: "PLN", minor: 100_000 } }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("money"), op: "gte", value: { currency: "EUR", minor: 100_000 } }])).toEqual(["beta"]);
    expect(await names([{ field: "people", op: "eq", value: 0 }])).toEqual(["alpha", "beta", "delta", "gamma"]);
  });

  it("dates: relative tokens against the Warsaw day; created on the Warsaw calendar day", async () => {
    expect(await names([{ field: cf("date"), op: "before", value: "today" }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("date"), op: "between", value: ["today", "today+7"] }])).toEqual(["beta"]);
    expect(await names([{ field: cf("date"), op: "on", value: "2026-12-10" }])).toEqual(["alpha"]);
    // 22:30 UTC on 30 June is already 1 July in Warsaw (summer time).
    await db.update(company).set({ createdAt: new Date("2026-06-30T22:30:00Z") }).where(eq(company.id, companies.gamma));
    expect(await names([{ field: "createdAt", op: "on", value: "2026-07-01" }])).toEqual(["gamma"]);
    expect(await names([{ field: "createdAt", op: "on", value: "2026-06-30" }])).toEqual([]);
    expect(await names([{ field: "createdAt", op: "before", value: "today-30" }])).toEqual(["gamma"]);
  });

  it("selects, multi-selects and checkboxes; an archived option keeps matching", async () => {
    expect(await names([{ field: cf("select"), op: "any_of", value: ["log", "ret"] }])).toEqual(["alpha", "beta"]);
    expect(await names([{ field: cf("select"), op: "any_of", value: ["ret"] }])).toEqual(["beta"]);
    expect(await names([{ field: cf("select"), op: "none_of", value: ["log"] }])).toEqual(["beta", "delta", "gamma"]);
    expect(await names([{ field: cf("multi"), op: "all_of", value: ["a", "b"] }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("multi"), op: "any_of", value: ["b"] }])).toEqual(["alpha", "beta"]);
    expect(await names([{ field: cf("multi"), op: "none_of", value: ["a"] }])).toEqual(["beta", "delta", "gamma"]);
    expect(await names([{ field: cf("check"), op: "checked" }])).toEqual(["alpha"]);
    expect(await names([{ field: cf("check"), op: "not_checked" }])).toEqual(["beta", "delta", "gamma"]);
  });

  it("SQL-ish values match only literally and never fail (A1)", async () => {
    expect(await names([{ field: "city", op: "contains", value: "'); drop table company;--" }])).toEqual(["delta"]);
    expect(await names([{ field: cf("text"), op: "contains", value: "%" }])).toEqual(["delta"]);
    expect(await names([{ field: "city", op: "eq", value: "' or 1=1 --" }])).toEqual([]);
  });

  it("sorts put records without a value last in both directions (FR-004)", async () => {
    expect(await names([], [{ field: "city", dir: "asc" }])).toEqual(["alpha", "beta", "delta", "gamma"]);
    expect(await names([], [{ field: "city", dir: "desc" }])).toEqual(["delta", "beta", "alpha", "gamma"]);
    // Without a value: last, in the tie-break order (newest id first) whatever the direction.
    const byNumber = await names([], [{ field: cf("number"), dir: "desc" }]);
    expect(byNumber.slice(0, 2)).toEqual(["alpha", "beta"]);
    expect(byNumber.slice(2)).toEqual((await names([], [{ field: cf("number"), dir: "asc" }])).slice(2));
    expect((await names([], [{ field: cf("number"), dir: "asc" }])).slice(0, 2)).toEqual(["beta", "alpha"]);
    expect((await names([], [{ field: cf("select"), dir: "desc" }])).slice(0, 2)).toEqual(["beta", "alpha"]);
  });

  it("deals: pipeline, stage kind and amount (nulls last); an archived stage matches nothing", async () => {
    const mk = async (title: string, amount: string, stageId = st.lead) => {
      const r = await createDeal(actor, dealInput.parse({ title: `${title} ${t}`, amount, currency: "PLN", pipelineId: st.id, stageId, ownerId: actor, companyId: "", personId: "", expectedClose: "", lostReason: "" }));
      if (!r.ok) throw new Error(r.error);
      return r.id;
    };
    const big = await mk("Big", "20000");
    const none = await mk("None", "");
    const small = await mk("Small", "100");
    await mk("Won", "50000", st.won);
    const [archived] = await db.insert(pipelineStage).values({ pipelineId: st.id, name: `Old ${t}`, position: 999, kind: "open", archivedAt: new Date() }).returning({ id: pipelineStage.id });
    try {
      const dealCatalog = fieldCatalog("deal", []);
      const run = (filters: Filter[], sort: Sort[] = []) =>
        listDeals({ q: t, ...compileView("deal", dealCatalog, { columns: [], filters, sort }, { userId: actor, today }) }).then((r) => r.rows.map((d) => d.id));
      const open: Filter[] = [
        { field: "pipelineId", op: "any_of", value: [st.id] },
        { field: "stageKind", op: "any_of", value: ["open"] },
      ];
      expect(await run(open, [{ field: "amount", dir: "desc" }])).toEqual([big, small, none]);
      expect(await run(open, [{ field: "amount", dir: "asc" }])).toEqual([small, big, none]);
      expect(await run([{ field: "stageId", op: "any_of", value: [archived.id] }])).toEqual([]);
      expect(await run([{ field: "ownerId", op: "any_of", value: ["me"] }, { field: "amount", op: "gte", value: { currency: "PLN", minor: 1_000_000 } }])).toHaveLength(2);
    } finally {
      await db.delete(deal).where(like(deal.title, `% ${t}`));
      await db.delete(pipelineStage).where(eq(pipelineStage.id, archived.id));
    }
  });
});

describe("board cap (T026a)", () => {
  it("shows at most 50 cards per stage, newest first, while the stats count and sum every matching deal", async () => {
    const values = Array.from({ length: BOARD_COLUMN_CAP + 10 }, (_, i) => ({
      title: `Cap ${i} ${t}`,
      amountMinor: 100,
      currency: "PLN",
      pipelineId: st.id,
      stageId: st.qualified,
      ownerId: other,
      updatedAt: new Date(Date.now() + i * 1000),
    }));
    await db.insert(deal).values(values);
    try {
      const where = compileView("deal", fieldCatalog("deal", []), { columns: [], sort: [], filters: [{ field: "ownerId", op: "any_of", value: ["me"] }] }, { userId: other, today }).where;
      const { deals, stats } = await boardDeals({ pipelineId: st.id, where });
      const cards = deals.filter((d) => d.stageId === st.qualified);
      expect(cards).toHaveLength(BOARD_COLUMN_CAP);
      expect(cards[0].title).toBe(`Cap ${BOARD_COLUMN_CAP + 9} ${t}`);
      expect(stats.filter((s) => s.stageId === st.qualified)).toEqual([{ stageId: st.qualified, currency: "PLN", count: BOARD_COLUMN_CAP + 10, sum: (BOARD_COLUMN_CAP + 10) * 100, priced: BOARD_COLUMN_CAP + 10 }]);
    } finally {
      await db.delete(deal).where(like(deal.title, `Cap % ${t}`));
    }
  });
});

const config = (filters: Filter[] = []): ViewConfig => ({ columns: ["city"], filters, sort: [] });
async function view(owner: string, name: string, shared: boolean, entity: "company" | "task" = "company") {
  const r = await createView(owner, { entity, name, shared, config: config() });
  if (!r.ok) throw new Error(r.error);
  return r.id;
}
const stamp = async (id: string) => (await db.select({ u: savedView.updatedAt }).from(savedView).where(eq(savedView.id, id)))[0].u;

describe("saved views (US2–US4, SR-003)", () => {
  it("a personal view is invisible to others in every operation (A2, A3)", async () => {
    const mine = await view(actor, `Mine ${t}`, false);
    const team = await view(actor, `Team ${t}`, true);
    expect((await listViews("company", other)).map((v) => v.id)).toContain(team);
    expect((await listViews("company", other)).map((v) => v.id)).not.toContain(mine);
    expect(await getVisibleView(other, "company", mine)).toBeNull();
    expect(await getVisibleView(actor, "task", mine)).toBeNull();
    expect(await updateView(other, "company", mine, await stamp(mine), { name: "Taken over" })).toEqual({ ok: false, error: "view_not_found" });
    expect(await deleteView(other, "company", mine)).toEqual({ ok: false, error: "view_not_found" });
    expect(await setDefaultView(other, "company", mine)).toEqual({ ok: false, error: "view_not_found" });
    expect(await deleteView(actor, "task", mine)).toEqual({ ok: false, error: "view_not_found" });
    // Any member changes a shared view, stamped with who did it.
    const changed = await updateView(other, "company", team, await stamp(team), { config: config([{ field: "city", op: "contains", value: "Krak" }]) });
    expect(changed.ok).toBe(true);
    const listed = (await listViews("company", actor)).find((v) => v.id === team)!;
    expect(listed.updatedByName).toBe("View colleague");
  });

  it("refuses a stale save (FR-008) and a non-owner's Make personal; names are unique per scope (FR-009)", async () => {
    const id = await view(actor, `Stale ${t}`, true);
    const loaded = await stamp(id);
    expect((await updateView(actor, "company", id, loaded, { name: `Stale 2 ${t}` })).ok).toBe(true);
    expect(await updateView(other, "company", id, loaded, { name: `Stale 3 ${t}` })).toEqual({ ok: false, error: "view_changed" });
    expect(await updateView(other, "company", id, await stamp(id), { shared: false })).toEqual({ ok: false, error: "view_not_found" });
    expect((await updateView(actor, "company", id, await stamp(id), { shared: false })).ok).toBe(true);

    await view(actor, `Kraków ${t}`, true);
    expect(await createView(other, { entity: "company", name: `KRAKÓW ${t}`, shared: true, config: config() })).toEqual({ ok: false, error: "view_name_taken" });
    await view(actor, `Private ${t}`, false);
    expect(await createView(actor, { entity: "company", name: `private ${t}`, shared: false, config: config() })).toEqual({ ok: false, error: "view_name_taken" });
    expect((await createView(other, { entity: "company", name: `Private ${t}`, shared: false, config: config() })).ok).toBe(true);
  });

  it("caps personal views per member and list (A4); the database refuses an oversized config", async () => {
    const existing = await db.$count(savedView, and(eq(savedView.ownerId, other), eq(savedView.entity, "task")));
    await db.insert(savedView).values(Array.from({ length: MAX_PERSONAL - existing }, (_, i) => ({ entity: "task" as const, name: `Fill ${i} ${t}`, ownerId: other, config: config() })));
    expect(await createView(other, { entity: "task", name: `One more ${t}`, shared: false, config: config() })).toEqual({ ok: false, error: "view_limit" });
    await expect(db.insert(savedView).values({ entity: "task", name: `Huge ${t}`, ownerId: other, config: { columns: [], sort: [], filters: [], pad: "x".repeat(40_000) } as unknown as ViewConfig })).rejects.toThrow();
  });

  it("delete and Undo keep the id and the members' defaults; a forged, expired or foreign token is refused (FR-014, A6)", async () => {
    const id = await view(actor, `Undo ${t}`, true);
    expect(await setDefaultView(other, "company", id)).toEqual({ ok: true });
    const removed = await deleteView(other, "company", id);
    if (!removed.ok) throw new Error(removed.error);
    expect(await db.$count(savedViewDefault, eq(savedViewDefault.viewId, id))).toBe(0);
    expect((await resolveView("company", {}, other)).base).toBeNull();

    expect(await restoreView(actor, forged(removed.token))).toEqual({ ok: false, error: "view_not_found" });
    expect(await restoreView(actor, removed.token)).toEqual({ ok: true, id, entity: "company" });
    expect(await restoreView(actor, removed.token)).toEqual({ ok: false, error: "view_not_found" });
    const [row] = await db.select().from(savedView).where(eq(savedView.id, id));
    expect(row).toMatchObject({ ownerId: actor, shared: true, name: `Undo ${t}` });
    expect((await resolveView("company", {}, other)).base?.id).toBe(id);

    const personal = await view(actor, `Mine undo ${t}`, false);
    const gone = await deleteView(actor, "company", personal);
    if (!gone.ok) throw new Error(gone.error);
    expect(await restoreView(other, gone.token)).toEqual({ ok: false, error: "view_not_found" });
    const expired = encryptSecret(JSON.stringify({ exp: Date.now() - 1, row: { ...row, id: crypto.randomUUID(), name: `Expired ${t}` }, defaults: [] }), "saved_view:undo");
    expect(await restoreView(actor, expired)).toEqual({ ok: false, error: "view_not_found" });
    const otherPurpose = encryptSecret(JSON.stringify({ exp: Date.now() + 60_000, row, defaults: [] }), "app_setting:system_smtp:password");
    expect(await restoreView(actor, otherPurpose)).toEqual({ ok: false, error: "view_not_found" });
  });
});

describe("resolveView (FR-010, FR-012)", () => {
  it("no ?view applies my visible default; ?view=all the built-in; a hidden or other list's view the built-in with a notice", async () => {
    const mine = await view(actor, `Default ${t}`, false);
    const theirs = await view(other, `Theirs ${t}`, false);
    const tasks = await view(actor, `Tasks ${t}`, true, "task");
    await setDefaultView(actor, "company", mine);
    expect((await resolveView("company", {}, actor)).base?.id).toBe(mine);
    expect((await resolveView("company", {}, other)).base?.id).not.toBe(mine);
    const all = await resolveView("company", { view: "all" }, actor);
    expect(all.base).toBeNull();
    expect(all.effective).toEqual(BUILT_IN.company);
    for (const id of [theirs, tasks, "not-a-uuid"]) {
      const shown = await resolveView("company", { view: id }, actor);
      expect(shown.base).toBeNull();
      expect(shown.notices.map((n) => n.code)).toEqual(["view_not_found"]);
    }
  });

  it("overrides replace parts and mark Modified; an unknown key drops them all with a notice", async () => {
    const id = await view(actor, `Override ${t}`, true);
    const f = Buffer.from(JSON.stringify([{ field: "city", op: "contains", value: "Krak" }])).toString("base64url");
    const shown = await resolveView("company", { view: id, f, sort: "name:asc" }, actor);
    expect(shown.modified).toBe(true);
    expect(shown.effective).toEqual({ columns: ["city"], filters: [{ field: "city", op: "contains", value: "Krak" }], sort: [{ field: "name", dir: "asc" }] });
    expect(shown.query).toMatchObject({ view: id, f, sort: "name:asc" });
    const bad = await resolveView("company", { view: id, sort: "password:asc", f }, actor);
    expect(bad.modified).toBe(false);
    expect(bad.effective.filters).toEqual([]);
    expect(bad.notices.map((n) => n.code)).toEqual(["link_unreadable"]);
    expect(bad.query).toEqual({ view: id });
  });

  it("a view whose query fails falls back to the built-in view with a notice instead of an error page (SR-006)", async () => {
    const f = Buffer.from(JSON.stringify([{ field: "city", op: "contains", value: "x" }])).toString("base64url");
    const shown = await resolveView("company", { f }, actor);
    const seen: unknown[] = [];
    const result = await viewList("company", shown, { userId: actor, today }, async (c) => {
      seen.push(c.where);
      if (c.where) throw new Error("database query failed (22008)");
      return "built-in";
    });
    expect(result).toBe("built-in");
    expect(seen).toHaveLength(2);
    expect(shown.effective).toEqual(BUILT_IN.company);
    expect(shown.notices.map((n) => n.code)).toEqual(["link_unreadable"]);
    await expect(viewList("company", await resolveView("company", { view: "all" }, actor), { userId: actor, today }, async () => Promise.reject(new Error("down")))).rejects.toThrow("down");
  });

  it("a condition on a deleted company is dropped with a notice", async () => {
    const gone = await createCompany(actor, { name: `Gone ${t}`, website: null, phone: null, city: null });
    await db.delete(company).where(eq(company.id, gone));
    const f = Buffer.from(JSON.stringify([{ field: "companyId", op: "any_of", value: [gone] }])).toString("base64url");
    const shown = await resolveView("person", { f }, actor);
    expect(shown.effective.filters).toEqual([]);
    expect(shown.notices).toEqual([{ code: "removed_record", count: 1 }]);
  });
});
