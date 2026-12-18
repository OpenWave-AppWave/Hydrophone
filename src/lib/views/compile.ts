import { and, asc, desc, inArray, not, or, type SQL, sql } from "drizzle-orm";
import { company, deal, person, task } from "@/db/schema";
import { escapeLike } from "@/lib/like";
import type { Filter, MoneyValue, ViewConfig, ViewEntity } from "@/lib/views/config";
import { resolveDay } from "@/lib/views/config";
import type { Field, ServerCatalog } from "@/lib/views/fields";

const TABLES = { person, company, deal, task } as const;
/** After the view's sort: the house tie-breaks, so pages stay stable (FR-004). */
const TIEBREAK: Record<ViewEntity, SQL[]> = {
  person: [desc(person.id)],
  company: [desc(company.id)],
  deal: [desc(deal.id)],
  task: [asc(task.createdAt), asc(task.id)],
};

type Context = { userId: string; today: string };

/**
 * The only path from a view configuration to SQL (SR-001): keys are looked up in the catalog (built-ins map to fixed
 * expressions, custom fields bind their id as a parameter), values are always bound. The configuration must have
 * passed `checkConfig`; whatever is not in the catalog is skipped. Callers run the query in `withoutQueryValues`.
 * `orderBy` is undefined without a sort: the list's own order applies.
 */
export function compileView(entity: ViewEntity, catalog: ServerCatalog, config: ViewConfig, ctx: Context): { where: SQL | undefined; orderBy: SQL[] | undefined } {
  const table = TABLES[entity];
  const where = and(
    ...config.filters.map((f) => {
      const field = catalog.get(f.field);
      return field?.filter ? (field.builtIn ? builtInFilter(field, f, ctx) : customFilter(table.custom, field, f, ctx)) : undefined;
    }),
  );
  const orderBy = config.sort.flatMap(({ field: key, dir }) => {
    const field = catalog.get(key);
    if (!field?.sort) return [];
    const direction = sql.raw(dir === "desc" ? "desc" : "asc");
    const exprs = field.builtIn ? field.builtIn.sort! : [customSort(table.custom, field)];
    return exprs.map((e) => sql`${e} ${direction} nulls last`);
  });
  return { where, orderBy: orderBy.length ? [...orderBy, ...TIEBREAK[entity]] : undefined };
}

const list = (value: Filter["value"]) => value as string[];
const range = (value: Filter["value"]) => value as [unknown, unknown];
const warsawDay = (e: SQL | unknown) => sql`(${e} at time zone 'UTC' at time zone 'Europe/Warsaw')::date`;
const TEXTISH: Partial<Record<string, true>> = { text: true, url: true, email: true, phone: true };

/** Comparisons shared by numbers and dates: `left` against bound values made by `bind`. */
function compare(op: Filter["op"], value: Filter["value"], left: SQL, bind: (v: unknown) => SQL) {
  switch (op) {
    case "eq":
    case "on":
      return sql`${left} = ${bind(value)}`;
    case "gte":
      return sql`${left} >= ${bind(value)}`;
    case "lte":
      return sql`${left} <= ${bind(value)}`;
    case "before":
      return sql`${left} < ${bind(value)}`;
    case "after":
      return sql`${left} > ${bind(value)}`;
    case "between": {
      const [a, b] = range(value);
      return sql`${left} between ${bind(a)} and ${bind(b)}`;
    }
  }
  return undefined;
}

function textFilter(expr: SQL, op: Filter["op"], value: Filter["value"]) {
  if (op === "contains") return sql`${expr} ilike ${escapeLike(String(value))}`;
  if (op === "not_contains") return sql`coalesce(${expr}, '') not ilike ${escapeLike(String(value))}`;
  if (op === "eq") return sql`lower(${expr}) = lower(${String(value)})`;
  return undefined;
}

