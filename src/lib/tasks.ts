import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, lte, sql, type SQL } from "drizzle-orm";
import { company, deal, note, person, task, user, voiceChange } from "@/db/schema";
import type { TaskInput } from "@/lib/crm-input";
import { type CustomValues, saveCustom } from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { PAGE_SIZE } from "@/lib/people";
import { actorIsActive, type Conn, isForeignKeyViolation, type Tx } from "@/lib/team";
import { addDays } from "@/lib/warsaw";

export type TaskLink = { personId: string } | { companyId: string } | { dealId: string };
export type TaskResult = { ok: true; id: string } | { ok: false; error: "not_found" | "assignee_inactive" };
export const DUE_WINDOWS = ["overdue", "today", "week", "any"] as const;
export type DueWindow = (typeof DUE_WINDOWS)[number];

const columns = {
  id: task.id,
  title: task.title,
  dueDate: task.dueDate,
  dueTime: task.dueTime,
  assigneeId: task.assigneeId,
  assigneeName: user.name,
  personId: task.personId,
  personFirstName: person.firstName,
  personLastName: person.lastName,
  companyId: task.companyId,
  companyName: company.name,
  dealId: task.dealId,
  dealTitle: deal.title,
  doneAt: task.doneAt,
};

const joined = (where: SQL | undefined) =>
  db
    .select(columns)
    .from(task)
    .leftJoin(user, eq(user.id, task.assigneeId))
    .leftJoin(person, eq(person.id, task.personId))
    .leftJoin(company, eq(company.id, task.companyId))
    .leftJoin(deal, eq(deal.id, task.dealId))
    .where(where);

// By due day and time, undated last, then oldest first.
const order = [sql`${task.dueDate} asc nulls last`, sql`${task.dueTime} asc nulls last`, asc(task.createdAt), asc(task.id)];
const open = isNull(task.doneAt);

export type TaskRow = Awaited<ReturnType<typeof joined>>[number];

const dueWhere = (due: DueWindow, today: string) =>
  due === "overdue" ? lt(task.dueDate, today) : due === "today" ? eq(task.dueDate, today) : due === "week" ? and(gte(task.dueDate, today), lte(task.dueDate, addDays(today, 6))) : undefined;

/** The Tasks page: `assigneeId` narrows to one member, `due` to a window around `today` (Warsaw day), 50 per page. */
export async function listTasks({ assigneeId, done = false, due = "any", today, page = 1 }: { assigneeId?: string; done?: boolean; due?: DueWindow; today: string; page?: number }) {
  const where = and(assigneeId ? eq(task.assigneeId, assigneeId) : undefined, done ? isNotNull(task.doneAt) : open, dueWhere(due, today));
  const [rows, [{ total }]] = await Promise.all([
    joined(where)
      .orderBy(...order)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
    db.select({ total: count() }).from(task).where(where),
  ]);
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

/** The home page: the member's open tasks overdue, due today and due in the next 7 days. */
export async function myAgenda(userId: string, today: string) {
  const rows = await joined(and(eq(task.assigneeId, userId), open, lte(task.dueDate, addDays(today, 7)))).orderBy(...order);
  return {
    overdue: rows.filter((r) => r.dueDate! < today),
    today: rows.filter((r) => r.dueDate === today),
    next: rows.filter((r) => r.dueDate! > today),
  };
}

const linkWhere = (link: TaskLink) => ("personId" in link ? eq(task.personId, link.personId) : "companyId" in link ? eq(task.companyId, link.companyId) : eq(task.dealId, link.dealId));

/** A record page's open tasks. */
export const tasksFor = (link: TaskLink) => joined(and(linkWhere(link), open)).orderBy(...order);

/** For the nav pill: the member's open tasks due today or earlier, and how many of them are overdue. */
export async function dueCount(userId: string, today: string) {
  const [row] = await db
    .select({ due: count(), overdue: sql<number>`count(*) filter (where ${task.dueDate} < ${today})`.mapWith(Number) })
    .from(task)
    .where(and(eq(task.assigneeId, userId), open, lte(task.dueDate, today)));
  return row;
}

export async function getTask(id: string) {
  // As `joined`, with the custom values the task page's form needs.
  const [row] = await db
    .select({ ...columns, custom: task.custom })
    .from(task)
    .leftJoin(user, eq(user.id, task.assigneeId))
    .leftJoin(person, eq(person.id, task.personId))
    .leftJoin(company, eq(company.id, task.companyId))
    .leftJoin(deal, eq(deal.id, task.dealId))
    .where(eq(task.id, id));
  return row ?? null;
}

// Nobody can be given a task while deactivated; a deactivated assignee may stay on a task saved unchanged.
async function assigneeProblem(tx: Tx, assigneeId: string | null, keep: string | null) {
  return assigneeId && assigneeId !== keep && !(await actorIsActive(tx, assigneeId)) ? ({ ok: false, error: "assignee_inactive" } as const) : null;
}

async function saved(work: () => Promise<TaskResult>): Promise<TaskResult> {
  try {
    return await work();
  } catch (error) {
    // The linked record (or the assignee) was deleted meanwhile.
    if (isForeignKeyViolation(error)) return { ok: false, error: "not_found" };
    throw error;
  }
}

/** `custom`: the form's custom values; without it the stored ones stay untouched. */
export function createTask(actorId: string, input: TaskInput, conn: Conn = db, custom?: CustomValues) {
  return saved(() =>
    conn.transaction(async (tx): Promise<TaskResult> => {
      const problem = await assigneeProblem(tx, input.assigneeId, null);
      if (problem) return problem;
      const [row] = await tx
        .insert(task)
        .values({ ...input, createdById: actorId })
        .returning({ id: task.id });
      if (custom) await saveCustom(tx, "task", row.id, custom);
      return { ok: true, id: row.id };
    }),
  );
}

export function updateTask(id: string, input: TaskInput, custom?: CustomValues) {
  return saved(() =>
    db.transaction(async (tx): Promise<TaskResult> => {
      const [current] = await tx.select({ assigneeId: task.assigneeId }).from(task).where(eq(task.id, id)).for("update");
      if (!current) return { ok: false, error: "not_found" };
      const problem = await assigneeProblem(tx, input.assigneeId, current.assigneeId);
      if (problem) return problem;
      await tx
        .update(task)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(task.id, id));
      if (custom) await saveCustom(tx, "task", id, custom);
      return { ok: true, id };
    }),
  );
}

