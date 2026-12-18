import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { customField, task } from "@/db/schema";
import { createCompany, deleteCompany } from "@/lib/companies";
import type { CustomEntity } from "@/lib/crm-constants";
import { dealInput, taskInput } from "@/lib/crm-input";
import { archiveField, createField, currentCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { createDeal, deleteDeal } from "@/lib/deals";
import { listNotes } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { defaultStage } from "@/lib/pipelines";
import { completeTask, createTask, deleteTask, dueCount, getTask, listTasks, myAgenda, reopenTask, tasksFor, updateTask } from "@/lib/tasks";
import { createMember, deactivateMember } from "@/lib/team";
import { compileView } from "@/lib/views/compile";
import { BUILT_IN, type Filter } from "@/lib/views/config";
import { fieldCatalog } from "@/lib/views/fields";
import { addDays } from "@/lib/warsaw";

const tag = () => randomBytes(4).toString("hex");
const today = "2026-12-17";
let me = "";
let other = "";
const input = (fields: Record<string, string> = {}) =>
  taskInput.parse({ title: `Task ${tag()}`, dueDate: "", dueTime: "", assigneeId: me, personId: "", companyId: "", dealId: "", ...fields });
async function newTask(fields: Record<string, string> = {}) {
  const result = await createTask(me, input(fields));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function newDeal() {
  const stage = await defaultStage();
  const result = await createDeal(me, dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", pipelineId: stage.pipelineId, stageId: stage.id, ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "" }));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
async function member(name: string) {
  const result = await createMember(`tasks.${tag()}@db-test.example`, name, `db-test-${tag()}${tag()}`);
  if (!result.ok) throw new Error(result.error);
  return result.userId;
}

beforeAll(async () => {
  me = await member("Task owner");
  other = await member("Other member");
});

afterAll(async () => {
  await db.$client.end();
});

describe("tasks", () => {
  it("the agenda splits open tasks into overdue, today and the next 7 days; undated, later and others' tasks stay out", async () => {
    const overdue = await newTask({ dueDate: addDays(today, -1) });
    const due = await newTask({ dueDate: today, dueTime: "09:30" });
    const dueEarly = await newTask({ dueDate: today, dueTime: "08:00" });
    const next = await newTask({ dueDate: addDays(today, 7) });
    await newTask({ dueDate: addDays(today, 8) });
    await newTask();
    await newTask({ dueDate: today, assigneeId: other });
    const done = await newTask({ dueDate: today });
    await completeTask(done, me);

    const agenda = await myAgenda(me, today);
    expect(agenda.overdue.map((t) => t.id)).toEqual([overdue]);
    expect(agenda.today.map((t) => t.id)).toEqual([dueEarly, due]);
    expect(agenda.next.map((t) => t.id)).toEqual([next]);
    expect(await dueCount(me, today)).toEqual({ due: 3, overdue: 1 });
  });

  it("lists by due date with undated last, filtered by assignee, status and window", async () => {
    const who = await member("Lister");
    const mk = async (fields: Record<string, string>) => {
      const r = await createTask(who, input({ assigneeId: who, ...fields }));
      if (!r.ok) throw new Error(r.error);
      return r.id;
    };
    const undated = await mk({});
    const later = await mk({ dueDate: addDays(today, 3) });
    const past = await mk({ dueDate: addDays(today, -3) });
    const now = await mk({ dueDate: today });
    const far = await mk({ dueDate: addDays(today, 30) });
    // The built-in view (mine, open, by due date) with the filters the old `?due=` / `?status=` links map to.
    const ids = async (extra: Filter[] = [], status = "open") => {
      const config = { ...BUILT_IN.task, filters: [{ field: "assigneeId", op: "any_of", value: ["me"] }, { field: "status", op: "any_of", value: [status] }, ...extra] as Filter[] };
      return (await listTasks(compileView("task", fieldCatalog("task", []), config, { userId: who, today }))).rows.map((r) => r.id);
    };
    expect(await ids()).toEqual([past, now, later, far, undated]);
    expect(await ids([{ field: "dueDate", op: "before", value: "today" }])).toEqual([past]);
    expect(await ids([{ field: "dueDate", op: "on", value: "today" }])).toEqual([now]);
    expect(await ids([{ field: "dueDate", op: "between", value: ["today", "today+6"] }])).toEqual([now, later]);
    await completeTask(now, who);
    expect(await ids([], "done")).toEqual([now]);
    expect(await ids()).toEqual([past, later, far, undated]);
  });

  it("completing adds 'Task done' to the linked record's timeline; reopening removes it", async () => {
    const dealId = await newDeal();
    const id = await newTask({ title: "Wyślij ofertę", dealId, dueDate: today });
    expect((await tasksFor({ dealId })).map((t) => t.id)).toEqual([id]);

    expect(await completeTask(id, me)).toBe(true);
    expect(await completeTask(id, me)).toBe(false);
    expect(await tasksFor({ dealId })).toEqual([]);
    const notes = await listNotes({ dealId });
    expect(notes.map((n) => [n.kind, n.body, n.authorName])).toEqual([["task_done", "Wyślij ofertę", "Task owner"]]);

    expect(await reopenTask(id)).toBe(true);
    expect(await reopenTask(id)).toBe(false);
    expect(await listNotes({ dealId })).toEqual([]);
    expect((await getTask(id))?.doneAt).toBeNull();
  });

  it("deleting a record keeps its open tasks unlinked and deletes its done ones", async () => {
    const person = await createPerson(me, { firstName: "Ola", lastName: null, email: null, phone: null, title: null, companyId: null });
    if (!person.ok) throw new Error(person.error);
    const openId = await newTask({ personId: person.id });
    const doneId = await newTask({ personId: person.id });
    await completeTask(doneId, me);
    expect(await deletePerson(person.id)).toBe(true);
    expect((await getTask(openId))?.personId).toBeNull();
    expect(await getTask(doneId)).toBeNull();

    const companyId = await createCompany(me, { name: `Acme ${tag()}`, website: null, phone: null, city: null });
    const companyTask = await newTask({ companyId });
    await completeTask(companyTask, me);
    await deleteCompany(companyId);
    expect(await getTask(companyTask)).toBeNull();

    const dealId = await newDeal();
    const dealTask = await newTask({ dealId });
    await deleteDeal(dealId);
    expect((await getTask(dealTask))?.dealId).toBeNull();
  });

  it("the assignee must be active, but a deactivated one may stay on an unchanged task; a missing record is refused", async () => {
    const leaving = await member("Leaving");
    const kept = await newTask({ assigneeId: leaving });
    expect(await deactivateMember(me, leaving)).toEqual({ ok: true });
    expect(await createTask(me, input({ assigneeId: leaving }))).toEqual({ ok: false, error: "assignee_inactive" });
    expect(await updateTask(kept, input({ title: "Renamed", assigneeId: leaving }))).toEqual({ ok: true, id: kept });
    expect(await updateTask(kept, input({ assigneeId: other }))).toEqual({ ok: true, id: kept });
    expect(await updateTask(kept, input({ assigneeId: leaving }))).toEqual({ ok: false, error: "assignee_inactive" });
    expect(await createTask(me, input({ personId: crypto.randomUUID() }))).toEqual({ ok: false, error: "not_found" });
    expect(await updateTask(crypto.randomUUID(), input())).toEqual({ ok: false, error: "not_found" });
    expect(await deleteTask(kept)).toBe(true);
    expect(await db.select().from(task).where(eq(task.id, kept))).toEqual([]);
  });

  it("refuses a time without a date and two links at once", () => {
    expect(taskInput.safeParse({ title: "x", dueDate: "", dueTime: "09:00", assigneeId: "", personId: "", companyId: "", dealId: "" }).success).toBe(false);
    const id = crypto.randomUUID();
    expect(taskInput.safeParse({ title: "x", dueDate: "", dueTime: "", assigneeId: "", personId: id, companyId: id, dealId: "" }).success).toBe(false);
    expect(taskInput.safeParse({ title: "x".repeat(301), dueDate: "", dueTime: "", assigneeId: "", personId: "", companyId: "", dealId: "" }).success).toBe(false);
  });
});

/** Two text fields of a record type (the second archived after the first save); removed again by `done`. */
async function customPair(entity: CustomEntity) {
  const make = async () => {
    const r = await createField(me, { entity, label: `Pole ${entity} ${randomBytes(4).toString("hex")}`, type: "text", options: [], aiFill: false, aiHint: null });
    if (!r.ok) throw new Error(r.error);
    return r.id;
  };
  const [a, b] = [await make(), await make()];
  return { a, b, done: () => db.delete(customField).where(inArray(customField.id, [a, b])) };
}

describe("custom values", () => {
  it("are written with a task; a save keeps archived fields' values; a write without them changes none", async () => {
    const pair = await customPair("task");
    const created = await createTask(me, input(), db, { [pair.a]: "1", [pair.b]: "2" });
    if (!created.ok) throw new Error(created.error);
    await archiveField(pair.b, me);
    await updateTask(created.id, input(), { [pair.a]: "3" });
    expect(await currentCustom("task", created.id)).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await updateTask(created.id, input({ title: "Renamed" }));
    expect(await currentCustom("task", created.id)).toEqual({ [pair.a]: "3", [pair.b]: "2" });
    await pair.done();
  });
});
