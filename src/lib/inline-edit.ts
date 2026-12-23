import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { company, deal, person, task, voiceChange } from "@/db/schema";
import { companyInput, dealInput, personInput, taskInput } from "@/lib/crm-input";
import type { CustomType } from "@/lib/crm-constants";
import { activeFields, checkCustom, type CustomField, saveCustomField } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { updateCompany } from "@/lib/companies";
import { updateDeal } from "@/lib/deals";
import { changedFields, currentValues } from "@/lib/extraction/context";
import { updatePerson } from "@/lib/people";
import { lockStage } from "@/lib/pipelines";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { updateTask } from "@/lib/tasks";
import type { Tx } from "@/lib/team";

/**
 * 016: inline editing of one field unit. `UNITS` is the only path from a field name to columns (SR-002): `keys` are the
 * Edit form keys a request carries (exactly), `columns` the stored columns compared and written to history.
 */
export const INLINE_TYPES = ["person", "company", "deal", "task"] as const;
export type InlineType = (typeof INLINE_TYPES)[number];
export type EditorKind = "text" | "multiline" | "email" | "phone" | "url" | "number" | "date" | "due" | "money" | "select" | "multi" | "checkbox" | "member" | "record";
export type Unit = { keys: string[]; columns: string[]; kind: EditorKind; when?: "lost"; customField?: CustomField };

const unit = (keys: string[], kind: EditorKind, columns = keys, extra: Partial<Unit> = {}): Unit => ({ keys, columns, kind, ...extra });
export const UNITS: Record<InlineType, Record<string, Unit>> = {
  person: {
    name: unit(["firstName", "lastName"], "text"),
    email: unit(["email"], "email"),
    phone: unit(["phone"], "phone"),
    title: unit(["title"], "text"),
    companyId: unit(["companyId"], "record"),
  },
  company: {
    name: unit(["name"], "text"),
    website: unit(["website"], "url"),
    phone: unit(["phone"], "phone"),
    city: unit(["city"], "text"),
    description: unit(["description"], "multiline"),
  },
  deal: {
    title: unit(["title"], "text"),
    amount: unit(["amount", "currency"], "money", ["amountMinor", "currency"]),
    ownerId: unit(["ownerId"], "member"),
    companyId: unit(["companyId"], "record"),
    personId: unit(["personId"], "record"),
    expectedClose: unit(["expectedClose"], "date"),
    lostReason: unit(["lostReason"], "multiline", ["lostReason"], { when: "lost" }),
  },
  task: {
    title: unit(["title"], "text"),
    due: unit(["dueDate", "dueTime"], "due"),
    assigneeId: unit(["assigneeId"], "member"),
    record: unit(["personId", "companyId", "dealId"], "record"),
  },
};
/** List columns (`ViewTable` keys) whose unit has another name. */
const COLUMN_UNITS: Partial<Record<InlineType, Record<string, string>>> = { task: { dueDate: "due" } };
/** The name column stays a link to the record in lists (FR-002). */
const FIRST: Record<InlineType, string> = { person: "name", company: "name", deal: "title", task: "title" };

const CUSTOM_KINDS: Record<CustomType, EditorKind> = { text: "text", url: "url", email: "email", phone: "phone", number: "number", money: "money", date: "date", select: "select", multi_select: "multi", checkbox: "checkbox" };

/** The unit of `field`, from the catalog or an active custom field of the same record type; null: not editable. */
export function unitFor(type: InlineType, field: string, fields: CustomField[]): Unit | null {
  if (field.startsWith("cf:")) {
    const f = fields.find((c) => `cf:${c.id}` === field && c.entity === type && !c.archivedAt);
    if (!f) return null;
    return { keys: f.type === "money" ? [field, `${field}:currency`] : [field], columns: [field], kind: CUSTOM_KINDS[f.type], customField: f };
  }
  return Object.hasOwn(UNITS[type], field) ? UNITS[type][field] : null;
}

/** The unit name behind a list column, null for the name column and every column that is not inline-editable. */
export function unitForColumn(type: InlineType, column: string, fields: CustomField[]): string | null {
  const name = COLUMN_UNITS[type]?.[column] ?? column;
  if (name === FIRST[type]) return null;
  return unitFor(type, name, fields) ? name : null;
}

