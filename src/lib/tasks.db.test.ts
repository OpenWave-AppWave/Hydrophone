import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { task } from "@/db/schema";
import { createCompany, deleteCompany } from "@/lib/companies";
import { dealInput, taskInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal, deleteDeal } from "@/lib/deals";
import { listNotes } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { completeTask, createTask, deleteTask, dueCount, getTask, listTasks, myAgenda, reopenTask, tasksFor, updateTask } from "@/lib/tasks";
import { createMember, deactivateMember } from "@/lib/team";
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
    const ids = async (opts: Partial<Parameters<typeof listTasks>[0]>) => (await listTasks({ assigneeId: who, today, ...opts })).rows.map((r) => r.id);
    expect(await ids({})).toEqual([past, now, later, far, undated]);
    expect(await ids({ due: "overdue" })).toEqual([past]);
    expect(await ids({ due: "today" })).toEqual([now]);
    expect(await ids({ due: "week" })).toEqual([now, later]);
    await completeTask(now, who);
    expect(await ids({ done: true })).toEqual([now]);
    expect(await ids({})).toEqual([past, later, far, undated]);
  });

  it("completing adds 'Task done' to the linked record's timeline; reopening removes it", async () => {
    const dealResult = await createDeal(me, dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", stage: "lead", ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "" }));
    if (!dealResult.ok) throw new Error(dealResult.error);
    const id = await newTask({ title: "Wyślij ofertę", dealId: dealResult.id, dueDate: today });
    expect((await tasksFor({ dealId: dealResult.id })).map((t) => t.id)).toEqual([id]);

    expect(await completeTask(id, me)).toBe(true);
    expect(await completeTask(id, me)).toBe(false);
    expect(await tasksFor({ dealId: dealResult.id })).toEqual([]);
    const notes = await listNotes({ dealId: dealResult.id });
    expect(notes.map((n) => [n.kind, n.body, n.authorName])).toEqual([["task_done", "Wyślij ofertę", "Task owner"]]);

    expect(await reopenTask(id)).toBe(true);
    expect(await reopenTask(id)).toBe(false);
    expect(await listNotes({ dealId: dealResult.id })).toEqual([]);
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

    const dealResult = await createDeal(me, dealInput.parse({ title: `Deal ${tag()}`, amount: "", currency: "PLN", stage: "lead", ownerId: "", companyId: "", personId: "", expectedClose: "", lostReason: "" }));
    if (!dealResult.ok) throw new Error(dealResult.error);
    const dealTask = await newTask({ dealId: dealResult.id });
    await deleteDeal(dealResult.id);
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
