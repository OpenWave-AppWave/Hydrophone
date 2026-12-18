import { z } from "zod";
import { CURRENCIES, type CustomEntity, type CustomOption, MAX_AMOUNT_MINOR } from "@/lib/crm-constants";
import { addDays } from "@/lib/warsaw";

/**
 * 009: a list's view configuration, its checks and its URL form. Dependency-free (no database), so the filter and
 * column sheets run the same checks in the browser. Only `compile.ts` turns a checked configuration into SQL.
 */
export type ViewEntity = CustomEntity;
export type FieldType = "text" | "url" | "email" | "phone" | "number" | "money" | "date" | "timestamp" | "select" | "multi_select" | "checkbox" | "member" | "ref" | "enum";
export type RefKind = "company" | "person" | "deal" | "pipeline" | "stage";

export const OPS = ["contains", "not_contains", "eq", "gte", "lte", "between", "on", "before", "after", "any_of", "all_of", "none_of", "empty", "not_empty", "checked", "not_checked"] as const;
export type Op = (typeof OPS)[number];

const TEXT: readonly Op[] = ["contains", "not_contains", "eq", "empty", "not_empty"];
const NUMBER: readonly Op[] = ["eq", "gte", "lte", "between", "empty", "not_empty"];
const DATE: readonly Op[] = ["on", "before", "after", "between", "empty", "not_empty"];
const CHOICE: readonly Op[] = ["any_of", "none_of", "empty", "not_empty"];
/** FR-003. */
export const OPS_BY_TYPE: Record<FieldType, readonly Op[]> = {
  text: TEXT,
  url: TEXT,
  email: TEXT,
  phone: TEXT,
  number: NUMBER,
  money: NUMBER,
  date: DATE,
  timestamp: DATE,
  select: CHOICE,
  ref: CHOICE,
  enum: CHOICE,
  member: CHOICE,
  multi_select: ["any_of", "all_of", "none_of", "empty", "not_empty"],
  checkbox: ["checked", "not_checked"],
};
/** Operators that take no value. */
export const NO_VALUE: readonly Op[] = ["empty", "not_empty", "checked", "not_checked"];

/** What the browser and the checks know of a field; the server catalog (`fields.ts`) adds the SQL. */
export type FieldMeta = {
  key: string;
  type: FieldType;
  /** A custom field's label; built-ins are labelled by the message `views.fields.<entity>.<key>`. */
  label?: string;
  options?: CustomOption[];
  values?: readonly string[];
  ref?: RefKind;
  filter: boolean;
  sort: boolean;
  /** Offered in Columns; the name column (`first`) is always shown and never listed. */
  column: boolean;
  first?: boolean;
};
export type Catalog = ReadonlyMap<string, FieldMeta>;

// --- Shape (SR-002): the same schema for actions, stored rows and URL overrides ---

const key = z.string().min(1).max(64);
const scalar = z.union([z.string().max(200), z.number()]);
const value = z.union([scalar, z.array(scalar).max(50), z.strictObject({ currency: z.string().max(3), minor: z.union([z.number(), z.array(z.number()).length(2)]) })]).optional();
const unique = (list: string[]) => new Set(list).size === list.length;
const filters = z.array(z.strictObject({ field: key, op: z.enum(OPS), value })).max(20);
const sort = z
  .array(z.strictObject({ field: key, dir: z.enum(["asc", "desc"]) }))
  .max(3)
  .refine((s) => unique(s.map((x) => x.field)));
const columns = z.array(key).max(30).refine(unique);
export const viewConfig = z.strictObject({ columns, filters, sort });
export type ViewConfig = z.output<typeof viewConfig>;
export type Filter = ViewConfig["filters"][number];
export type Sort = ViewConfig["sort"][number];
export type MoneyValue = { currency: string; minor: number | number[] };

// --- Values per type ---