export const MAX_VALUE = 8_000;
const values = z.record(z.string().max(80), z.string().max(MAX_VALUE)).refine((v) => Object.keys(v).length <= 4);
const fieldInput = z.strictObject({ type: z.enum(INLINE_TYPES), id: z.uuid(), field: z.string().max(64), loaded: values, value: values });
export type FieldInput = z.output<typeof fieldInput>;

/** SR-003: a string over the cap is `too_long`; anything else malformed names no record (`not_found`). */
export function parseFieldInput(input: unknown): { ok: true; data: FieldInput } | { ok: false; error: "too_long" | "not_found" } {
  const parsed = fieldInput.safeParse(input);
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, error: parsed.error.issues.some((i) => i.code === "too_big" && (i.path[0] === "loaded" || i.path[0] === "value")) ? "too_long" : "not_found" };
}

const sameKeys = (v: Record<string, string>, keys: string[]) => Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const pick = (form: Record<string, string>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, form[k] ?? ""]));
const stored = (raw: Record<string, unknown>, column: string) => {
  const value = column.startsWith("cf:") ? (raw.custom as Record<string, unknown>)[column.slice(3)] : raw[column];
  // Times are compared and recorded as HH:MM, as the form shows them.
  return column === "dueTime" && typeof value === "string" ? value.slice(0, 5) : (value ?? null);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type SaveError = { ok: false; error: string; key?: string; existing?: { id: string; name: string } };
export type Stale = { ok: false; error: "stale"; current: { values: Record<string, string>; raw: Record<string, unknown>; columns: string[] } };
type Done = { ok: true; values: Record<string, string>; before: Record<string, string>; changeIds: string[] };

class Moved extends Error {}
/** Undo found its history rows gone after writing: the transaction rolls back. */
class Undone extends Error {}
const SCHEMAS = { person: personInput, company: companyInput, deal: dealInput, task: taskInput };

/**
 * Lock, compare, parse, write (plan "Flow → Save", step 3), in the caller's transaction. `history`: add the
 * `voice_change` rows (Undo writes none). `last`: a deal whose stage moved meanwhile is `stale` instead of a rerun.
 */
async function apply(tx: Tx, memberId: string, type: InlineType, id: string, u: Unit, loaded: Record<string, string>, value: Record<string, string>, history: boolean, last: boolean): Promise<Done | Stale | SaveError> {
  let current;
  let stageKind: string | undefined;
  if (type === "deal") {
    // The stage before the deal row, as updateDeal and a stage deletion take them (SE-4).
    const [row] = await tx.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id));
    if (!row) return { ok: false, error: "not_found" };
    stageKind = (await lockStage(tx, row.stageId))?.kind;
    current = await currentValues(tx, type, id, true);
    if (current && current.raw.stageId !== row.stageId) {
      if (!last) throw new Moved();
      return { ok: false, error: "stale", current: { values: pick(current.form, u.keys), raw: current.raw, columns: u.columns } };
    }
  } else current = await currentValues(tx, type, id, true);
  if (!current) return { ok: false, error: "not_found" };
  if (u.when === "lost" && stageKind !== "lost") return { ok: false, error: "not_editable" };

  const { raw, form } = current;
  let next: Record<string, unknown>;
  let parsedData: unknown;
  if (u.customField) {
    const checked = checkCustom([u.customField], value, raw.custom as Record<string, unknown>);
    if (!checked.ok) {
      const [key, error] = Object.entries(checked.errors)[0];
      return { ok: false, error, key };
    }
    next = { [u.columns[0]]: checked.values[u.customField.id] ?? null };
  } else {
    const merged: Record<string, string> = { ...form };
    for (const k of u.keys) merged[k] = value[k];
    // Registry facts are written only by the NIP lookup (SR-004, AC-13).
    if (type === "company") delete merged.nip;
    const parsed = SCHEMAS[type].safeParse(merged);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const key = String(issue.path[0]);
      return u.keys.includes(key) ? { ok: false, error: issue.message, key } : { ok: false, error: "record_invalid" };
    }
    parsedData = parsed.data;
    const out = parsed.data as Record<string, unknown>;
    next = Object.fromEntries(u.columns.map((c) => [c, c === "amountMinor" ? out.amount : c === "dueTime" && typeof out[c] === "string" ? out[c].slice(0, 5) : (out[c] ?? null)]));
  }

  // FR-013: the same value is success without a write; otherwise the loaded value must still be stored. Undo
  // (`history` false) always needs the saved value still stored: a later change back to the old value is not its own.
  const moved = u.keys.some((k) => loaded[k] !== (form[k] ?? ""));
  const stale: Stale = { ok: false, error: "stale", current: { values: pick(form, u.keys), raw, columns: u.columns } };
  if (!history && moved) return stale;
  if (u.columns.every((c) => same(next[c], stored(raw, c)))) return { ok: true, values: pick(form, u.keys), before: pick(form, u.keys), changeIds: [] };
  if (moved) return stale;

  if (u.customField) {
    // Archived since the unit was looked up: refused like any archived field.
    if (!(await saveCustomField(tx, type, id, u.customField.id, next[u.columns[0]]))) return { ok: false, error: "not_editable" };
  }
  else if (type === "person") {
    const result = await updatePerson(id, parsedData as z.output<typeof personInput>, tx);
    if (!result.ok) return result.error === "email_taken" ? { ok: false, error: result.error, key: "email", existing: { id: result.personId, name: result.name } } : { ok: false, error: result.error, key: u.keys[0] };
  } else if (type === "company") {
    if (!(await updateCompany(id, parsedData as z.output<typeof companyInput>, tx))) return { ok: false, error: "not_found" };
  } else if (type === "deal") {
    const result = await updateDeal(id, memberId, parsedData as z.output<typeof dealInput>, String(raw.stageId), tx);
    if (!result.ok) return result.error === "changed" || result.error === "stage_missing" ? { ok: false, error: "stale", current: { values: pick(form, u.keys), raw, columns: u.columns } } : { ok: false, error: result.error, key: u.keys[0] };
  } else {
    const result = await updateTask(id, parsedData as z.output<typeof taskInput>, undefined, tx);
    if (!result.ok) return { ok: false, error: result.error, key: u.keys[0] };
  }

  const after = (await currentValues(tx, type, id))!;
  let changeIds: string[] = [];
  const rows = u.columns.filter((c) => !same(stored(raw, c), stored(after.raw, c)));
  if (history && rows.length) {
    const inserted = await tx
      .insert(voiceChange)
      .values(rows.map((c) => ({ recordType: type, recordId: id, field: c, before: stored(raw, c), after: stored(after.raw, c), actorId: memberId, source: "inline" as const })))
      .returning({ id: voiceChange.id });
    changeIds = inserted.map((r) => r.id);
  }
  return { ok: true, values: pick(after.form, u.keys), before: pick(form, u.keys), changeIds };
}

