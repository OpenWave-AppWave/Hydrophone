import { eq } from "drizzle-orm";
import { z } from "zod";
import { company, deal, person, task, voiceChange } from "@/db/schema";
import { createCompany, nipTaken, updateCompany } from "@/lib/companies";
import { atomically, type Failure, once, type Outcome } from "@/lib/connect/inbox";
import { CURRENCIES, type CustomEntity, MAX_AMOUNT_MINOR, MAX_FIELDS } from "@/lib/crm-constants";
import { type CompanyInput, companyInput, type DealInput, dealInput, MAX, nip, noteInput, type PersonInput, personInput, type TaskInput, taskInput } from "@/lib/crm-input";
import { activeFields, checkCustom, type CustomField, type CustomValues } from "@/lib/custom-fields";
import { createDeal, updateDeal } from "@/lib/deals";
import { changedFields, currentValues } from "@/lib/extraction/context";
import { addNote, type NoteParent } from "@/lib/notes";
import { fromMinor } from "@/lib/ocean/contract";
import type { Principal } from "@/lib/ocean/rest";
import { type Actor, originOf } from "@/lib/origin";
import { createPerson, updatePerson } from "@/lib/people";
import { defaultStage, lockStage } from "@/lib/pipelines";
import { completeTask, createTask, updateTask } from "@/lib/tasks";
import type { Tx } from "@/lib/team";
import { stamp } from "./read";

/**
 * 017 (FR-028 to FR-030, FR-033): what `/api/v1` writes. Values go through the Edit forms' schemas and the functions the
 * app itself uses; the history names the key. Nothing here deletes, changes settings or starts paid work (SR-016).
 */

// Postgres stores neither NUL nor half a character, nor the year 0.
const line = (max: number) => z.string().max(max).refine((v) => !v.includes("\0") && v.isWellFormed());
const optional = (max: number) => line(max).nullable().optional();
const link = z.uuid().nullable().optional();
const member = optional(100);
const day = z.iso.date().refine((v) => v >= "1000").nullable().optional();
/** Active fields only (`/custom-fields`), as text: options by id with commas between, amounts as decimals; null empties one. */
const custom = z.array(z.strictObject({ fieldId: z.uuid(), value: line(8_000).nullable(), currency: z.enum(CURRENCIES).optional() })).max(MAX_FIELDS).optional();

const personFields = { firstName: line(MAX.name), lastName: optional(MAX.name), email: optional(MAX.email), phone: optional(MAX.phone), title: optional(MAX.title), companyId: link, custom };
const companyFields = { name: line(MAX.name), website: optional(MAX.website), phone: optional(MAX.phone), city: optional(MAX.city), nip: optional(MAX.nip), description: optional(MAX.description), custom };
const dealFields = {
  title: line(MAX.title), stageId: z.uuid().optional(), amountMinor: z.number().int().min(0).max(MAX_AMOUNT_MINOR).nullable().optional(), currency: z.enum(CURRENCIES).optional(),
  ownerId: member, companyId: link, personId: link, expectedClose: day, lostReason: optional(MAX.lostReason), custom,
};
const taskFields = { title: line(MAX.task), dueDate: day, dueTime: z.iso.time({ precision: -1 }).nullable().optional(), assigneeId: member, personId: link, companyId: link, dealId: link, custom };
type Given = { custom?: z.output<typeof custom>; [field: string]: unknown };
type Change = Given & { version: string; done?: true };
const bodies = { person: z.strictObject(personFields), company: z.strictObject(companyFields), deal: z.strictObject(dealFields), task: z.strictObject(taskFields) };
export const createBody: Record<CustomEntity, z.ZodType<Given>> = bodies;
const version = z.string().max(40);
export const updateBody: Record<CustomEntity, z.ZodType<Change>> = {
  person: bodies.person.partial().extend({ version }),
  company: bodies.company.partial().extend({ version }),
  deal: bodies.deal.partial().extend({ version }),
  // Reopening a task is left out: it can make an analysis run again, and that costs money (SR-016).
  task: bodies.task.partial().extend({ version, done: z.literal(true).optional() }),
};
export const noteBody = z.strictObject({ text: line(MAX.note), personId: z.uuid().optional(), companyId: z.uuid().optional(), dealId: z.uuid().optional() });
export const written = z.object({ id: z.string(), version: z.string() });

type Written = Outcome<z.output<typeof written>>;

