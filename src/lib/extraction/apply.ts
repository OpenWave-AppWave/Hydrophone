import { and, asc, eq, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { company, deal, dealStageChange, note, oceanProposal, person, pipelineStage, task, voiceChange, voiceProposal } from "@/db/schema";
import { createCompany, updateCompany } from "@/lib/companies";
import { type CompanyInput, companyInput, dealInput, noteInput, type PersonInput, personInput, taskInput } from "@/lib/crm-input";
import type { CustomEntity } from "@/lib/crm-constants";
import { activeFields, checkCustom, type CustomValues } from "@/lib/custom-fields";
import { createDeal, updateDeal } from "@/lib/deals";
import { db } from "@/lib/db";
import { changedFields, currentValues } from "@/lib/extraction/context";
import { REF_FIELDS } from "@/lib/extraction/normalise";
import { type Candidates, fieldsOf, type Payload, type ProposalKind, type RecordType, TARGET_TYPE } from "@/lib/extraction/schema";
import { forgetSources } from "@/lib/insights/sources";
import type { NoteParent } from "@/lib/notes";
import { type Actor, memberOf, originOf } from "@/lib/origin";
import { createPerson, updatePerson } from "@/lib/people";
import { lockStage } from "@/lib/pipelines";
import type { Subject } from "@/lib/queue";
import { createTask } from "@/lib/tasks";
import { actorIsActive, type Allowed, isForeignKeyViolation, type Tx } from "@/lib/team";

/**
 * Confirm, Undo and Dismiss of a voice note's proposals (constitution IV). Confirm writes the ticked proposals, as the
 * member edited them, in one transaction through the same data functions and schemas as the manual forms, with a
 * `voice_change` row per change; one failing item rolls everything back and is marked, so nothing is half-applied.
 */
export type ConfirmItem = { id: string; include: boolean; values: Record<string, string>; choices: Record<string, string> };
export type ChangeType = RecordType | "task" | "note";
export type UndoData = { noteId: string; version: number; changes: string[]; stamps: { type: ChangeType; id: string; at: string }[]; attached: boolean };
export type ConfirmResult =
  | { ok: true; undo: UndoData; applied: number }
  | { ok: false; error: "changed" | "unauthorized" }
  | { ok: false; error: "invalid"; fields: Record<string, Record<string, string>>; failed: Record<string, string> };

const RANK: Record<ProposalKind, number> = { create_company: 0, update_company: 0, create_person: 1, update_person: 1, create_deal: 2, update_deal: 2, create_task: 3, add_note: 4 };
const TABLES = { person, company, deal, task } as const;
const PARENT_KEY = { person: "personId", company: "companyId", deal: "dealId" } as const;

class Rollback extends Error {
  constructor(readonly fields: Record<string, Record<string, string>>, readonly failed: Record<string, string>) {
    super("rollback");
  }
}

/** Field errors of a manual-form schema as message codes, like `parseForm`. */
function check<S extends z.ZodType>(schema: S, value: unknown): { data: z.output<S>; errors?: undefined } | { data?: undefined; errors: Record<string, string> } {
  const parsed = schema.safeParse(value);
  if (parsed.success) return { data: parsed.data };
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
  return { errors };
}

/**
 * 007: a proposal's custom values (`cf:` keys), checked again against the fields active now. A field archived or purged
 * since is skipped (its key is no longer in the schema); the others still apply. Updates merge the edits into the
 * record's current form values, so the write keeps every value the proposal does not change.
 */
async function customOf(tx: Tx, entity: CustomEntity, values: Record<string, string>, before?: { form: Record<string, string>; raw: Record<string, unknown> }) {
  const edits = Object.entries(values).filter(([key]) => key.startsWith("cf:"));
  if (!edits.length) return { values: undefined };
  const checked = checkCustom(await activeFields(entity, tx), { ...before?.form, ...Object.fromEntries(edits) }, (before?.raw.custom ?? {}) as CustomValues);
  return checked.ok ? { values: checked.values } : { errors: checked.errors };
}

export async function confirmProposals(noteId: string, version: number, items: ConfirmItem[], actorId: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<ConfirmResult> {
  try {
    return await db.transaction(async (tx) => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
      const [current] = await tx
        .select({ status: note.extractionStatus, version: note.extractionVersion, personId: note.personId, companyId: note.companyId, dealId: note.dealId })
        .from(note)
        .where(and(eq(note.id, noteId), inArray(note.kind, ["voice", "analysis"])))
        .for("update");
      if (!current || current.status !== "proposed" || current.version !== version) return { ok: false, error: "changed" } as const;
      const rows = await tx.select().from(voiceProposal).where(eq(voiceProposal.noteId, noteId)).orderBy(asc(voiceProposal.position));
      const chosen = new Map(items.filter((i) => i.include).map((i) => [i.id, i]));
      const included = rows.filter((r) => chosen.has(r.id)).sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.position - b.position);
      const positions = new Map(included.map((r) => [`#${r.position}`, r]));
      // Every stage this confirm may put a deal in, share-locked before any deal row and in id order: a stage deletion
      // (stage, then its deals) can then never wait on this transaction while it waits on that one.
      const stageIds = included
        .filter((r) => r.kind === "create_deal" || r.kind === "update_deal")
        .map((r) => chosen.get(r.id)!.values.stageId ?? (r.payload as Payload).values.stageId)
        .filter((s): s is string => z.uuid().safeParse(s).success);
      for (const stageId of [...new Set(stageIds)].sort()) await lockStage(tx, stageId);

      const fields: Record<string, Record<string, string>> = {};
      const failed: Record<string, string> = {};
      // Records created or chosen by earlier proposals of the set, by `#position`.
      const made = new Map<string, string>();
      const changes: (typeof voiceChange.$inferInsert)[] = [];
      const touched: Sink["touched"] = [];
      const record = (type: ChangeType, id: string, field: string | null, before: unknown, after: unknown) =>
        changes.push({ noteId, recordType: type, recordId: id, field, before: before ?? null, after: after ?? null, actorId });
      const results = new Map<string, string>();
      const applied = new Map<string, Record<string, string>>();

      for (const row of included) {
        const item = chosen.get(row.id)!;
        const payload = row.payload as Payload;
        const candidates = (row.candidates ?? {}) as Candidates;
        const errors: Record<string, string> = {};
        // The member's edits, only for this kind's fields (updates: only the fields proposed).
        const values = { ...payload.values };
        for (const field of fieldsOf(row.kind, payload.values)) {
          const edited = item.values[field];
          if (typeof edited === "string" && (field in values || !row.kind.startsWith("update"))) values[field] = edited.slice(0, 10_000);
        }
        // Choices among several matches; a record picker may also name any existing record or a new one of this set.
        let target = row.targetId;
        for (const [field, choice] of Object.entries(candidates)) {
          const pickedValue = item.choices[field] ?? (field === "target" ? (row.targetId ?? "") : values[field]);
          const allowed = choice.options.some((o) => o.id === pickedValue) || (choice.allowNew && pickedValue === "new");
          if (!allowed) errors[field] = "choose";
          else if (field === "target") target = pickedValue === "new" ? null : pickedValue;
          else values[field] = pickedValue;
        }
        // Kept as edited, refs to new records of the set unresolved: a confirm after Undo resolves them again.
        const stored = { ...values };
        const resolve = (ref: string) => {
          if (!ref) return { ok: true, id: "" } as const;
          if (ref.startsWith("#")) return positions.has(ref) ? ({ ok: true, id: made.get(ref) ?? "" } as const) : ({ ok: true, id: "" } as const);
          return z.uuid().safeParse(ref).success ? ({ ok: true, id: ref } as const) : ({ ok: false } as const);
        };
        for (const field of REF_FIELDS) {
          if (!values[field] || field === "link") continue;
          const r = resolve(values[field]);
          if (r.ok) values[field] = r.id;
          else errors[field] = "not_found";
        }
        let link: NoteParent | null = null;
        if (values.link) {
          const [, type, ref] = /^(person|company|deal):(.+)$/.exec(values.link) ?? [];
          const r = type ? resolve(ref) : ({ ok: false } as const);
          if (!r.ok) errors.link = "not_found";
          else if (r.id) link = { [PARENT_KEY[type as RecordType]]: r.id } as NoteParent;
        }
        if (Object.keys(errors).length) {
          fields[row.id] = errors;
          continue;
        }

        const before = payload.before ?? candidates.target?.options.find((o) => o.id === target)?.before;
        const result = await applyOne(tx, row.kind, target, values, link, actorId, { record, touched, current }, before);
        if ("errors" in result) fields[row.id] = result.errors;
        else if ("error" in result) failed[row.id] = result.error;
        else {
          made.set(`#${row.position}`, result.id);
          results.set(row.id, result.id);
          applied.set(row.id, stored);
        }
      }
      if (Object.keys(fields).length || Object.keys(failed).length) throw new Rollback(fields, failed);

      const inserted = changes.length ? await tx.insert(voiceChange).values(changes).returning({ id: voiceChange.id }) : [];
      for (const row of rows) {
        const id = results.get(row.id);
        await tx
          .update(voiceProposal)
          .set(id ? { status: "applied", resultId: id, error: null, payload: { ...(row.payload as Payload), values: applied.get(row.id)! } } : { status: "skipped", error: null })
          .where(eq(voiceProposal.id, row.id));
      }
      // A note recorded outside a record's page goes onto the first person (or company, deal) the set touched.
      const unassigned = !current.personId && !current.companyId && !current.dealId;
      const home = unassigned ? (["person", "company", "deal"] as const).map((type) => touched.find((t) => t.type === type)).find(Boolean) : undefined;
      const parent = home ? { [PARENT_KEY[home.type as RecordType]]: home.id } : {};
      await tx
        .update(note)
        .set({ extractionStatus: "applied", extractionError: null, extractionVersion: version + 1, ...parent })
        .where(eq(note.id, noteId));

      const stamps: UndoData["stamps"] = [];
      for (const type of ["person", "company", "deal", "task"] as const) {
        const ids = [...new Set(touched.filter((t) => t.type === type).map((t) => t.id))];
        if (!ids.length) continue;
        const table = TABLES[type];
        for (const r of await tx.select({ id: table.id, at: table.updatedAt }).from(table).where(inArray(table.id, ids))) stamps.push({ type, id: r.id, at: r.at.toISOString() });
      }
      return { ok: true, applied: results.size, undo: { noteId, version: version + 1, changes: inserted.map((r) => r.id), stamps, attached: Boolean(home) } } as const;
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
    for (const [id, code] of Object.entries(error.failed)) {
      await db.update(voiceProposal).set({ status: "failed", error: code }).where(and(eq(voiceProposal.id, id), ne(voiceProposal.status, "applied")));
      if (code === "changed") await showPresent(id);
    }
    return { ok: false, error: "invalid", fields: error.fields, failed: error.failed };
  }
}

export type Sink = {
  record: (type: ChangeType, id: string, field: string | null, before: unknown, after: unknown) => void;
  /** `changed`: an update wrote to it, not only a note or a new record beside it. */
  touched: { type: ChangeType; id: string; changed?: true }[];
  current: { personId: string | null; companyId: string | null; dealId: string | null };
};
type Applied = { id: string } | { error: string } | { errors: Record<string, string> };

/** Whether the record no longer holds the values shown as its present ones. What an earlier proposal of the same set changed is known to the member. */
const outdated = (shown: Record<string, string> | undefined, form: Record<string, string>, id: string, sink: Sink) =>
  Boolean(shown) && !sink.touched.some((t) => t.changed && t.id === id) && Object.entries(shown!).some(([field, value]) => (form[field] ?? "") !== value);

/** After a refusal because the record changed: its present values, so the next look at the proposal shows them. */
const showPresent = (id: string) =>
  db.transaction(async (tx) => {
    // Locked: a deletion that takes a person's name out of the proposal must not be overwritten.
    const [row] = await tx.select().from(voiceProposal).where(and(eq(voiceProposal.id, id), eq(voiceProposal.status, "failed"))).for("update");
    const type = row && TARGET_TYPE[row.kind];
    if (!type) return;
    const payload = row.payload as Payload;
    const candidates = row.candidates as Candidates | null;
    const present = async (record: string, before: Record<string, string>) => {
      const form = (await currentValues(tx, type, record))?.form ?? {};
      if ("companyId" in before && form.companyId) {
        const [now] = await tx.select({ name: company.name }).from(company).where(eq(company.id, form.companyId));
        if (now) (payload.labels ??= {})[form.companyId] = now.name;
      }
      return Object.fromEntries(Object.keys(before).map((f) => [f, form[f] ?? ""]));
    };
    if (payload.before && row.targetId) payload.before = await present(row.targetId, payload.before);
    for (const option of candidates?.target?.options ?? []) if (option.before) option.before = await present(option.id, option.before);
    await tx.update(voiceProposal).set({ payload, candidates }).where(eq(voiceProposal.id, id));
  });

/**
 * Writes one proposal (017: also one of an AI client, with its origin); `target` set on a create means the member picked an existing record instead. Created records
 * get a `voice_change` row without values: what they hold lives in the record (and goes with it).
 */
export async function applyOne(
  tx: Tx,
  kind: ProposalKind,
  target: string | null,
  values: Record<string, string>,
  link: NoteParent | null,
  actor: Actor,
  sink: Sink,
  proposedBefore: Record<string, string> | undefined,
): Promise<Applied> {
  // Who confirmed it, also when an AI client proposed it.
  const memberId = memberOf(actor)!;
  const type = TARGET_TYPE[kind];
  if (type && type !== "deal" && target) {
    const before = await currentValues(tx, type, target, true);
    if (!before) return { error: "not_found" };
    if (outdated(proposedBefore, before.form, target, sink)) return { error: "changed" };
    // An existing record chosen for a new one: only its empty fields are filled, the member saw none of the others. A
    // money field without an amount still has a currency.
    const updates = kind.startsWith("create") ? Object.fromEntries(Object.entries(values).filter(([f, v]) => v && !before.form[f.replace(/:currency$/, "")] && f !== "firstName" && f !== "lastName" && f !== "name")) : values;
    const custom = await customOf(tx, type, updates, before);
    if (custom.errors) return { errors: custom.errors };
    const parsed = check(type === "person" ? personInput : companyInput, { ...before.form, ...updates });
    if (parsed.errors) return { errors: parsed.errors };
    const saved =
      type === "person"
        ? await updatePerson(target, parsed.data as PersonInput, tx, custom.values)
        : (await updateCompany(target, parsed.data as CompanyInput, tx, custom.values))
          ? { ok: true as const }
          : { ok: false as const, error: "not_found" };
    if (!saved.ok) return { error: saved.error };
    await diff(tx, type, target, before.raw, sink);
    return { id: target };
  }
  switch (kind) {
    case "create_person":
    case "create_company": {
      const t = kind === "create_person" ? "person" : "company";
      const custom = await customOf(tx, t, values);
      if (custom.errors) return { errors: custom.errors };
      const parsed = check(t === "person" ? personInput : companyInput, values);
      if (parsed.errors) return { errors: parsed.errors };
      const saved = t === "person" ? await createPerson(actor, parsed.data as PersonInput, tx, custom.values) : { ok: true as const, id: await createCompany(actor, parsed.data as CompanyInput, tx, custom.values) };
      if (!saved.ok) return { error: saved.error };
      sink.record(t, saved.id, null, null, null);
      sink.touched.push({ type: t, id: saved.id });
      return { id: saved.id };
    }
    case "update_person":
    case "update_company":
      return { error: "not_found" };
    case "create_deal": {
      const custom = await customOf(tx, "deal", values);
      if (custom.errors) return { errors: custom.errors };
      // The pipeline is the picked stage's (FR-014); createDeal checks again that the stage is active.
      const valid = z.uuid().safeParse(values.stageId).success;
      const [stage] = valid ? await tx.select({ pipelineId: pipelineStage.pipelineId }).from(pipelineStage).where(eq(pipelineStage.id, values.stageId)) : [];
      if (!stage) return { errors: { stageId: values.stageId ? "stage_missing" : "stage_required" } };
      const parsed = check(dealInput, { ...values, pipelineId: stage.pipelineId, ownerId: memberId, lostReason: "" });
      if (parsed.errors) return { errors: parsed.errors };
      const saved = await createDeal(actor, parsed.data, tx, custom.values);
      if (!saved.ok) return { error: saved.error };
      sink.record("deal", saved.id, null, null, null);
      sink.touched.push({ type: "deal", id: saved.id });
      return { id: saved.id };
    }
    case "update_deal": {
      const before = target ? await currentValues(tx, "deal", target, true) : null;
      if (!before) return { error: "not_found" };
      if (outdated(proposedBefore, before.form, target!, sink)) return { error: "changed" };
      const custom = await customOf(tx, "deal", values, before);
      if (custom.errors) return { errors: custom.errors };
      const parsed = check(dealInput, { ...before.form, ...values });
      if (parsed.errors) return { errors: parsed.errors };
      // The stage the member saw: a deal moved since then is refused (`changed`), not moved back. The pipeline stays the
      // deal's, so a stage of another pipeline is refused (`stage_missing`).
      const saved = await updateDeal(target!, actor, parsed.data, proposedBefore?.stageId ?? before.form.stageId, tx, custom.values);
      if (!saved.ok) return { error: saved.error };
      await diff(tx, "deal", target!, before.raw, sink);
      return { id: target! };
    }
    case "create_task": {
      const custom = await customOf(tx, "task", values);
      if (custom.errors) return { errors: custom.errors };
      const parsed = check(taskInput, { title: values.title, dueDate: values.dueDate ?? "", dueTime: values.dueTime ?? "", assigneeId: memberId, personId: "", companyId: "", dealId: "", ...link });
      if (parsed.errors) return { errors: parsed.errors };
      const saved = await createTask(actor, parsed.data, tx, custom.values);
      if (!saved.ok) return { error: saved.error };
      sink.record("task", saved.id, null, null, null);
      sink.touched.push({ type: "task", id: saved.id });
      return { id: saved.id };
    }
    case "add_note": {
      const parsed = check(noteInput, { body: values.body });
      if (parsed.errors) return { errors: parsed.errors };
      // Without a record of its own the summary goes where the voice note is, or onto the first record of the set.
      const first = (["person", "company", "deal"] as const).map((type) => sink.touched.find((t) => t.type === type)).find(Boolean);
      const { current } = sink;
      const parent: NoteParent | null =
        link ??
        (current.personId ? { personId: current.personId } : current.companyId ? { companyId: current.companyId } : current.dealId ? { dealId: current.dealId } : first ? ({ [PARENT_KEY[first.type as RecordType]]: first.id } as NoteParent) : null);
      if (!parent) return { errors: { link: "choose" } };
      try {
        const [row] = await tx.transaction((t) => t.insert(note).values({ ...parent, authorId: memberId, ...originOf(actor), body: parsed.data.body }).returning({ id: note.id }));
        sink.record("note", row.id, null, null, null);
        const [key, recordId] = Object.entries(parent)[0] as [string, string];
        sink.touched.push({ type: key.replace("Id", "") as RecordType, id: recordId });
        return { id: row.id };
      } catch (error) {
        if (isForeignKeyViolation(error)) return { error: "not_found" };
        throw error;
      }
    }
  }
}

/** One `voice_change` row per column the write changed, with the stored values before and after; custom values one per field (`cf:<id>`). */
async function diff(tx: Tx, type: RecordType, id: string, before: Record<string, unknown>, sink: Sink) {
  for (const c of changedFields(before, (await currentValues(tx, type, id))!.raw)) sink.record(type, id, c.field, c.before, c.after);
  sink.touched.push({ type, id, changed: true });
}

/**
 * Undo of a confirm: refused when the note was confirmed or re-run since, any record it wrote changed since, or
 * another note or task now refers to a record it created. Updated fields go back to their values before (with the
 * reverse rows added), created records are deleted with their history rows, the note leaves the record it was put on
 * and its proposals can be confirmed again. `purged` collects the analyses that read a note it created, for the caller to
 * queue.
 */
export async function undoConfirm(undo: UndoData, actorId: string, purged: Subject[] = [], allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<{ ok: true } | { ok: false; error: "changed" | "unauthorized" }> {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
    const [current] = await tx
      .select({ status: note.extractionStatus, version: note.extractionVersion })
      .from(note)
      .where(eq(note.id, undo.noteId))
      .for("update");
    if (!current || current.status !== "applied" || current.version !== undo.version) return { ok: false, error: "changed" } as const;
    const found = undo.changes.length ? await tx.select().from(voiceChange).where(and(inArray(voiceChange.id, undo.changes), eq(voiceChange.noteId, undo.noteId))) : [];
    // In the order they were written: a field two proposals changed goes back to its first value before.
    const rows = undo.changes.map((id) => found.find((r) => r.id === id)).filter((r) => r !== undefined);
    // A deal goes back only to a stage still active in its pipeline (SR-009). Locked before any deal row and in id
    // order, as a confirm does; the stamps below then refuse a deal that changed (pipeline too) meanwhile.
    const restores = rows.filter((r) => r.recordType === "deal" && r.field === "stageId").sort((a, b) => (String(a.before) < String(b.before) ? -1 : 1));
    for (const r of restores) {
      const [d] = await tx.select({ pipelineId: deal.pipelineId }).from(deal).where(eq(deal.id, r.recordId));
      if (!d || typeof r.before !== "string" || !(await lockStage(tx, r.before, d.pipelineId))) return { ok: false, error: "changed" } as const;
    }
    for (const stamp of undo.stamps) {
      const table = TABLES[stamp.type as keyof typeof TABLES];
      const [row] = await tx.select({ at: table.updatedAt }).from(table).where(eq(table.id, stamp.id)).for("update");
      if (!row || row.at.toISOString() !== stamp.at) return { ok: false, error: "changed" } as const;
    }
    // Read before the records were locked: a deletion or a purge since then took history away, and its old values stay gone.
    if (rows.length && (await tx.$count(voiceChange, inArray(voiceChange.id, rows.map((r) => r.id)))) < rows.length) return { ok: false, error: "changed" } as const;
    const created = (type: ChangeType) => rows.filter((r) => !r.field && r.recordType === type).map((r) => r.recordId);
    const [people, companies, deals] = [created("person"), created("company"), created("deal")];
    if (people.length || companies.length || deals.length) {
      const refers = <T extends typeof note | typeof task>(table: T) =>
        or(people.length ? inArray(table.personId, people) : undefined, companies.length ? inArray(table.companyId, companies) : undefined, deals.length ? inArray(table.dealId, deals) : undefined);
      const ownNotes = [undo.noteId, ...created("note")];
      const ownTasks = created("task");
      const [otherNote] = await tx.select({ id: note.id }).from(note).where(and(refers(note), notInArray(note.id, ownNotes))).limit(1);
      const [otherTask] = await tx.select({ id: task.id }).from(task).where(and(refers(task), ownTasks.length ? notInArray(task.id, ownTasks) : undefined)).limit(1);
      // Deleting the record would take someone else's note with it.
      if (otherNote || otherTask) return { ok: false, error: "changed" } as const;
    }
    if (undo.attached) await tx.update(note).set({ personId: null, companyId: null, dealId: null }).where(eq(note.id, undo.noteId));

    const reverse = new Map<string, typeof voiceChange.$inferInsert>();
    const updates = new Map<string, { type: RecordType; values: Record<string, unknown>; custom: CustomValues }>();
    for (const r of rows.filter((r) => r.field)) {
      const entry = updates.get(r.recordId) ?? { type: r.recordType as RecordType, values: {}, custom: {} };
      const customKey = r.field!.startsWith("cf:") ? r.field!.slice(3) : null;
      if (customKey) {
        if (!(customKey in entry.custom)) entry.custom[customKey] = r.before;
      }
      // Stored as JSON: the one timestamp among the columns a proposal can change comes back as a Date.
      else if (!(r.field! in entry.values)) entry.values[r.field!] = r.field === "closedAt" && r.before ? new Date(r.before as string) : r.before;
      updates.set(r.recordId, entry);
      const key = `${r.recordId}:${r.field}`;
      const first = reverse.get(key);
      reverse.set(key, { noteId: undo.noteId, recordType: r.recordType, recordId: r.recordId, field: r.field, before: r.after, after: first ? first.after : r.before, actorId });
    }
    for (const [id, { type, values, custom }] of updates) {
      const table = TABLES[type];
      const stage = type === "deal" && values.stageId ? (await tx.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, id)))[0]?.stageId : undefined;
      // A custom value that was not there before goes again; the others get their value back.
      const keys = Object.keys(custom);
      const restored = Object.fromEntries(keys.filter((k) => custom[k] !== null).map((k) => [k, custom[k]]));
      const removed = keys.filter((k) => custom[k] === null);
      await tx
        .update(table)
        .set({ ...values, ...(keys.length && { custom: sql`(${table.custom} - ${sql.param(removed)}::text[]) || ${JSON.stringify(restored)}::jsonb` }), updatedAt: new Date() })
        .where(eq(table.id, id));
      if (stage) await tx.insert(dealStageChange).values({ dealId: id, fromStageId: stage, toStageId: values.stageId as string, actorId });
    }
    // What AI clients proposed about them goes too: locked in the order of ids, as everything that ends a proposal does.
    const gone = [...deals, ...people, ...companies];
    if (gone.length) await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(inArray(oceanProposal.subjectId, gone)).orderBy(oceanProposal.id).for("update");
    // Created records, the dependent ones first (a new deal's summary note before the deal).
    const order: ChangeType[] = ["note", "task", "deal", "person", "company"];
    for (const type of order) {
      const ids = rows.filter((r) => !r.field && r.recordType === type).map((r) => r.recordId);
      if (!ids.length) continue;
      const table = type === "note" ? note : TABLES[type];
      await tx.delete(table).where(inArray(table.id, ids));
      await tx.delete(voiceChange).where(inArray(voiceChange.recordId, ids));
      // An analysis may have read the note already.
      if (type === "note") purged.push(...(await forgetSources(tx, ids)));
    }
    if (reverse.size) await tx.insert(voiceChange).values([...reverse.values()]);
    await tx.update(voiceProposal).set({ status: "proposed", resultId: null, error: null }).where(and(eq(voiceProposal.noteId, undo.noteId), eq(voiceProposal.status, "applied")));
    await tx.update(voiceProposal).set({ status: "proposed" }).where(and(eq(voiceProposal.noteId, undo.noteId), eq(voiceProposal.status, "skipped")));
    await tx
      .update(note)
      .set({ extractionStatus: "proposed", extractionVersion: undo.version + 1 })
      .where(eq(note.id, undo.noteId));
    return { ok: true } as const;
  });
}

/** Hides the proposals of a note; Re-run brings new ones. */
export async function dismissProposals(noteId: string) {
  const rows = await db
    .update(note)
    .set({ extractionStatus: "dismissed" })
    .where(and(eq(note.id, noteId), inArray(note.kind, ["voice", "analysis"]), inArray(note.extractionStatus, ["proposed", "failed"])))
    .returning({ id: note.id });
  return rows.length > 0;
}

/** Queues a fresh extraction of the same transcript (not after a confirm: that would propose the same changes twice). */
export async function rerunExtraction(noteId: string) {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(note)
      .set({ extractionStatus: "pending", extractionError: null })
      .where(and(eq(note.id, noteId), eq(note.kind, "voice"), eq(note.transcriptStatus, "done"), inArray(note.extractionStatus, ["none", "proposed", "failed", "dismissed"])))
      .returning({ id: note.id });
    if (!rows.length) return false;
    await tx.delete(voiceProposal).where(eq(voiceProposal.noteId, noteId));
    return true;
  });
}
