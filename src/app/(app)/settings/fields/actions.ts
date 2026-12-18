"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { archiveField, createField, fieldInput, fieldUpdate, moveField, purgeField, purgeOption, restoreField, setOptionArchived, updateField } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

// Every form and detail page shows the fields: refresh them all.
const refresh = () => revalidatePath("/(app)", "layout");
const notFound = { ok: false, error: "not_found" } as const;

/** Input errors as `{ error, field }`: the first issue's message code (zod's own messages are not codes) and its field. */
function invalid(error: z.ZodError) {
  const issue = error.issues[0];
  return { ok: false, error: /^[a-z_]+$/.test(issue.message) ? issue.message : "generic", field: String(issue.path[0] ?? "") } as const;
}

async function run<T extends { ok: boolean }>(work: Promise<T>) {
  const result = await withoutQueryValues(work);
  if (result.ok) refresh();
  return result;
}

export async function createFieldAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = fieldInput.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return run(createField(user.id, parsed.data));
}

export async function updateFieldAction(fieldId: string, input: unknown) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(fieldId);
  if (!id.success) return notFound;
  const parsed = fieldUpdate.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return run(updateField(id.data, user.id, parsed.data));
}

export async function moveFieldAction(fieldId: string, direction: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(fieldId);
  const to = z.enum(["up", "down"]).safeParse(direction);
  if (!id.success || !to.success) return notFound;
  return run(moveField(id.data, to.data, user.id));
}

export async function archiveFieldAction(fieldId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(fieldId);
  if (!id.success) return notFound;
  return run(archiveField(id.data, user.id));
}

export async function restoreFieldAction(fieldId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(fieldId);
  if (!id.success) return notFound;
  return run(restoreField(id.data, user.id));
}

/** `typed`: the label the member typed to confirm; checked again under the field's lock. */
export async function purgeFieldAction(fieldId: string, typed: string) {
  const { user } = await requireMember();
  const args = z.tuple([z.uuid(), z.string().max(200)]).safeParse([fieldId, typed]);
  if (!args.success) return notFound;
  const [id, label] = args.data;
  return run(purgeField(id, user.id, label));
}

export async function setOptionArchivedAction(fieldId: string, optionId: string, archived: boolean) {
  const { user } = await requireMember();
  const ids = z.tuple([z.uuid(), z.uuid(), z.boolean()]).safeParse([fieldId, optionId, archived]);
  if (!ids.success) return notFound;
  return run(setOptionArchived(...ids.data, user.id));
}

export async function purgeOptionAction(fieldId: string, optionId: string, typed: string) {
  const { user } = await requireMember();
  const args = z.tuple([z.uuid(), z.uuid(), z.string().max(200)]).safeParse([fieldId, optionId, typed]);
  if (!args.success) return notFound;
  const [field, option, label] = args.data;
  return run(purgeOption(field, option, user.id, label));
}