/** 018: gives a person or deal without a company this one, in the caller's transaction. */
export const setCompany = (tx: Tx, memberId: string, type: "person" | "deal", id: string, companyId: string) => apply(tx, memberId, type, id, UNITS[type].companyId, { companyId: "" }, { companyId }, true, true);

/** One transaction; a deal whose stage moved between the unlocked read and the lock runs once more (SE-4). */
async function once<T>(work: (tx: Tx, last: boolean) => Promise<T>): Promise<T> {
  try {
    return await db.transaction((tx) => work(tx, false));
  } catch (error) {
    if (!(error instanceof Moved)) throw error;
    return db.transaction((tx) => work(tx, true));
  }
}

const TABLES = { person, company, deal, task };
/** A moved stage has its own history (`deal_stage_change`). */
const MOVES = new Set(["pipelineId", "stageId", "closedAt"]);

/**
 * Saves an Edit form of record `id` through `write`: refused when the record changed since the form was loaded
 * (`version`, its `updated_at`), so nobody's newer value is put back, and with the same history as an inline save.
 * `stageId`: the stage a deal's form asks for, locked before the deal like everywhere else.
 */
export function saveForm<T extends { ok: boolean }>(memberId: string, type: InlineType, id: string, version: unknown, write: (tx: Tx) => Promise<T>, stageId?: string): Promise<T | { ok: false; error: "record_newer" | "not_found" }> {
  return db.transaction(async (tx) => {
    if (stageId) await lockStage(tx, stageId);
    const before = await currentValues(tx, type, id, true);
    if (!before) return { ok: false, error: "not_found" } as const;
    const [{ at }] = await tx.select({ at: TABLES[type].updatedAt }).from(TABLES[type]).where(eq(TABLES[type].id, id));
    if (at.toISOString() !== version) return { ok: false, error: "record_newer" } as const;
    const result = await write(tx);
    if (!result.ok) return result;
    const after = (await currentValues(tx, type, id))!;
    const fields = changedFields(before.raw, after.raw).map((c) => c.field).filter((f) => !MOVES.has(f));
    const rows = fields.map((field) => ({ recordType: type, recordId: id, field, before: stored(before.raw, field), after: stored(after.raw, field), actorId: memberId, source: "inline" as const }));
    if (rows.length) await tx.insert(voiceChange).values(rows);
    return result;
  });
}