const DAY = /^today(?:([+-])(\d{1,4}))?$/;
const isoDate = z.iso.date();
const MAX_DAYS = 3650;
/** Days from today of a relative token, or null for an ISO date (or nonsense). */
const offset = (token: string) => {
  const m = DAY.exec(token);
  return m ? (m[1] === "-" ? -1 : 1) * Number(m[2] ?? 0) : null;
};
// Fixed dates stay within what every date column takes (Postgres refuses year 0).
export const isDateToken = (v: unknown): v is string =>
  typeof v === "string" && ((isoDate.safeParse(v).success && v >= "1900-01-01" && v <= "2200-12-31") || (DAY.test(v) && Math.abs(offset(v)!) <= MAX_DAYS));
/** `today`, `today+N`, `today-N` against the Warsaw day `today`; ISO dates as they are. */
export const resolveDay = (token: string, today: string) => {
  const n = offset(token);
  return n === null ? token : addDays(today, n);
};

const isUuid = (v: unknown) => z.uuid().safeParse(v).success;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 1e15;
const minor = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_AMOUNT_MINOR;
const pair = <T>(v: unknown, ok: (x: unknown) => x is T): v is [T, T] => Array.isArray(v) && v.length === 2 && ok(v[0]) && ok(v[1]);

/** The value of `op` on `field`, checked against the field's type (and its options); undefined when it is not valid. */
export function checkValue(field: FieldMeta, op: Op, value: unknown): { value: unknown } | undefined {
  if (!OPS_BY_TYPE[field.type].includes(op)) return undefined;
  if (NO_VALUE.includes(op)) return value === undefined || value === null ? { value: undefined } : undefined;
  switch (field.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof value === "string" && value.trim() ? { value: value.trim() } : undefined;
    case "number":
      if (op === "between") return pair(value, finite) && value[0] <= value[1] ? { value } : undefined;
      return finite(value) ? { value } : undefined;
    case "money": {
      const money = value as MoneyValue | undefined;
      if (!money || typeof money !== "object" || !(CURRENCIES as readonly string[]).includes(money.currency)) return undefined;
      const ok = op === "between" ? pair(money.minor, minor) && money.minor[0] <= money.minor[1] : minor(money.minor);
      return ok ? { value: { currency: money.currency, minor: money.minor } } : undefined;
    }
    case "date":
    case "timestamp": {
      if (op !== "between") return isDateToken(value) ? { value } : undefined;
      if (!pair(value, isDateToken)) return undefined;
      const [a, b] = value.map(offset);
      // Ordered when both are dates or both relative; a mix depends on the day and is left as given.
      const ordered = a === null && b === null ? value[0] <= value[1] : a === null || b === null || a <= b;
      return ordered ? { value } : undefined;
    }
    default: {
      if (!Array.isArray(value) || !value.length || value.length > 50 || !unique(value.map(String))) return undefined;
      const allowed =
        field.type === "select" || field.type === "multi_select"
          ? (v: unknown) => field.options!.some((o) => o.id === v)
          : field.type === "enum"
            ? (v: unknown) => field.values!.includes(v as string)
            : field.type === "member"
              ? (v: unknown) => typeof v === "string" && v.length >= 1 && v.length <= 100
              : isUuid;
      return value.every(allowed) ? { value } : undefined;
    }
  }
}

export const MAX_CONFIG_BYTES = 16_384;

export type Checked = { ok: true; config: ViewConfig; removed: number } | { ok: false };

/**
 * Checks a configuration against the list's catalog (SR-001/002). `strict` (actions, URL overrides) refuses anything
 * unknown or invalid; `lenient` (stored views) drops it and counts the conditions lost with a removed field. Select
 * options that no longer exist (purged) are dropped from a condition in lenient mode.
 */
