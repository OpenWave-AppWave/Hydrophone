import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { cache } from "react";
import { z } from "zod";
import { company, customField, deal, person, task, voiceChange, voiceProposal } from "@/db/schema";
import { CURRENCIES, CUSTOM_ENTITIES, CUSTOM_MAX, CUSTOM_TYPES, type CustomEntity, type CustomFieldDef, type CustomOption, MAX_AI_FIELDS, MAX_AI_OPTIONS, MAX_FIELDS, MAX_OPTIONS } from "@/lib/crm-constants";
import { email, MAX, optional, website } from "@/lib/crm-input";
import { db } from "@/lib/db";
import type { AiFields } from "@/lib/extraction/schema";
import { amountInput, parseAmount } from "@/lib/money";
import { type Conn, isUniqueViolation, type Tx } from "@/lib/team";

/**
 * 007: custom fields of people, companies, deals and tasks. Definitions live in `custom_field`; a record's values in its
 * `custom` column keyed by field id (select values by option id), so renames never rewrite data. Archiving keeps the
 * values; only `purgeField` / `purgeOption` remove them. Form keys are `cf:<field id>` (money adds `cf:<id>:currency`).
 */
export type CustomField = Pick<typeof customField.$inferSelect, "id" | "entity" | "label" | "type" | "options" | "position" | "aiFill" | "aiHint" | "archivedAt">;
export type CustomValues = Record<string, unknown>;
type FieldError =
  | "not_found"
  | "label_taken"
  | "too_many_fields"
  | "too_many_ai_fields"
  | "too_many_ai_options"
  | "option_label_taken"
  | "field_archived"
  | "field_changed"
  | "not_archived"
  | "purge_confirm_mismatch";
type FieldResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: FieldError };

const TABLES = { person, company, deal, task } as const;
const isSelect = (type: string) => type === "select" || type === "multi_select";
const columns = {
  id: customField.id,
  entity: customField.entity,
  label: customField.label,
  type: customField.type,
  options: customField.options,
  position: customField.position,
  aiFill: customField.aiFill,
  aiHint: customField.aiHint,
  archivedAt: customField.archivedAt,
};
const cfKey = (id: string) => `cf:${id}`;

/** How many records hold a value (any value, archived option ids included) of the outer `custom_field` row. */
const holding = (entity: CustomEntity) => sql<number>`(select count(*)::int from ${TABLES[entity]} r where r.custom ? "custom_field"."id"::text)`;

/** Archived fields, last archived first, with how many records hold a value. */
export function archivedFields(entity: CustomEntity) {
  return db
    .select({ ...columns, records: holding(entity) })
    .from(customField)
    .where(and(eq(customField.entity, entity), isNotNull(customField.archivedAt)))
    .orderBy(desc(customField.archivedAt), asc(customField.id));
}

/** How many records hold each archived option of the record type's active select fields, in one query. */
export async function archivedOptionRecords(entity: CustomEntity): Promise<Record<string, number>> {
  const { rows } = await db.execute<{ id: string; n: number }>(sql`
    select o->>'id' as id, count(r.id)::int as n
    from ${customField} f cross join lateral jsonb_array_elements(f.options) o
    left join ${TABLES[entity]} r on r.custom -> f.id::text @> to_jsonb(o->>'id')
    where f.entity = ${entity} and f.archived_at is null and (o->>'archived')::boolean
    group by 1`);
  return Object.fromEntries(rows.map((r) => [r.id, r.n]));
}

/**
 * The active fields of a record type, once per request (forms, pages, actions, extraction). `conn`: the transaction the
 * caller is in; without it each one would wait for a second connection, and a full pool of them waits forever.
 */
export const activeFields = cache(
  (entity: CustomEntity, conn: Conn = db): Promise<CustomField[]> =>
    conn
      .select(columns)
      .from(customField)
      .where(and(eq(customField.entity, entity), isNull(customField.archivedAt)))
      .orderBy(asc(customField.position), asc(customField.id)),
);

/** Every definition of a record type, archived ones too: timeline labels of past changes. */
export const allFields = cache((entity: CustomEntity): Promise<CustomField[]> => db.select(columns).from(customField).where(eq(customField.entity, entity)));

