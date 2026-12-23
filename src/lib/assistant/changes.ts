import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { assistantConversation, deal, note, pipelineStage, task, voiceChange } from "@/db/schema";
import type { ChangeRow, PendingChange } from "@/lib/assistant/confirm";
import { defineTool, type ToolResult } from "@/lib/assistant/define";
import { unknownRef } from "@/lib/assistant/reads";
import { type RefEntry, refArg, resolve } from "@/lib/assistant/refs";
import { CURRENCIES } from "@/lib/crm-constants";
import { dealInput, noteInput, taskInput } from "@/lib/crm-input";
import { cut } from "@/lib/crm-read";
import { db } from "@/lib/db";
import { type MoveUndo, moveDeal, updateDeal } from "@/lib/deals";
import { currentValues } from "@/lib/extraction/context";
import { forgetSources } from "@/lib/insights/sources";
import { addNote } from "@/lib/notes";
import type { Subject } from "@/lib/queue";
import type { Tx } from "@/lib/team";
import { completeTask, createTask, reopenTask, updateTask } from "@/lib/tasks";

/**
 * 014 (FR-017, FR-021, FR-022): the six change kinds. `build` validates the change with the forms' schemas and reads
 * the values it replaces (`before`), without writing; `apply` runs inside `confirmPending`'s transaction: it re-reads
 * the rows under lock, refuses when they no longer hold `before` (stale), writes through the lib functions with the
 * member as actor and records `voice_change` rows; `undo` restores exactly what was written unless it changed since.
 */
export const CHANGE_KINDS = ["create_task", "complete_tasks", "reschedule_task", "move_deal", "update_deal", "add_note"] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];

/** What Undo needs, sealed into its token: the rows' stamps after the write and the kind's own data. */
export type Stamp = { type: "task" | "deal" | "note"; id: string; at: string };
export type Applied = { stamps: Stamp[]; changeIds: string[]; extra?: unknown };
export type ApplyError = "stale" | "not_found" | "invalid";
export class ApplyFailed extends Error {
  constructor(readonly code: ApplyError) {
    super(code);
  }
}

type Built = Omit<PendingChange, "id" | "createdAt" | "expiresAt" | "heardAt" | "readback">;
const invalid = (issues: string): ToolResult => ({ data: { error: "invalid_arguments", issues } });
/** A note's longest text: what the pending card row and the read-back show in full. */
const NOTE_TEXT = 300;
const text = (value: unknown) => (value === null || value === undefined || value === "" ? null : cut(String(value)));
type History = { recordType: "task" | "deal" | "note"; recordId: string; field: string | null; before?: unknown; after?: unknown };
type ApplyCtx = { tx: Tx; actorId: string; conversationId: string; via: "voice" | "tap" };

async function history(c: ApplyCtx, rows: History[]) {
  if (!rows.length) return [];
  const inserted = await c.tx
    .insert(voiceChange)
    .values(rows.map((r) => ({ recordType: r.recordType, recordId: r.recordId, field: r.field, before: r.before ?? null, after: r.after ?? null, actorId: c.actorId, source: "assistant" as const, conversationId: c.conversationId, confirmedVia: c.via })))
    .returning({ id: voiceChange.id });
  return inserted.map((r) => r.id);
}
async function stamp(tx: Tx, type: "task" | "deal", ids: string[]): Promise<Stamp[]> {
  const table = type === "task" ? task : deal;
  const rows = await tx.select({ id: table.id, at: table.updatedAt }).from(table).where(inArray(table.id, ids));
  return rows.map((r) => ({ type, id: r.id, at: r.at.toISOString() }));
}
async function unchanged(tx: Tx, stamps: Stamp[]) {
  for (const s of stamps) {
    if (s.type === "note") continue;
    const table = s.type === "task" ? task : deal;
    const [row] = await tx.select({ at: table.updatedAt }).from(table).where(eq(table.id, s.id)).for("update");
    if (!row || row.at.toISOString() !== s.at) return false;
  }
  return true;
}
const parentOf = (entry: RefEntry | null) => ({ personId: entry?.type === "person" ? entry.id : "", companyId: entry?.type === "company" ? entry.id : "", dealId: entry?.type === "deal" ? entry.id : "" });

// --- per kind: data the pending change carries ---