const fail = (status: Failure["status"], code: string, message: string): Failure => ({ ok: false, status, code, message });
const NOT_FOUND = fail(404, "not_found", "No such record");
const CONFLICT = fail(409, "version_conflict", "The record changed meanwhile: read it again");
const MESSAGES: Record<string, string> = {
  company_missing: "No such company",
  person_missing: "No such person",
  person_not_in_company: "This person does not work at this company",
  owner_inactive: "The owner must be an active member",
  assignee_inactive: "The assignee must be an active member",
  stage_missing: "No such active stage",
  link_missing: "No such linked record",
  one_link_only: "Link a task to one record at most",
  time_without_date: "dueTime needs dueDate",
  lost_reason_only_when_lost: "lostReason needs a lost stage",
  pii_read_required: "Changing an email needs a key with pii:read",
  nip_locked: "The company already has a NIP: only a member can change it",
};
const refused = (code: string) => fail(422, code, MESSAGES[code] ?? "Refused");
const invalid = (code: string, field: string) => fail(422, /^[a-z_]+$/.test(code) ? code : "invalid", `Check: ${field}`);
const actorOf = (key: Principal) => ({ memberId: null, origin: { kind: "api_key", id: key.id, name: key.name } }) satisfies Actor;

/** The form strings of what was sent; fields left out stay out. Every currency of the app has 2 decimal places. */
function formOf(given: Given): Record<string, string> {
  const form: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    if (value === undefined || key === "custom" || key === "version" || key === "done") continue;
    if (key === "amountMinor") form.amount = value === null ? "" : fromMinor(value as number, "PLN")!;
    else form[key] = (value as string | null) ?? "";
  }
  return form;
}

/** Custom values to save, checked against the active fields; undefined when none were sent. */
async function customOf(tx: Tx, type: CustomEntity, given: Given, before?: { form: Record<string, string>; raw: Record<string, unknown> }): Promise<{ ok: true; values: CustomValues | undefined } | Failure> {
  if (!given.custom) return { ok: true, values: undefined };
  const fields: CustomField[] = await activeFields(type, tx);
  const edits: Record<string, string> = {};
  for (const { fieldId, value, currency } of given.custom) {
    if (!fields.some((f) => f.id === fieldId)) return fail(422, "custom_field_unknown", `No such active field: ${fieldId}`);
    edits[`cf:${fieldId}`] = value ?? "";
    if (currency) edits[`cf:${fieldId}:currency`] = currency;
  }
  const checked = checkCustom(fields, { ...before?.form, ...edits }, (before?.raw.custom ?? {}) as CustomValues);
  if (checked.ok) return checked;
  const [field, code] = Object.entries(checked.errors)[0];
  return invalid(code, `custom ${field.slice(3)}`);
}

const SCHEMAS = { person: personInput, company: companyInput, deal: dealInput, task: taskInput };
const TABLES = { person, company, deal, task };
type Saved = { ok: true; id: string } | { ok: false; error: string; personId?: string };
/** Which record holds a taken email or NIP: only for a key that may see them, or a guess would find its person. */
const taken = (key: Principal, code: string, message: string, id: string | undefined) => fail(409, code, key.scopes.includes("pii:read") ? `${message}: ${id}` : message);
/** The answer for a write the app's own functions refused. */
const answerOf = (key: Principal, result: Extract<Saved, { ok: false }>, type: CustomEntity) =>
  result.error === "email_taken" ? taken(key, "email_taken", "Another person has this email", result.personId) : result.error === "changed" ? CONFLICT : refused(result.error === "not_found" && type === "task" ? "link_missing" : result.error);

async function done(tx: Tx, type: CustomEntity, id: string, status: 200 | 201): Promise<Written> {
  const table = TABLES[type];
  const [row] = await tx.select({ version: stamp(table.updatedAt) }).from(table).where(eq(table.id, id));
  return { ok: true, status, value: { id, version: row.version } };
}

/** A NIP's unique violation aborts the transaction, so it is answered outside it. */
async function withNip(key: Principal, given: Given, work: Promise<Written>): Promise<Written> {
  try {
    return await work;
  } catch (error) {
    const found = await nipTaken(error, nip.safeParse(given.nip).data);
    return found.error === "nip_taken" ? taken(key, "nip_taken", "Another company has this NIP", found.owner.id) : CONFLICT;
  }
}