/** The active fields of every record type, for the proposals panel. */
export const activeFieldsByEntity = cache(async () => {
  const rows = await db.select(columns).from(customField).where(isNull(customField.archivedAt)).orderBy(asc(customField.position), asc(customField.id));
  return Object.fromEntries(CUSTOM_ENTITIES.map((e) => [e, rows.filter((r) => r.entity === e)])) as Record<CustomEntity, CustomField[]>;
});

/**
 * What extraction may fill (FR-012): active AI-fillable fields with their active options; a select without an active
 * option has nothing to offer and is left out.
 */
export async function aiFields(): Promise<AiFields> {
  const all = await activeFieldsByEntity();
  const pick = (fields: CustomField[]) =>
    fields
      .filter((f) => f.aiFill)
      .map((f) => ({ id: f.id, label: f.label, type: f.type, hint: f.aiHint, options: f.options.filter((o) => !o.archived) }))
      .filter((f) => !isSelect(f.type) || f.options.length);
  return Object.fromEntries(CUSTOM_ENTITIES.map((e) => [e, pick(all[e])])) as AiFields;
}

/** A record's stored values; {} when it is gone. */
export async function currentCustom(entity: CustomEntity, id: string, conn: Conn = db): Promise<CustomValues> {
  const table = TABLES[entity];
  const [row] = await conn.select({ custom: table.custom }).from(table).where(eq(table.id, id));
  return row?.custom ?? {};
}

// --- Values: form strings in, stored JSON out (SR-001, SR-003) ---

const blank = /[\s\u00a0\u202f]/g;
/** Any finite decimal up to 15 significant digits (exact in a double), negatives allowed, comma or point. */
const number = z.string().transform((value, ctx) => {
  const s = value.replace(blank, "").replace(",", ".");
  if (!s) return null;
  const digits = s.replace(/^-/, "").replace(".", "").replace(/^0+/, "");
  if (/^-?\d+(?:\.\d+)?$/.test(s) && digits.length <= 15) return Number(s);
  ctx.addIssue({ code: "custom", message: "invalid_number" });
  return z.NEVER;
});
const amount = z.string().transform((value, ctx) => {
  const minor = parseAmount(value);
  if (minor !== "invalid") return minor;
  ctx.addIssue({ code: "custom", message: "invalid_amount" });
  return z.NEVER;
});
const currency = z
  .string()
  .transform((s) => s || "PLN")
  .pipe(z.enum(CURRENCIES, "invalid_currency"));
const date = z.union([z.literal(""), z.iso.date("invalid_date")]).transform((s) => s || null);
const checkbox = z.string().transform((s) => (s === "on" || s === "true" ? true : null));
// Option ids of the field: its active options, plus the record's current ones even when archived (US2-4).
const choices = (allowed: Set<string>, multi: boolean) =>
  z.string().transform((value, ctx) => {
    const ids = [...new Set(value.split(",").map((s) => s.trim()).filter(Boolean))];
    if (!ids.length) return null;
    if ((multi || ids.length === 1) && ids.length <= MAX_OPTIONS && ids.every((id) => allowed.has(id))) return multi ? ids : ids[0];
    ctx.addIssue({ code: "custom", message: "invalid_option" });
    return z.NEVER;
  });

/**
 * The runtime schema of the given (active) fields: one key per field, `cf:<id>`, plus `cf:<id>:currency` for money;
 * empty input becomes null (the key is removed). Unknown keys are stripped. `current`: the record's stored values.
 */
export function customSchema(fields: CustomFieldDef[], current: CustomValues = {}) {
  const shape: Record<string, z.ZodType> = {};
  for (const f of fields) {
    const key = cfKey(f.id);
    const held = new Set([current[f.id]].flat().filter((v): v is string => typeof v === "string"));
    const allowed = new Set(f.options.filter((o) => !o.archived || held.has(o.id)).map((o) => o.id));
    shape[key] = {
      text: optional(CUSTOM_MAX.text),
      url: website,
      email,
      phone: optional(MAX.phone),
      number,
      money: amount,
      date,
      select: choices(allowed, false),
      multi_select: choices(allowed, true),
      checkbox,
    }[f.type];
    if (f.type === "money") shape[`${key}:currency`] = currency;
  }
  return z.object(shape);
}

// Under the 64 KiB check on `custom`, with room for the spaces Postgres adds when it prints jsonb as text.
const MAX_CUSTOM_BYTES = 60_000;

/**
 * Validates form strings; `values` holds only the filled fields, keyed by field id, as stored. The whole document as it
 * would be saved (archived values included) must fit the database check: otherwise the largest value is `too_long`.
 */