type TaskForm = z.input<typeof taskInput>;
export type ChangeData =
  | { kind: "create_task"; form: TaskForm }
  | { kind: "complete_tasks"; ids: string[] }
  | { kind: "reschedule_task"; id: string; form: TaskForm; before: { dueDate: string | null; dueTime: string | null } }
  | { kind: "move_deal"; id: string; from: string; to: string; lostReason: string | null }
  | { kind: "update_deal"; id: string; changes: Record<string, string>; before: Record<string, unknown>; /** The money as it was read out. */ shown: Record<string, unknown> }
  | { kind: "add_note"; parent: { type: "person" | "company" | "deal"; id: string }; body: string };

type TaskRow = { id: string; title: string; dueDate: string | null; dueTime: string | null; doneAt: Date | null };
/** The task as stored and as its form holds it (016: the shared `currentValues`). */
const taskValues = (id: string) => currentValues(db, "task", id) as Promise<{ raw: TaskRow; form: TaskForm } | null>;

const date = z.iso.date().describe("YYYY-MM-DD");
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe("HH:MM");

function propose(built: Built): ToolResult {
  return { data: { pending: true }, pending: { ...built, id: randomUUID(), createdAt: 0, expiresAt: 0, heardAt: null, readback: "" } };
}

export const PROPOSE_TOOLS = [
  defineTool({
    name: "propose_create_task",
    kind: "propose",
    description: "Propose a new task for the member (assigned to them). Nothing is written until the member confirms the read-back.",
    params: z.strictObject({ title: z.string().min(1).max(200), due: date.optional(), dueTime: time.optional(), about: refArg.optional().describe("A person, company or deal ref to link.") }),
    async run(ctx, args) {
      const about = args.about ? resolve(ctx.refs, args.about, ["person", "company", "deal"]) : null;
      if (args.about && !about) return unknownRef;
      const form: TaskForm = { title: args.title, dueDate: args.due ?? "", dueTime: args.dueTime ?? "", assigneeId: ctx.memberId, ...parentOf(about) };
      const parsed = taskInput.safeParse(form);
      if (!parsed.success) return invalid(z.prettifyError(parsed.error));
      const rows: ChangeRow[] = [
        { record: cut(args.title), field: "title", before: null, after: cut(args.title) },
        ...(args.due ? [{ record: cut(args.title), field: "due", before: null, after: args.dueTime ? `${args.due} ${args.dueTime}` : args.due }] : []),
        ...(about ? [{ record: cut(args.title), field: "about", before: null, after: cut(about.label) }] : []),
      ];
      return propose({ kind: "create_task", targets: about ? [about] : [], rows, requiresTap: false, data: { kind: "create_task", form } });
    },
  }),
  defineTool({
    name: "propose_complete_tasks",
    kind: "propose",
    description: "Propose marking 1–10 open tasks done. More than one needs the member's tap.",
    params: z.strictObject({ tasks: z.array(refArg).min(1).max(10) }),
    async run(ctx, args) {
      const entries = [...new Set(args.tasks)].map((r) => resolve(ctx.refs, r, ["task"]));
      if (entries.some((e) => !e)) return unknownRef;
      const rows = (await Promise.all(entries.map((e) => taskValues(e!.id)))).map((v) => v?.raw);
      if (rows.some((r) => !r)) return { data: { error: "not_found" } };
      if (rows.some((r) => r!.doneAt)) return { data: { error: "already_done" } };
      return propose({
        kind: "complete_tasks",
        targets: entries.map((e) => e!),
        rows: rows.map((r) => ({ record: cut(r!.title), field: "done", before: "no", after: "yes" })),
        requiresTap: rows.length > 1,
        data: { kind: "complete_tasks", ids: rows.map((r) => r!.id) },
      });
    },
  }),
  defineTool({
    name: "propose_reschedule_task",
    kind: "propose",
    description: "Propose a new due date (and optionally time) for an open task.",
    params: z.strictObject({ task: refArg, due: date, dueTime: time.optional() }),
    async run(ctx, args) {
      const entry = resolve(ctx.refs, args.task, ["task"]);
      if (!entry) return unknownRef;
      const values = await taskValues(entry.id);
      if (!values) return { data: { error: "not_found" } };
      const current = values.raw;
      if (current.doneAt) return { data: { error: "already_done" } };
      const form: TaskForm = { ...values.form, dueDate: args.due, ...(args.dueTime !== undefined && { dueTime: args.dueTime }) };
      const parsed = taskInput.safeParse(form);
      if (!parsed.success) return invalid(z.prettifyError(parsed.error));
      const before = { dueDate: current.dueDate, dueTime: current.dueTime?.slice(0, 5) ?? null };
      const after = `${parsed.data.dueDate}${parsed.data.dueTime ? ` ${parsed.data.dueTime.slice(0, 5)}` : ""}`;
      const was = before.dueDate ? `${before.dueDate}${before.dueTime ? ` ${before.dueTime}` : ""}` : null;
      if (was === after) return { data: { error: "no_change" } };
      return propose({ kind: "reschedule_task", targets: [entry], rows: [{ record: cut(current.title), field: "due", before: was, after }], requiresTap: false, data: { kind: "reschedule_task", id: entry.id, form, before } });
    },
  }),
  defineTool({
    name: "propose_move_deal",
    kind: "propose",
    description: "Propose moving a deal to another stage of its pipeline (stage refs come from record_details). lostReason only for a lost stage.",
    params: z.strictObject({ deal: refArg, stage: refArg, lostReason: z.string().max(200).optional() }),
    async run(ctx, args) {
      const target = resolve(ctx.refs, args.deal, ["deal"]);
      const stage = resolve(ctx.refs, args.stage, ["stage"]);
      if (!target || !stage) return unknownRef;
      const [d] = await db.select({ title: deal.title, stageId: deal.stageId, pipelineId: deal.pipelineId, stage: pipelineStage.name }).from(deal).innerJoin(pipelineStage, eq(pipelineStage.id, deal.stageId)).where(eq(deal.id, target.id));
      if (!d) return { data: { error: "not_found" } };
      const [to] = await db.select({ name: pipelineStage.name, kind: pipelineStage.kind }).from(pipelineStage).where(and(eq(pipelineStage.id, stage.id), eq(pipelineStage.pipelineId, d.pipelineId), isNull(pipelineStage.archivedAt)));
      if (!to) return { data: { error: "stage_not_in_pipeline" } };
      if (d.stageId === stage.id) return { data: { error: "no_change" } };
      if (args.lostReason && to.kind !== "lost") return invalid("lostReason is only for a lost stage");
      const rows: ChangeRow[] = [{ record: cut(d.title), field: "stage", before: cut(d.stage), after: cut(to.name) }, ...(args.lostReason ? [{ record: cut(d.title), field: "lostReason", before: null, after: cut(args.lostReason) }] : [])];
      return propose({ kind: "move_deal", targets: [target], rows, requiresTap: false, data: { kind: "move_deal", id: target.id, from: d.stageId, to: stage.id, lostReason: args.lostReason?.trim() || null } });
    },
  }),
  defineTool({
    name: "propose_update_deal",
    kind: "propose",
    description: "Propose changing a deal's amount (decimal, e.g. 24000 or 1250.50), currency or expected close date.",
    params: z.strictObject({ deal: refArg, amount: z.string().regex(/^\d{1,13}([.,]\d{1,2})?$/).optional(), currency: z.enum(CURRENCIES).optional(), expectedClose: date.optional() }),
    async run(ctx, args) {
      const target = resolve(ctx.refs, args.deal, ["deal"]);
      if (!target) return unknownRef;
      const changes: Record<string, string> = {
        ...(args.amount !== undefined && { amount: args.amount }),
        ...(args.currency && { currency: args.currency }),
        ...(args.expectedClose && { expectedClose: args.expectedClose }),
      };
      if (!Object.keys(changes).length) return invalid("nothing to change");
      const current = await currentValues(db, "deal", target.id);
      if (!current) return { data: { error: "not_found" } };
      const parsed = dealInput.safeParse({ ...current.form, ...changes });
      if (!parsed.success) return invalid(z.prettifyError(parsed.error));
      const raw = current.raw as { title: string; amountMinor: number | null; currency: string; expectedClose: string | null };
      const after = { amountMinor: parsed.data.amount, currency: parsed.data.currency, expectedClose: parsed.data.expectedClose };
      const fields = (["amountMinor", "currency", "expectedClose"] as const).filter((f) => raw[f] !== after[f]);
      if (!fields.length) return { data: { error: "no_change" } };
      const show = (f: (typeof fields)[number], v: unknown, currency: string) => (v === null ? null : f === "amountMinor" ? `${(Number(v) / 100).toFixed(2)} ${currency}` : String(v));
      const rows = fields.map((f) => ({ record: cut(raw.title), field: f === "amountMinor" ? "amount" : f, before: text(show(f, raw[f], raw.currency)), after: text(show(f, after[f], after.currency)) }));
      return propose({ kind: "update_deal", targets: [target], rows, requiresTap: false, data: { kind: "update_deal", id: target.id, changes, before: Object.fromEntries(fields.map((f) => [f, raw[f]])), shown: { amountMinor: raw.amountMinor, currency: raw.currency } } });
    },
  }),
  defineTool({
    name: "propose_add_note",
    kind: "propose",
    description: "Propose a note on a person, company or deal.",
    // SR-006: no longer than the card row and the read-back show, so the member confirms every character written.
    params: z.strictObject({ about: refArg, text: z.string().min(1).max(NOTE_TEXT) }),
    async run(ctx, args) {
      const about = resolve(ctx.refs, args.about, ["person", "company", "deal"]);
      if (!about) return unknownRef;
      const parsed = noteInput.safeParse({ body: args.text });
      if (!parsed.success || parsed.data.body.length > NOTE_TEXT) return invalid("note text");
      return propose({ kind: "add_note", targets: [about], rows: [{ record: cut(about.label), field: "note", before: null, after: parsed.data.body }], requiresTap: false, data: { kind: "add_note", parent: { type: about.type as "person" | "company" | "deal", id: about.id }, body: parsed.data.body } });
    },
  }),
];