export function checkConfig(config: ViewConfig, catalog: Catalog, mode: "strict" | "lenient"): Checked {
  const strict = mode === "strict";
  let removed = 0;
  const out: ViewConfig = { columns: [], filters: [], sort: [] };
  for (const f of config.filters) {
    const field = catalog.get(f.field);
    let checked = field?.filter ? checkValue(field, f.op, f.value) : undefined;
    if (!checked && !strict && field?.options && Array.isArray(f.value)) {
      const kept = f.value.filter((v) => field.options!.some((o) => o.id === v));
      checked = kept.length ? checkValue(field, f.op, kept) : undefined;
    }
    if (checked) out.filters.push({ field: f.field, op: f.op, ...(checked.value !== undefined && { value: checked.value as Filter["value"] }) });
    else if (strict) return { ok: false };
    else if (!field) removed++;
  }
  for (const c of config.columns) {
    if (catalog.get(c)?.column) out.columns.push(c);
    else if (strict) return { ok: false };
  }
  for (const s of config.sort) {
    if (catalog.get(s.field)?.sort) out.sort.push(s);
    else if (strict) return { ok: false };
  }
  // SR-006: what the database's size check on stored views allows.
  if (strict && new TextEncoder().encode(JSON.stringify(out)).length > MAX_CONFIG_BYTES) return { ok: false };
  return { ok: true, config: out, removed };
}

// --- URL form (FR-012) ---

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
/** The `?f=` cap before decoding (SR-002). */
export const MAX_F = 4096;