export function checkCustom(fields: CustomFieldDef[], raw: Record<string, string>, current: CustomValues = {}) {
  const schema = customSchema(fields, current);
  const parsed = schema.safeParse(Object.fromEntries(Object.keys(schema.shape).map((key) => [key, raw[key] ?? ""])));
  if (!parsed.success) {
    const errors: Record<string, string> = {};
    for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
    return { ok: false, errors } as const;
  }
  const out = parsed.data as Record<string, unknown>;
  const values: CustomValues = {};
  for (const f of fields) {
    const value = out[cfKey(f.id)];
    if (value === null || value === undefined) continue;
    values[f.id] = f.type === "money" ? { minor: value, currency: out[`${cfKey(f.id)}:currency`] } : value;
  }
  const kept = Object.fromEntries(Object.entries(current).filter(([id]) => !fields.some((f) => f.id === id)));
  const ids = Object.keys(values);
  if (ids.length && Buffer.byteLength(JSON.stringify({ ...kept, ...values })) > MAX_CUSTOM_BYTES) {
    const largest = ids.reduce((a, b) => (JSON.stringify(values[b]).length > JSON.stringify(values[a]).length ? b : a));
    return { ok: false, errors: { [cfKey(largest)]: "too_long" } } as const;
  }
  return { ok: true, values } as const;
}

/** The custom part of a record form (multi select checkboxes arrive as repeated keys). */
export function parseCustom(fields: CustomFieldDef[], form: FormData, current: CustomValues = {}) {
  const raw: Record<string, string> = {};
  for (const f of fields) {
    const key = cfKey(f.id);
    raw[key] = form.getAll(key).map(String).join(",");
    if (f.type === "money") raw[`${key}:currency`] = String(form.get(`${key}:currency`) ?? "");
  }
  return checkCustom(fields, raw, current);
}

/** Stored values as form strings (the inverse of `checkCustom`), `decimal` as the locale writes it. */
export function customFormValues(fields: CustomFieldDef[], custom: CustomValues, decimal = ".") {
  const out: Record<string, string> = {};
  for (const f of fields) {
    const key = cfKey(f.id);
    const value = custom[f.id];
    if (f.type === "money") {
      const money = value as { minor?: number; currency?: string } | undefined;
      out[key] = typeof money?.minor === "number" ? amountInput(money.minor, decimal) : "";
      out[`${key}:currency`] = money?.currency ?? "PLN";
    } else if (value === undefined || value === null) out[key] = "";
    // Never exponent notation (1e-7), which the number rule refuses.
    else if (f.type === "number") out[key] = Number(value).toLocaleString("en-US", { useGrouping: false, maximumSignificantDigits: 15 }).replace(".", decimal);
    else if (f.type === "multi_select") out[key] = Array.isArray(value) ? value.join(",") : "";
    else if (f.type === "checkbox") out[key] = value === true ? "true" : "";
    else out[key] = String(value);
  }
  return out;
}

/**
 * Writes a record's custom values inside the caller's transaction (FR-007): the keys of the record type's active
 * fields are replaced by `values`; values of archived fields stay; keys of fields archived meanwhile are not written.
 */
export async function saveCustom(conn: Conn, entity: CustomEntity, id: string, values: CustomValues) {
  const active = sql`(select id::text from ${customField} where entity = ${entity} and archived_at is null)`;
  await conn.execute(
    sql`update ${TABLES[entity]} set custom = (custom - array${active}) || coalesce((select jsonb_object_agg(key, value) from jsonb_each(${JSON.stringify(values)}::jsonb) where key in ${active}), '{}'::jsonb) where id = ${id}`,
  );
}

/**
 * 016: writes one field's value (null removes the key) inside the caller's transaction; other values stay. False when
 * the field is no longer active for this record type (archived meanwhile) or the record is gone: nothing is written.
 */
export async function saveCustomField(conn: Conn, entity: CustomEntity, id: string, fieldId: string, value: unknown) {
  const table = TABLES[entity];
  const custom = value === null ? sql`${table.custom} - ${fieldId}::text` : sql`${table.custom} || jsonb_build_object(${fieldId}::text, ${JSON.stringify(value)}::jsonb)`;
  const active = sql`exists (select 1 from ${customField} where ${customField.id} = ${fieldId} and ${customField.entity} = ${entity} and ${customField.archivedAt} is null)`;
  const rows = await conn.update(table).set({ custom, updatedAt: new Date() }).where(and(eq(table.id, id), active)).returning({ id: table.id });
  return rows.length > 0;
}