// --- apply (inside confirmPending's transaction) ---

export async function applyChange(c: ApplyCtx, data: ChangeData): Promise<Applied> {
  const { tx, actorId } = c;
  switch (data.kind) {
    case "create_task": {
      const parsed = taskInput.safeParse(data.form);
      if (!parsed.success) throw new ApplyFailed("invalid");
      const result = await createTask(actorId, parsed.data, tx);
      if (!result.ok) throw new ApplyFailed(result.error === "not_found" ? "not_found" : "invalid");
      return { changeIds: await history(c, [{ recordType: "task", recordId: result.id, field: null }]), stamps: await stamp(tx, "task", [result.id]) };
    }
    case "complete_tasks": {
      const locked = await tx.select({ id: task.id, doneAt: task.doneAt }).from(task).where(inArray(task.id, data.ids)).orderBy(task.id).for("update");
      if (locked.length !== data.ids.length) throw new ApplyFailed("not_found");
      if (locked.some((t) => t.doneAt)) throw new ApplyFailed("stale");
      for (const id of data.ids) if (!(await completeTask(id, actorId, tx))) throw new ApplyFailed("stale");
      const stamps = await stamp(tx, "task", data.ids);
      const done = await tx.select({ id: task.id, doneAt: task.doneAt }).from(task).where(inArray(task.id, data.ids));
      return { changeIds: await history(c, done.map((t) => ({ recordType: "task", recordId: t.id, field: "doneAt", before: null, after: t.doneAt?.toISOString() }))), stamps };
    }
    case "reschedule_task": {
      const current = await currentValues(tx, "task", data.id, true);
      if (!current) throw new ApplyFailed("not_found");
      const raw = current.raw as Pick<typeof task.$inferSelect, "dueDate" | "dueTime" | "doneAt">;
      if (raw.doneAt || raw.dueDate !== data.before.dueDate || (raw.dueTime?.slice(0, 5) ?? null) !== data.before.dueTime) throw new ApplyFailed("stale");
      // Only the day and time were read back: the rest stays as it is now.
      const parsed = taskInput.safeParse({ ...current.form, dueDate: data.form.dueDate, dueTime: data.form.dueTime });
      if (!parsed.success) throw new ApplyFailed("invalid");
      const result = await updateTask(data.id, parsed.data, undefined, tx);
      if (!result.ok) throw new ApplyFailed(result.error === "not_found" ? "not_found" : "invalid");
      const rows: History[] = [];
      if (parsed.data.dueDate !== data.before.dueDate) rows.push({ recordType: "task", recordId: data.id, field: "dueDate", before: data.before.dueDate, after: parsed.data.dueDate });
      if ((parsed.data.dueTime?.slice(0, 5) ?? null) !== data.before.dueTime) rows.push({ recordType: "task", recordId: data.id, field: "dueTime", before: data.before.dueTime, after: parsed.data.dueTime?.slice(0, 5) ?? null });
      return { changeIds: await history(c, rows), stamps: await stamp(tx, "task", [data.id]), extra: data.before };
    }
    case "move_deal": {
      const [current] = await tx.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, data.id));
      if (!current) throw new ApplyFailed("not_found");
      if (current.stageId !== data.from) throw new ApplyFailed("stale");
      const result = await moveDeal(data.id, data.to, actorId, { lostReason: data.lostReason, conn: tx });
      if (!result.ok) throw new ApplyFailed(result.error === "not_found" ? "not_found" : "stale");
      if (result.undo.from !== data.from) throw new ApplyFailed("stale");
      return { changeIds: await history(c, [{ recordType: "deal", recordId: data.id, field: "stageId", before: data.from, after: data.to }]), stamps: await stamp(tx, "deal", [data.id]), extra: result.undo };
    }
    case "update_deal": {
      const current = await currentValues(tx, "deal", data.id, true);
      if (!current) throw new ApplyFailed("not_found");
      const raw = current.raw as Record<string, unknown>;
      // An amount means nothing without its currency: both must be as they were read out.
      const money = "amountMinor" in data.before || "currency" in data.before ? data.shown : {};
      if (Object.entries({ ...data.before, ...money }).some(([f, v]) => raw[f] !== v)) throw new ApplyFailed("stale");
      const parsed = dealInput.safeParse({ ...current.form, ...data.changes });
      if (!parsed.success) throw new ApplyFailed("invalid");
      const result = await updateDeal(data.id, actorId, parsed.data, String(raw.stageId), tx);
      if (!result.ok) throw new ApplyFailed(result.error === "not_found" ? "not_found" : result.error === "changed" ? "stale" : "invalid");
      const after: Record<string, unknown> = { amountMinor: parsed.data.amount, currency: parsed.data.currency, expectedClose: parsed.data.expectedClose };
      const rows = Object.keys(data.before).map((f) => ({ recordType: "deal" as const, recordId: data.id, field: f, before: data.before[f], after: after[f] }));
      return { changeIds: await history(c, rows), stamps: await stamp(tx, "deal", [data.id]), extra: data.before };
    }
    case "add_note": {
      const key = { person: "personId", company: "companyId", deal: "dealId" } as const;
      const parent = { [key[data.parent.type]]: data.parent.id } as { personId: string } | { companyId: string } | { dealId: string };
      const id = await addNote(actorId, parent, data.body, tx);
      if (!id) throw new ApplyFailed("not_found");
      return { changeIds: await history(c, [{ recordType: "note", recordId: id, field: null }]), stamps: [{ type: "note", id, at: "" }] };
    }
  }
}

