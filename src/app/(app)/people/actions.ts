"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { fullName, parseForm, personInput } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { createPerson, deletePerson, updatePerson } from "@/lib/people";
import { requireMember } from "@/lib/session";

export type PersonFormState = { ok?: boolean; id?: string; name?: string; error?: string; errors?: Record<string, string>; existing?: { id: string; name: string } };

/** Creates a person (`personId` null) or saves their changes. */
export async function savePersonAction(personId: string | null, form: FormData): Promise<PersonFormState> {
  const { user } = await requireMember();
  const id = z.uuid().nullable().safeParse(personId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(personInput, form);
  if (!parsed.ok) return { errors: parsed.errors };
  const result = await withoutQueryValues(id.data ? updatePerson(id.data, parsed.data) : createPerson(user.id, parsed.data));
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
  if (!id.success || !(await withoutQueryValues(deletePerson(id.data)))) return { ok: false, error: "not_found" };
  return { ok: true };
}