// --- Definitions (US1, US3) ---

const label = z.string().trim().min(1, "required").max(CUSTOM_MAX.label, "too_long");
/** Edits: no `type` and no `entity`, so neither can change (FR-002, A4). Options without an id are new. */
export const fieldUpdate = z.object({
  label,
  options: z.array(z.object({ id: z.uuid("not_found").optional(), label })).max(MAX_OPTIONS, "too_many_options"),
  aiFill: z.boolean(),
  aiHint: z
    .string()
    .trim()
    .max(CUSTOM_MAX.hint, "too_long")
    .transform((s) => s || null),
});
export const fieldInput = fieldUpdate.extend({ entity: z.enum(CUSTOM_ENTITIES), type: z.enum(CUSTOM_TYPES) });
export type FieldInput = z.output<typeof fieldInput>;
export type FieldUpdate = z.output<typeof fieldUpdate>;

const fail = (error: FieldError) => ({ ok: false, error }) as const;
// Active option labels repeat neither within a field, case-insensitively.
const clash = (options: CustomOption[]) => {
  const labels = options.filter((o) => !o.archived).map((o) => o.label.toLowerCase());
  return new Set(labels).size !== labels.length;
};

// Creates, restores and edits of one record type run one at a time, so the caps hold under concurrent requests.
const lockEntity = (tx: Tx, entity: CustomEntity) => tx.execute(sql`select pg_advisory_xact_lock(hashtext('custom_field'), hashtext(${entity}))`);

async function lockedField(tx: Tx, id: string) {
  const [found] = await tx.select({ entity: customField.entity }).from(customField).where(eq(customField.id, id));
  if (!found) return null;
  await lockEntity(tx, found.entity);
  const [field] = await tx.select(columns).from(customField).where(eq(customField.id, id));
  return field ?? null;
}

// Active option labels of the record type's AI-fillable selects, but for the field `except` (MAX_AI_OPTIONS).
async function aiOptions(tx: Tx, entity: CustomEntity, except?: string) {
  const rows = await tx
    .select({ id: customField.id, type: customField.type, options: customField.options })
    .from(customField)
    .where(and(eq(customField.entity, entity), isNull(customField.archivedAt), eq(customField.aiFill, true)));
  return rows.filter((r) => r.id !== except && isSelect(r.type)).reduce((n, r) => n + r.options.filter((o) => !o.archived).length, 0);
}
const activeOptions = (options: { archived: boolean }[]) => options.filter((o) => !o.archived).length;

async function stats(tx: Tx, entity: CustomEntity) {
  const [row] = await tx
    .select({
      active: sql<number>`count(*) filter (where archived_at is null)`.mapWith(Number),
      ai: sql<number>`count(*) filter (where archived_at is null and ai_fill)`.mapWith(Number),
      next: sql<number>`coalesce(max(position) + 1, 0)`.mapWith(Number),
    })
    .from(customField)
    .where(eq(customField.entity, entity));
  return row;
}

// The partial unique index on (entity, lower(label)) decides, so two saves at once cannot both take a label.
async function saving<R>(work: Promise<R>): Promise<R | { readonly ok: false; readonly error: "label_taken" }> {
  try {
    return await work;
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "label_taken" } as const;
    throw error;
  }
}

export function createField(actorId: string, input: FieldInput): Promise<FieldResult<{ id: string }>> {
  const options = isSelect(input.type) ? input.options.map((o) => ({ id: randomUUID(), label: o.label, archived: false })) : [];
  if (clash(options)) return Promise.resolve(fail("option_label_taken"));
  return saving(
    db.transaction(async (tx) => {
      await lockEntity(tx, input.entity);
      const s = await stats(tx, input.entity);
      if (s.active >= MAX_FIELDS) return fail("too_many_fields");
      if (input.aiFill && s.ai >= MAX_AI_FIELDS) return fail("too_many_ai_fields");
      if (input.aiFill && options.length && (await aiOptions(tx, input.entity)) + options.length > MAX_AI_OPTIONS) return fail("too_many_ai_options");
      const [row] = await tx
        .insert(customField)
        .values({ entity: input.entity, label: input.label, type: input.type, options, position: s.next, aiFill: input.aiFill, aiHint: input.aiHint, createdById: actorId, updatedById: actorId })
        .returning({ id: customField.id });
      return { ok: true, id: row.id } as const;
    }),
  );
}