export function createRecord(type: CustomEntity, key: Principal, idempotencyKey: string, given: Given): Promise<Written> {
  const actor = actorOf(key);
  return withNip(
    key,
    given,
    once(key.id, idempotencyKey, `${type}.create`, given, async (tx) => {
      const form = formOf(given);
      if (type === "deal") {
        form.stageId ??= (await defaultStage(null, tx)).id;
        const stage = await lockStage(tx, form.stageId);
        if (!stage) return refused("stage_missing");
        if (given.lostReason && stage.kind !== "lost") return refused("lost_reason_only_when_lost");
        form.pipelineId = stage.pipelineId;
        form.currency ??= "PLN";
      }
      if (type === "task" && [form.personId, form.companyId, form.dealId].filter(Boolean).length > 1) return refused("one_link_only");
      const parsed = SCHEMAS[type].safeParse({ ...Object.fromEntries(Object.keys(SCHEMAS[type].shape).map((k) => [k, ""])), ...form });
      if (!parsed.success) return invalid(parsed.error.issues[0].message, String(parsed.error.issues[0].path[0]));
      const extra = await customOf(tx, type, given);
      if (!extra.ok) return extra;
      const saved: Saved =
        type === "person"
          ? await createPerson(actor, parsed.data as PersonInput, tx, extra.values)
          : type === "company"
            ? { ok: true, id: await createCompany(actor, parsed.data as CompanyInput, tx, extra.values) }
            : type === "deal"
              ? await createDeal(actor, parsed.data as DealInput, tx, extra.values)
              : await createTask(actor, parsed.data as TaskInput, tx, extra.values);
      if (!saved.ok) return answerOf(key, saved, type);
      await tx.insert(voiceChange).values({ recordType: type, recordId: saved.id, field: null, source: "api", ...originOf(actor) });
      return done(tx, type, saved.id, 201);
    }),
  );
}

export function updateRecord(type: CustomEntity, key: Principal, id: string, given: Change): Promise<Written> {
  const actor = actorOf(key);
  return withNip(
    key,
    given,
    atomically(async (tx) => {
      const table = TABLES[type];
      const form = formOf(given);
      if (type === "deal") {
        // The stage before the deal row, as updateDeal and a stage deletion take them (no deadlock).
        const [row] = await tx.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id));
        if (!row) return NOT_FOUND;
        const stage = await lockStage(tx, form.stageId ?? row.stageId);
        if (!stage) return form.stageId ? refused("stage_missing") : CONFLICT;
        if (given.lostReason && stage.kind !== "lost") return refused("lost_reason_only_when_lost");
        form.pipelineId = stage.pipelineId;
      }
      const [locked] = await tx.select({ version: stamp(table.updatedAt) }).from(table).where(eq(table.id, id)).for("update");
      if (!locked) return NOT_FOUND;
      if (locked.version !== given.version) return CONFLICT;
      const before = (await currentValues(tx, type, id))!;
      // Different answers to a guess would tell a key that may not see emails and NIPs whose they are.
      const sees = key.scopes.includes("pii:read");
      if (type === "person" && form.email !== undefined && !sees) return refused("pii_read_required");
      if (type === "company" && before.raw.nip && form.nip !== undefined && (!sees || nip.safeParse(form.nip).data !== before.raw.nip)) return refused("nip_locked");
      if (type === "task") {
        const links = ["personId", "companyId", "dealId"].filter((k) => form[k] !== undefined);
        if (links.filter((k) => form[k]).length > 1) return refused("one_link_only");
        // A new link replaces the old one.
        if (links.some((k) => form[k])) for (const k of ["personId", "companyId", "dealId"]) form[k] ??= "";
      }
      const parsed = SCHEMAS[type].safeParse({ ...before.form, ...form });
      if (!parsed.success) return invalid(parsed.error.issues[0].message, String(parsed.error.issues[0].path[0]));
      const extra = await customOf(tx, type, given, before);
      if (!extra.ok) return extra;
      const saved: Saved =
        type === "person"
          ? await updatePerson(id, parsed.data as PersonInput, tx, extra.values)
          : type === "company"
            ? (await updateCompany(id, parsed.data as CompanyInput, tx, extra.values))
              ? { ok: true, id }
              : { ok: false, error: "changed" }
            : type === "deal"
              ? await updateDeal(id, actor, parsed.data as DealInput, before.form.stageId, tx, extra.values)
              : await updateTask(id, parsed.data as TaskInput, extra.values, tx);
      if (!saved.ok) return answerOf(key, saved, type);
      if (given.done) await completeTask(id, actor, tx);
      const rows = changedFields(before.raw, (await currentValues(tx, type, id))!.raw);
      if (rows.length) await tx.insert(voiceChange).values(rows.map((r) => ({ ...r, recordType: type, recordId: id, source: "api" as const, ...originOf(actor) })));
      return done(tx, type, id, 200);
    }),
  );
}

export function createNote(key: Principal, idempotencyKey: string, { text, ...parents }: z.output<typeof noteBody>) {
  return once<{ id: string }>(key.id, idempotencyKey, "note.create", [text, parents], async (tx) => {
    const given = Object.entries(parents).filter(([, id]) => id);
    if (given.length !== 1) return fail(422, "one_record_required", "Send exactly one of personId, companyId and dealId");
    const parsed = noteInput.safeParse({ body: text });
    if (!parsed.success) return invalid(parsed.error.issues[0].message, "text");
    const id = await addNote(actorOf(key), Object.fromEntries(given) as NoteParent, parsed.data.body, tx);
    return id ? { ok: true, status: 201, value: { id } } : refused("link_missing");
  });
}