/** Filters as base64url JSON (`?f=`), UTF-8 safe, in the browser and on the server. */
export function encodeFilters(list: Filter[]) {
  let binary = "";
  for (const byte of new TextEncoder().encode(JSON.stringify(list))) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeFilters(text: string): Filter[] | null {
  if (text.length > MAX_F || !/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    const parsed = filters.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const encodeSort = (list: Sort[]) => list.map((s) => `${s.field}:${s.dir}`).join(",");

/**
 * The overrides of a list URL: `f` (filters), `sort` (`field:dir,…`) and `cols` (`field,…`; empty = name only). Each
 * replaces that part of the view. `unreadable`: one of them is malformed, so the caller ignores them all.
 */
export function parseOverrides(params: Params): { overrides: Partial<ViewConfig>; unreadable: boolean } {
  const overrides: Partial<ViewConfig> = {};
  let unreadable = false;
  const f = one(params.f);
  if (f !== undefined) {
    const list = decodeFilters(f);
    if (list) overrides.filters = list;
    else unreadable = true;
  }
  const s = one(params.sort);
  if (s !== undefined) {
    const parsed = s.length <= 300 && sort.safeParse(s ? s.split(",").map((part) => ({ field: part.split(":")[0], dir: part.split(":")[1] })) : []);
    if (parsed && parsed.success) overrides.sort = parsed.data;
    else unreadable = true;
  }
  const c = one(params.cols);
  if (c !== undefined) {
    const parsed = c.length <= 2400 && columns.safeParse(c ? c.split(",") : []);
    if (parsed && parsed.success) overrides.columns = parsed.data;
    else unreadable = true;
  }
  return { overrides, unreadable };
}

export const LIST_PATH: Record<ViewEntity, string> = { person: "/people", company: "/companies", deal: "/deals", task: "/tasks" };

/** The parameters a list keeps across pager, sort links, chips and the layout switch. */
export const KEPT = ["view", "f", "sort", "cols", "q", "layout", "pipeline"] as const;

/** `path` with `query` changed: null removes a parameter; the page number never carries over. */
export function listHref(path: string, query: Record<string, string>, change: Record<string, string | null> = {}) {
  const next = new URLSearchParams(query);
  next.delete("page");
  for (const [k, v] of Object.entries(change)) {
    if (v === null) next.delete(k);
    else next.set(k, v);
  }
  return next.size ? `${path}?${next}` : path;
}

/** "Clear filters" of an empty result: drop the search and the overrides; without them, the built-in view. */
export function clearHref(path: string, query: Record<string, string>) {
  const changed = ["q", "f", "sort", "cols"].some((k) => k in query);
  return changed ? listHref(path, query, { q: null, f: null, sort: null, cols: null }) : listHref(path, query, { view: "all" });
}

/**
 * FR-013: the URL of an old list link with its parameters as filters, or null when there is nothing to translate.
 * Deals: `view=list` → `layout=list`, `owner=me` → owner is me, `stage=<uuid>` → stage filter (an old stage key is
 * dropped), on the list `pipeline=<uuid>` → pipeline filter (on the board it stays the board's pipeline). Tasks:
 * `assignee=anyone`, `status=done`, `due=overdue|today|week` → the built-in filters changed accordingly.
 */
export function legacyParams(entity: ViewEntity, params: Params): string | null {
  if (entity !== "deal" && entity !== "task") return null;
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    const first = one(v);
    if (first !== undefined) query.set(k, first);
  }
  const take = (name: string) => {
    const v = query.get(name);
    query.delete(name);
    return v;
  };
  let changed = false;
  let list: Filter[] | null = null;
  if (entity === "deal") {
    const add: Filter[] = [];
    const view = query.get("view");
    if (view === "list" || view === "board") {
      take("view");
      if (view === "list") query.set("layout", "list");
      changed = true;
    }
    if (query.has("owner")) {
      if (take("owner") === "me") add.push({ field: "ownerId", op: "any_of", value: ["me"] });
      changed = true;
    }
    if (query.has("stage")) {
      const stage = take("stage");
      if (isUuid(stage)) add.push({ field: "stageId", op: "any_of", value: [stage!] });
      changed = true;
    }
    if (query.get("layout") === "list" && query.has("pipeline")) {
      const pipeline = take("pipeline");
      if (isUuid(pipeline)) add.push({ field: "pipelineId", op: "any_of", value: [pipeline!] });
      changed = true;
    }
    if (add.length) list = [...(decodeFilters(query.get("f") ?? "") ?? []), ...add];
  } else if (["assignee", "status", "due"].some((k) => query.has(k))) {
    const anyone = take("assignee") === "anyone";
    const done = take("status") === "done";
    const due = take("due");
    list = [
      ...(anyone ? [] : [{ field: "assigneeId", op: "any_of", value: ["me"] } as Filter]),
      { field: "status", op: "any_of", value: [done ? "done" : "open"] },
      ...(due === "overdue"
        ? [{ field: "dueDate", op: "before", value: "today" } as Filter]
        : due === "today"
          ? [{ field: "dueDate", op: "on", value: "today" } as Filter]
          : due === "week"
            ? [{ field: "dueDate", op: "between", value: ["today", "today+6"] } as Filter]
            : []),
    ];
    changed = true;
  }
  if (!changed) return null;
  if (list) {
    // The filters replace the base view's, so the link shows the records it showed before.
    if (!query.has("view")) query.set("view", "all");
    query.set("f", encodeFilters(list));
  }
  query.delete("page");
  return query.size ? `${LIST_PATH[entity]}?${query}` : LIST_PATH[entity];
}

/** FR-011: the views every list has without a saved one (today's columns and order; tasks: my open ones by due date). */
export const BUILT_IN: Record<ViewEntity, ViewConfig> = {
  person: { columns: ["companyId", "email", "phone", "updatedAt"], filters: [], sort: [{ field: "updatedAt", dir: "desc" }] },
  company: { columns: ["city", "website", "phone", "people", "updatedAt"], filters: [], sort: [{ field: "updatedAt", dir: "desc" }] },
  deal: { columns: ["pipelineId", "stageId", "amount", "companyId", "ownerId", "expectedClose"], filters: [], sort: [{ field: "updatedAt", dir: "desc" }] },
  task: {
    columns: ["dueDate", "assigneeId", "record"],
    filters: [
      { field: "assigneeId", op: "any_of", value: ["me"] },
      { field: "status", op: "any_of", value: ["open"] },
    ],
    sort: [{ field: "dueDate", dir: "asc" }],
  },
};

export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * FR-013a: the board's pipeline. `?pipeline=` when it names an active one; else the one pipeline the view filters on;
 * else (several or none) the first by position. `pipelines`: the active ones in position order.
 */
export function boardPipeline<P extends { id: string }>(param: string | undefined, list: Filter[], pipelines: P[]): P {
  const filtered = list.find((f) => f.field === "pipelineId" && f.op === "any_of");
  const only = Array.isArray(filtered?.value) && filtered.value.length === 1 ? filtered.value[0] : undefined;
  return pipelines.find((p) => p.id === param) ?? pipelines.find((p) => p.id === only) ?? pipelines[0];
}