/** Counts the write on the conversation's row (FR-033). */
export const countWrite = (tx: Tx, conversationId: string) =>
  tx
    .update(assistantConversation)
    .set({ writes: sql`${assistantConversation.writes} + 1` })
    .where(eq(assistantConversation.id, conversationId));

// --- undo ---

/** Restores what `applyChange` wrote, in the caller's transaction; false when any record changed since (stamps). */
export async function undoChange(tx: Tx, actorId: string, kind: ChangeKind, applied: Applied, purged: Subject[]): Promise<boolean> {
  if (!(await unchanged(tx, applied.stamps))) return false;
  const ids = applied.stamps.map((s) => s.id);
  switch (kind) {
    case "create_task":
      await tx.delete(task).where(inArray(task.id, ids));
      return true;
    case "complete_tasks":
      for (const id of ids) if (!(await reopenTask(id, purged, tx))) return false;
      return true;
    case "reschedule_task": {
      const before = applied.extra as { dueDate: string | null; dueTime: string | null };
      await tx.update(task).set({ dueDate: before.dueDate, dueTime: before.dueTime, updatedAt: new Date() }).where(eq(task.id, ids[0]));
      return true;
    }
    case "move_deal": {
      const undo = applied.extra as MoveUndo;
      const result = await moveDeal(ids[0], undo.from, actorId, { undo, conn: tx });
      return result.ok;
    }
    case "update_deal": {
      const before = applied.extra as Record<string, unknown>;
      await tx.update(deal).set({ ...before, updatedAt: new Date() }).where(eq(deal.id, ids[0]));
      return true;
    }
    case "add_note": {
      const removed = await tx.delete(note).where(and(eq(note.id, ids[0]), eq(note.kind, "note"))).returning({ id: note.id });
      if (!removed.length) return false;
      purged.push(...(await forgetSources(tx, ids)));
      return true;
    }
  }
}
