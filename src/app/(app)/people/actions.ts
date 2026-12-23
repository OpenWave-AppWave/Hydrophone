"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fullName, parseForm, personInput } from "@/lib/crm-input";
import { activeFields, currentCustom, parseCustom } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { createPerson, deletePerson, updatePerson } from "@/lib/people";
import { saveForm } from "@/lib/inline-edit";
import { requireMember } from "@/lib/session";

export type PersonFormState = { ok?: boolean; id?: string; name?: string; error?: string; errors?: Record<string, string>; existing?: { id: string; name: string } };

/** Creates a person (`personId` null) or saves their changes. */
export async function savePersonAction(personId: string | null, form: FormData): Promise<PersonFormState> {
  const { user } = await requireMember();
  const id = z.uuid().nullable().safeParse(personId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(personInput, form);
  const custom = parseCustom(await activeFields("person"), form, id.data ? await currentCustom("person", id.data) : {});
  if (!parsed.ok || !custom.ok) return { errors: { ...(parsed.ok ? {} : parsed.errors), ...(custom.ok ? {} : custom.errors) } };
  const result = await withoutQueryValues(id.data ? saveForm(user.id, "person", id.data, form.get("version"), (tx) => updatePerson(id.data!, parsed.data, tx, custom.values)) : createPerson(user.id, parsed.data, undefined, custom.values));
  if (result.ok) {
    revalidatePath("/(app)", "layout");
    return { ok: true, id: result.id, name: fullName(parsed.data) };
  }
  if (result.error === "email_taken") {
    return { errors: { email: "email_taken" }, existing: { id: result.personId, name: result.name } };
  }
  return result.error === "company_missing" ? { errors: { companyId: "company_missing" } } : { error: result.error };
}

export async function deletePersonAction(personId: string) {
  await requireMember();
  const id = z.uuid().safeParse(personId);
  // No revalidatePath: it would re-render this (now missing) person's page before the client leaves it.
  const purged: Subject[] = [];
  if (!id.success || !(await withoutQueryValues(deletePerson(id.data, purged)))) return { ok: false, error: "not_found" };
  await queueAnalyses(purged);
  return { ok: true };
}