const UNDO_AAD = "inline:undo";
/** The toast offers Undo 8 s; the server accepts it a little longer for a slow answer (FR-016). */
export const UNDO_MS = 15_000;
const undoToken = z.object({
  m: z.string(),
  t: z.enum(INLINE_TYPES),
  r: z.uuid(),
  u: z.string().max(64),
  b: z.record(z.string(), z.string()),
  a: z.record(z.string(), z.string()),
  c: z.array(z.uuid()).min(1).max(4),
  at: z.number(),
});

export type SaveFieldResult = { ok: true; values: Record<string, string>; undo: string | null } | Stale | SaveError;

/** Saves one field unit as `memberId` (plan "Flow → Save"); `undo` is a sealed single-use token, null for a no-op. */
export async function saveField(memberId: string, input: FieldInput, now = Date.now()): Promise<SaveFieldResult> {
  const u = unitFor(input.type, input.field, await activeFields(input.type));
  if (!u || !sameKeys(input.loaded, u.keys) || !sameKeys(input.value, u.keys)) return { ok: false, error: "not_editable" };
  // Copied key by key: nothing outside the unit rides along (SE-1).
  const result = await once((tx, last) => apply(tx, memberId, input.type, input.id, u, pick(input.loaded, u.keys), pick(input.value, u.keys), true, last));
  if (!result.ok) return result;
  const undo = result.changeIds.length ? encryptSecret(JSON.stringify({ m: memberId, t: input.type, r: input.id, u: input.field, b: result.before, a: result.values, c: result.changeIds, at: now }), UNDO_AAD) : null;
  return { ok: true, values: result.values, undo };
}

export type UndoFieldResult = { ok: true; values: Record<string, string> } | { ok: false; error: string };

/**
 * Puts the unit back as it was before the save, through the same validated write with the saved value as the loaded
 * one, and deletes that save's history rows (FR-016, SR-007). `memberId` is required: only its own saves (SE-6).
 */
export async function undoField(memberId: string, token: unknown, now = Date.now()): Promise<UndoFieldResult> {
  let undo: z.output<typeof undoToken>;
  try {
    undo = undoToken.parse(JSON.parse(decryptSecret(z.string().max(8_000).parse(token), UNDO_AAD)));
  } catch {
    return { ok: false, error: "invalid" };
  }
  if (undo.m !== memberId) return { ok: false, error: "invalid" };
  if (now < undo.at || now - undo.at > UNDO_MS) return { ok: false, error: "expired" };
  const u = unitFor(undo.t, undo.u, await activeFields(undo.t));
  if (!u) return { ok: false, error: "not_editable" };
  const ours = and(inArray(voiceChange.id, undo.c), eq(voiceChange.source, "inline"), eq(voiceChange.actorId, memberId), eq(voiceChange.recordId, undo.r));
  try {
    return await once(async (tx, last) => {
      // The record first, then its history rows: the order record deletes take them (no deadlock).
      const result = await apply(tx, memberId, undo.t, undo.r, u, pick(undo.a, u.keys), pick(undo.b, u.keys), false, last);
      if (!result.ok) return { ok: false, error: result.error === "stale" ? "changed" : result.error } as const;
      const deleted = await tx.delete(voiceChange).where(ours).returning({ id: voiceChange.id });
      // Already undone, or the rows went with a purge: single use, nothing written.
      if (deleted.length !== undo.c.length) throw new Undone();
      return { ok: true, values: result.values } as const;
    });
  } catch (error) {
    if (error instanceof Undone) return { ok: false, error: "changed" };
    throw error;
  }
}