/** Label, options (renamed, added, reordered; never dropped: archive instead), AI-fill and hint. */
export function updateField(id: string, actorId: string, input: FieldUpdate): Promise<FieldResult> {
  return saving(
    db.transaction(async (tx) => {
      const field = await lockedField(tx, id);
      if (!field) return fail("not_found");
      if (field.archivedAt) return fail("field_archived");
      let options: CustomOption[] = [];
      if (isSelect(field.type)) {
        const byId = new Map(field.options.map((o) => [o.id, o]));
        const sent = new Set(input.options.map((o) => o.id));
        // Someone else added, archived or purged an option meanwhile.
        if (input.options.some((o) => o.id && !byId.has(o.id)) || field.options.some((o) => !sent.has(o.id))) return fail("field_changed");
        options = input.options.map((o) => (o.id ? { ...byId.get(o.id)!, label: o.label } : { id: randomUUID(), label: o.label, archived: false }));
        if (clash(options)) return fail("option_label_taken");
      }
      if (input.aiFill && !field.aiFill && (await stats(tx, field.entity)).ai >= MAX_AI_FIELDS) return fail("too_many_ai_fields");
      if (input.aiFill && options.length && (await aiOptions(tx, field.entity, id)) + activeOptions(options) > MAX_AI_OPTIONS) return fail("too_many_ai_options");
      await tx
        .update(customField)
        .set({ label: input.label, options, aiFill: input.aiFill, aiHint: input.aiHint, updatedById: actorId, updatedAt: new Date() })
        .where(eq(customField.id, id));
      return { ok: true } as const;
    }),
  );
}

/** Swaps the field with its active neighbour above or below; at either end nothing changes. */
export function moveField(id: string, direction: "up" | "down", actorId: string): Promise<FieldResult> {
  return db.transaction(async (tx) => {
    const field = await lockedField(tx, id);
    if (!field || field.archivedAt) return fail("not_found");
    const up = direction === "up";
    const [next] = await tx
      .select({ id: customField.id, position: customField.position })
      .from(customField)
      .where(and(eq(customField.entity, field.entity), isNull(customField.archivedAt), up ? lt(customField.position, field.position) : gt(customField.position, field.position)))
      .orderBy(up ? desc(customField.position) : asc(customField.position))
      .limit(1);
    if (!next) return { ok: true } as const;
    const now = new Date();
    await tx.update(customField).set({ position: next.position, updatedById: actorId, updatedAt: now }).where(eq(customField.id, field.id));
    await tx.update(customField).set({ position: field.position, updatedById: actorId, updatedAt: now }).where(eq(customField.id, next.id));
    return { ok: true } as const;
  });
}

/** Hides the field from forms, pages and extraction; values stay (FR-009). */
export async function archiveField(id: string, actorId: string): Promise<FieldResult> {
  const [row] = await db
    .update(customField)
    .set({ archivedAt: new Date(), updatedById: actorId, updatedAt: new Date() })
    .where(and(eq(customField.id, id), isNull(customField.archivedAt)))
    .returning({ id: customField.id });
  return row ? { ok: true } : fail("not_found");
}

/**
 * Back at the end of the active list with its values; refused when its label is taken meanwhile or 50 fields are
 * active. With 15 AI-fillable fields (or their option budget) taken already, it comes back with AI-fill off (`aiOff`).
 */
export function restoreField(id: string, actorId: string): Promise<FieldResult<{ aiOff: boolean }>> {
  return saving(
    db.transaction(async (tx) => {
      const field = await lockedField(tx, id);
      if (!field) return fail("not_found");
      if (!field.archivedAt) return { ok: true, aiOff: false } as const;
      const s = await stats(tx, field.entity);
      if (s.active >= MAX_FIELDS) return fail("too_many_fields");
      const aiOff = field.aiFill && (s.ai >= MAX_AI_FIELDS || (await aiOptions(tx, field.entity)) + activeOptions(field.options) > MAX_AI_OPTIONS);
      await tx
        .update(customField)
        .set({ archivedAt: null, position: s.next, aiFill: field.aiFill && !aiOff, updatedById: actorId, updatedAt: new Date() })
        .where(eq(customField.id, id));
      return { ok: true, aiOff } as const;
    }),
  );
}