function builtInFilter(field: Field, { op, value }: Filter, ctx: Context): SQL | undefined {
  const b = field.builtIn!;
  const expr = sql`${b.expr}`;
  if (op === "empty" || op === "not_empty") {
    const empty = TEXTISH[field.type] ? sql`(${expr} is null or ${expr} = '')` : sql`${expr} is null`;
    return op === "empty" ? empty : sql`not ${empty}`;
  }
  if (TEXTISH[field.type]) return textFilter(expr, op, value);
  if (field.type === "number") return compare(op, value, expr, (v) => sql`${v}::numeric`);
  if (field.type === "money") {
    const money = value as MoneyValue;
    return and(sql`${b.currency} = ${money.currency}`, compare(op, money.minor as Filter["value"], expr, (v) => sql`${v}::numeric`));
  }
  if (field.type === "date") return compare(op, value, expr, (v) => sql`${resolveDay(String(v), ctx.today)}::date`);
  if (field.type === "timestamp") return compare(op, value, warsawDay(expr), (v) => sql`${resolveDay(String(v), ctx.today)}::date`);
  // Choices: ref, member, enum. `me` is the viewer (a shared "My deals" works for everyone).
  const values = list(value).map((v) => (field.type === "member" && v === "me" ? ctx.userId : v));
  const match = b.match ? b.match(values) : inArray(expr, values);
  if (op === "any_of") return match;
  if (op === "none_of") return b.match ? not(match!) : or(sql`${expr} is null`, not(match!));
  return undefined;
}

function customFilter(custom: SQL | unknown, field: Field, { op, value }: Filter, ctx: Context): SQL | undefined {
  const id = field.key.slice(3);
  const json = sql`(${custom} -> ${id}::text)`;
  const text = sql`(${custom} ->> ${id}::text)`;
  // Containment (`@>`) so a jsonb_path_ops index can serve it later (research).
  const holds = (v: unknown) => sql`${custom} @> ${JSON.stringify({ [id]: v })}::jsonb`;
  // 007 never stores null or "": an empty value is an absent key.
  if (op === "empty") return sql`not (${custom} ? ${id}::text)`;
  if (op === "not_empty") return sql`(${custom} ? ${id}::text)`;
  if (op === "checked") return holds(true);
  if (op === "not_checked") return not(holds(true));
  // Numbers compare as jsonb (numeric order; no cast can fail on a stored value).
  const number = (v: unknown) => sql`to_jsonb(${v}::numeric)`;
  switch (field.type) {
    case "text":
    case "url":
    case "email":
    case "phone":
      return textFilter(text, op, value);
    case "number":
      return and(sql`jsonb_typeof(${json}) = 'number'`, compare(op, value, json, number));
    case "money": {
      const money = value as MoneyValue;
      const minor = sql`(${json} -> 'minor')`;
      return and(sql`${json} ->> 'currency' = ${money.currency}`, compare(op, money.minor as Filter["value"], minor, number));
    }
    case "date":
      // ISO strings, compared byte-wise whatever the database collation.
      return compare(op, value, sql`(${text} collate "C")`, (v) => sql`(${resolveDay(String(v), ctx.today)}::text collate "C")`);
    case "select": {
      const any = or(...list(value).map((v) => holds(v)));
      return op === "none_of" ? not(any!) : any;
    }
    case "multi_select": {
      if (op === "all_of") return holds(list(value));
      const any = or(...list(value).map((v) => holds([v])));
      return op === "none_of" ? not(any!) : any;
    }
  }
  return undefined;
}

function customSort(custom: SQL | unknown, field: Field): SQL {
  const id = field.key.slice(3);
  const json = sql`(${custom} -> ${id}::text)`;
  const text = sql`(${custom} ->> ${id}::text)`;
  if (field.type === "money") return sql`(${json} -> 'minor')`;
  if (field.type === "number" || field.type === "checkbox") return json;
  if (field.type === "date") return sql`${text} collate "C"`;
  // By the options' order; an option id that is no longer listed sorts with the empty ones.
  if (field.type === "select") return sql`array_position(array[${sql.join([sql`''`, ...field.options!.map((o) => sql`${o.id}`)], sql`, `)}]::text[], ${text})`;
  return sql`lower(${text})`;
}