/** Marks an open task done and, when it is linked, adds "Task done" to the record's timeline; false when already done or gone. */
export function completeTask(id: string, actorId: string) {
  return db.transaction(async (tx) => {
    const [done] = await tx
      .update(task)
      .set({ doneAt: new Date(), doneById: actorId, updatedAt: new Date() })
      .where(and(eq(task.id, id), open))
      .returning({ title: task.title, personId: task.personId, companyId: task.companyId, dealId: task.dealId });
    if (!done) return false;
    const { title, ...link } = done;
    if (link.personId || link.companyId || link.dealId) await tx.insert(note).values({ ...link, kind: "task_done", taskId: id, body: title, authorId: actorId });
    return true;
  });
}

/** Opens a done task again (also the Undo of completing) and removes its "Task done" entry; false when not done or gone. */
export function reopenTask(id: string) {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(task)
      .set({ doneAt: null, doneById: null, updatedAt: new Date() })
      .where(and(eq(task.id, id), isNotNull(task.doneAt)))
      .returning({ id: task.id });
    if (!rows.length) return false;
    await tx.delete(note).where(and(eq(note.taskId, id), eq(note.kind, "task_done")));
    return true;
  });
}

/** Final; its "Task done" entry stays on the timeline (link cleared). */
export async function deleteTask(id: string) {
  return db.transaction(async (tx) => {
    const rows = await tx.delete(task).where(eq(task.id, id)).returning({ id: task.id });
    await tx.delete(voiceChange).where(eq(voiceChange.recordId, id));
    return rows.length > 0;
  });
}

/** Inside a record's delete: its done tasks meant only the record and go with it; open ones stay, unlinked (foreign key). */
export async function deleteDoneTasks(tx: Tx, link: TaskLink) {
  // Locked first, so a task completed or reopened meanwhile is neither left behind done nor deadlocked against.
  await tx.select({ id: task.id }).from(task).where(linkWhere(link)).for("update");
  const done = await tx.delete(task).where(and(linkWhere(link), isNotNull(task.doneAt))).returning({ id: task.id });
  if (done.length) await tx.delete(voiceChange).where(inArray(voiceChange.recordId, done.map((t) => t.id)));
}

/** The reminder email's tasks: open, assigned to the member, due `today` or earlier. */
export const dueTasks = (userId: string, today: string) => joined(and(eq(task.assigneeId, userId), open, lte(task.dueDate, today))).orderBy(...order);
