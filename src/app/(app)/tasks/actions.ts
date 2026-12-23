"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { parseForm, taskInput } from "@/lib/crm-input";
import { activeFields, currentCustom, parseCustom } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { saveForm } from "@/lib/inline-edit";
import { requireMember } from "@/lib/session";
import { completeTask, createTask, deleteTask, reopenTask, updateTask } from "@/lib/tasks";

export type TaskFormState = { ok?: boolean; id?: string; error?: string; errors?: Record<string, string> };

const refresh = () => revalidatePath("/(app)", "layout");

/** Creates a task (`taskId` null) or saves its changes. */
export async function saveTaskAction(taskId: string | null, form: FormData): Promise<TaskFormState> {
  const { user: member } = await requireMember();
  const id = z.uuid().nullable().safeParse(taskId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(taskInput, form);
  // Quick-add forms (home, record pages) carry no custom fields: they save nothing custom.
  const custom = form.has("customFields") ? parseCustom(await activeFields("task"), form, id.data ? await currentCustom("task", id.data) : {}) : ({ ok: true, values: undefined } as const);
  if (!parsed.ok || !custom.ok) return { errors: { ...(parsed.ok ? {} : parsed.errors), ...(custom.ok ? {} : custom.errors) } };
  const result = await withoutQueryValues(id.data ? saveForm(member.id, "task", id.data, form.get("version"), (tx) => updateTask(id.data!, parsed.data, custom.values, tx)) : createTask(member.id, parsed.data, undefined, custom.values));
  if (!result.ok) return result.error === "assignee_inactive" ? { errors: { assigneeId: result.error } } : { error: result.error };
  refresh();
  return { ok: true, id: result.id };
}

/** Done or open again (the Undo of done); false `ok` when someone else got there first. */
export async function setTaskDoneAction(taskId: string, done: boolean) {
  const { user: member } = await requireMember();
  const id = z.uuid().safeParse(taskId);
  if (!id.success || typeof done !== "boolean") return { ok: false, error: "not_found" } as const;
  const purged: Subject[] = [];
  const changed = await withoutQueryValues(done ? completeTask(id.data, member.id) : reopenTask(id.data, purged));
  await queueAnalyses(purged);
  refresh();
  return changed ? ({ ok: true } as const) : ({ ok: false, error: "task_changed" } as const);
}

export async function deleteTaskAction(taskId: string) {
  await requireMember();
  const id = z.uuid().safeParse(taskId);
  // No revalidatePath: it would re-render this (now missing) task's page before the client leaves it.
  if (!id.success || !(await withoutQueryValues(deleteTask(id.data)))) return { ok: false, error: "not_found" };
  return { ok: true };
}