/** Archives or restores one option of a select field; a restored label must not repeat an active one. */
export function setOptionArchived(fieldId: string, optionId: string, archived: boolean, actorId: string): Promise<FieldResult> {
  return db.transaction(async (tx) => {
    const field = await lockedField(tx, fieldId);
    if (!field || !field.options.some((o) => o.id === optionId)) return fail("not_found");
    const options = field.options.map((o) => (o.id === optionId ? { ...o, archived } : o));
    if (clash(options)) return fail("option_label_taken");
    if (!archived && field.aiFill && isSelect(field.type) && (await aiOptions(tx, field.entity, fieldId)) + activeOptions(options) > MAX_AI_OPTIONS) return fail("too_many_ai_options");
    await tx.update(customField).set({ options, updatedById: actorId, updatedAt: new Date() }).where(eq(customField.id, fieldId));
    return { ok: true } as const;
  });
}

/**
 * Delete permanently (FR-010, SR-006): only an archived field, with its label typed (`typed`); in one transaction its
 * values leave every record, its voice history rows (spec OQ1) and the copies in waiting proposals go, and the
 * definition is deleted. One log line without values.
 */
export function purgeField(id: string, actorId: string, typed: string): Promise<FieldResult<{ records: number }>> {
  return db.transaction(async (tx) => {
    const field = await lockedField(tx, id);
    if (!field) return fail("not_found");
    if (!field.archivedAt) return fail("not_archived");
    if (typed.trim() !== field.label) return fail("purge_confirm_mismatch");
    const result = await tx.execute(sql`update ${TABLES[field.entity]} set custom = custom - ${id}::text where custom ? ${id}::text`);
    await tx.delete(voiceChange).where(eq(voiceChange.field, cfKey(id)));
    const keys = sql`${sql.param([cfKey(id), `${cfKey(id)}:currency`])}::text[]`;
    // Proposals store form values, values before and dropped names by `cf:<id>`.
    await tx.execute(sql`
      update ${voiceProposal} set payload = payload
        || jsonb_build_object('values', coalesce(payload -> 'values', '{}'::jsonb) - ${keys})
        || case when payload ? 'before' then jsonb_build_object('before', (payload -> 'before') - ${keys}) else '{}'::jsonb end
        || case when payload ? 'dropped' then jsonb_build_object('dropped', (payload -> 'dropped') - ${keys}) else '{}'::jsonb end
      where payload -> 'values' ?| ${keys} or payload -> 'before' ?| ${keys} or payload -> 'dropped' ?| ${keys}`);
    await tx.delete(customField).where(eq(customField.id, id));
    const records = result.rowCount ?? 0;
    console.info(`custom field purged: field ${id}, ${field.entity}, by ${actorId}, ${records} records`);
    return { ok: true, records } as const;
  });
}

/**
 * Delete permanently of an archived option, its label typed: a single select holding it is cleared, a multi select
 * loses it (US3-5).
 */
export function purgeOption(fieldId: string, optionId: string, actorId: string, typed: string): Promise<FieldResult<{ records: number }>> {
  return db.transaction(async (tx) => {
    const field = await lockedField(tx, fieldId);
    const option = field?.options.find((o) => o.id === optionId);
    if (!field || !option) return fail("not_found");
    if (!option.archived) return fail("not_archived");
    if (typed.trim() !== option.label) return fail("purge_confirm_mismatch");
    const table = TABLES[field.entity];
    const holds = sql`custom -> ${fieldId}::text @> to_jsonb(${optionId}::text)`;
    const result =
      field.type === "select"
        ? await tx.execute(sql`update ${table} set custom = custom - ${fieldId}::text where ${holds}`)
        : await tx.execute(
            sql`update ${table} set custom = case when jsonb_array_length((custom -> ${fieldId}::text) - ${optionId}::text) = 0 then custom - ${fieldId}::text
              else jsonb_set(custom, array[${fieldId}::text], (custom -> ${fieldId}::text) - ${optionId}::text) end where ${holds}`,
          );
    await tx
      .update(customField)
      .set({ options: field.options.filter((o) => o.id !== optionId), updatedById: actorId, updatedAt: new Date() })
      .where(eq(customField.id, fieldId));
    const records = result.rowCount ?? 0;
    console.info(`custom field option purged: field ${fieldId}, option ${optionId}, ${field.entity}, by ${actorId}, ${records} records`);
    return { ok: true, records } as const;
  });
}
