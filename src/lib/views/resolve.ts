import { inArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import { company, deal, person, user } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { db, withoutQueryValues } from "@/lib/db";
import { stageLabels } from "@/lib/pipelines";
import { activeMembers } from "@/lib/team";
import { BUILT_IN, checkConfig, type FieldMeta, type Filter, KEPT, legacyParams, parseOverrides, type RefKind, sameJson, type ViewConfig, type ViewEntity, viewConfig } from "@/lib/views/config";
import { compileView } from "@/lib/views/compile";
import { fieldCatalog, fieldMetas, type ServerCatalog } from "@/lib/views/fields";
import { listViews, type ViewRow } from "@/lib/views/store";

export type Notice = { code: "view_not_found" | "link_unreadable" | "removed_field" | "removed_record"; count: number };
/** How a referenced record, stage or member reads in chips and pickers. */
export type RefLabel = { name: string; archived?: boolean; deactivated?: boolean };
export type Choice = { id: string; label: string };

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type ResolvedView = {
  /** The saved view in use; null: the built-in one. */
  base: ViewRow | null;
  baseConfig: ViewConfig;
  effective: ViewConfig;
  modified: boolean;
  notices: Notice[];
  catalog: ServerCatalog;
  /** The catalog without its SQL, for the browser and the table. */
  fields: FieldMeta[];
  views: ViewRow[];
  /** The URL parameters every link of the list keeps (FR-012). */
  query: Record<string, string>;
  labels: Record<string, RefLabel>;
  /** Small option lists for the filter sheet (members, pipelines, stages); records are searched on demand. */
  choices: Partial<Record<RefKind | "member", Choice[]>>;
};

/**
 * What a list shows (plan "resolution"): an old link redirects (FR-013); `?view=all` is the built-in view, `?view=<id>`
 * a view the member sees (else the built-in view with a notice), no `?view` the member's default when still visible.
 * Stored configurations pass the schema and the lenient check; URL overrides the strict one, or are all ignored with a
 * notice. Filters on records that no longer exist are dropped with a notice; archived stages and deactivated members stay.
 */
export async function resolveView(entity: ViewEntity, params: Params, userId: string): Promise<ResolvedView> {
  const legacy = legacyParams(entity, params);
  if (legacy) redirect(legacy);
  const [fields, views] = await Promise.all([activeFields(entity), listViews(entity, userId)]);
  const catalog = fieldCatalog(entity, fields);
  const notices: Notice[] = [];
  const viewParam = one(params.view);
  let base: ViewRow | null = null;
  if (viewParam && viewParam !== "all") {
    base = views.find((v) => v.id === viewParam) ?? null;
    if (!base) notices.push({ code: "view_not_found", count: 1 });
  } else if (!viewParam) base = views.find((v) => v.isDefault) ?? null;
  const stored = base && viewConfig.safeParse(base.config);
  const checked = checkConfig(stored?.success ? stored.data : BUILT_IN[entity], catalog, "lenient");
  const baseConfig = checked.ok ? checked.config : BUILT_IN[entity];
  if (checked.ok && checked.removed) notices.push({ code: "removed_field", count: checked.removed });

  const { overrides, unreadable } = parseOverrides(params);
  let effective = baseConfig;
  let readable = !unreadable;
  if (readable && Object.keys(overrides).length) {
    const strict = checkConfig({ ...baseConfig, ...overrides }, catalog, "strict");
    if (strict.ok) effective = strict.config;
    else readable = false;
  }
  if (!readable) notices.push({ code: "link_unreadable", count: 1 });
  const modified = readable && (["filters", "sort", "columns"] as const).some((k) => overrides[k] && !sameJson(overrides[k], baseConfig[k]));

  const { filters, labels, removed } = await referenced(catalog, effective.filters);
  if (removed) notices.push({ code: "removed_record", count: removed });
  const query: Record<string, string> = {};
  for (const k of KEPT) {
    const v = one(params[k]);
    if (v !== undefined && (readable || !["f", "sort", "cols"].includes(k))) query[k] = v;
  }
  return { base, baseConfig, effective: { ...effective, filters }, modified, notices, catalog, fields: fieldMetas(catalog), views, query, labels, choices: await choices(catalog) };
}

/**
 * Runs the list query of a resolved view. Any compile or database error of a view's configuration falls back to the
 * built-in view with the "could not be read" notice (SR-006): one bad shared or default view never breaks the page.
 */
export async function viewList<R>(entity: ViewEntity, view: ResolvedView, ctx: { userId: string; today: string }, list: (compiled: ReturnType<typeof compileView>) => Promise<R>): Promise<R> {
  try {
    return await withoutQueryValues(list(compileView(entity, view.catalog, view.effective, ctx)));
  } catch (error) {
    if (sameJson(view.effective, BUILT_IN[entity])) throw error;
    view.effective = BUILT_IN[entity];
    view.modified = false;
    view.notices.push({ code: "link_unreadable", count: 1 });
    return withoutQueryValues(list(compileView(entity, view.catalog, BUILT_IN[entity], ctx)));
  }
}

/** Labels of the records, stages and members the filters name; conditions on deleted records lose those ids. */
async function referenced(catalog: ServerCatalog, list: Filter[]) {
  const ids: Partial<Record<RefKind | "member", string[]>> = {};
  for (const f of list) {
    const field = catalog.get(f.field)!;
    const kind = field.type === "member" ? "member" : field.ref;
    if (kind && Array.isArray(f.value)) (ids[kind] ??= []).push(...f.value.map(String).filter((v) => v !== "me"));
  }
  const labels: Record<string, RefLabel> = {};
  const [companies, people, deals, members] = await Promise.all([
    ids.company ? db.select({ id: company.id, name: company.name }).from(company).where(inArray(company.id, ids.company)) : [],
    ids.person ? db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName }).from(person).where(inArray(person.id, ids.person)) : [],
    ids.deal ? db.select({ id: deal.id, name: deal.title }).from(deal).where(inArray(deal.id, ids.deal)) : [],
    ids.member ? db.select({ id: user.id, name: user.name, deactivatedAt: user.deactivatedAt }).from(user).where(inArray(user.id, ids.member)) : [],
  ]);
  for (const r of companies) labels[r.id] = { name: r.name };
  for (const r of people) labels[r.id] = { name: fullName(r) };
  for (const r of deals) labels[r.id] = { name: r.name };
  for (const r of members) labels[r.id] = { name: r.name, deactivated: Boolean(r.deactivatedAt) };
  if (ids.stage || ids.pipeline) {
    for (const [id, s] of await stageLabels()) {
      labels[id] = { name: `${s.pipelineName} · ${s.name}`, archived: s.archived || s.pipelineArchived };
      labels[s.pipelineId] = { name: s.pipelineName, archived: s.pipelineArchived };
    }
  }
  let removed = 0;
  const filters = list.flatMap((f) => {
    const field = catalog.get(f.field)!;
    if (!(field.ref || field.type === "member") || !Array.isArray(f.value)) return [f];
    const kept = f.value.filter((v) => v === "me" || labels[String(v)]);
    if (kept.length === f.value.length) return [f];
    removed++;
    return kept.length ? [{ ...f, value: kept }] : [];
  });
  return { filters, labels, removed };
}

async function choices(catalog: ServerCatalog) {
  const kinds = new Set([...catalog.values()].map((f) => (f.type === "member" ? "member" : f.ref)));
  const out: ResolvedView["choices"] = {};
  if (kinds.has("member")) out.member = (await activeMembers()).map((m) => ({ id: m.id, label: m.name }));
  if (kinds.has("stage") || kinds.has("pipeline")) {
    const stages = [...(await stageLabels())].filter(([, s]) => !s.archived && !s.pipelineArchived);
    out.stage = stages.map(([id, s]) => ({ id, label: `${s.pipelineName} · ${s.name}` }));
    out.pipeline = [...new Map(stages.map(([, s]) => [s.pipelineId, { id: s.pipelineId, label: s.pipelineName }])).values()];
  }
  return out;
}
