"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createCompany, deleteCompany, updateCompany } from "@/lib/companies";
import { companyInput, parseForm } from "@/lib/crm-input";
import { activeFields, currentCustom, parseCustom } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { requireMember } from "@/lib/session";

export type CompanyFormState = { ok?: boolean; id?: string; name?: string; error?: string; errors?: Record<string, string> };

/** Creates a company (`companyId` null) or saves its changes. */
export async function saveCompanyAction(companyId: string | null, form: FormData): Promise<CompanyFormState> {
  const { user } = await requireMember();
  const id = z.uuid().nullable().safeParse(companyId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(companyInput, form);
  const custom = parseCustom(await activeFields("company"), form, id.data ? await currentCustom("company", id.data) : {});
  if (!parsed.ok || !custom.ok) return { errors: { ...(parsed.ok ? {} : parsed.errors), ...(custom.ok ? {} : custom.errors) } };
  const saved = id.data
    ? (await withoutQueryValues(updateCompany(id.data, parsed.data, undefined, custom.values))) && id.data
    : await withoutQueryValues(createCompany(user.id, parsed.data, undefined, custom.values));
  if (!saved) return { error: "not_found" };
  revalidatePath("/(app)", "layout");
  return { ok: true, id: saved, name: parsed.data.name };
}

export async function deleteCompanyAction(companyId: string) {
  await requireMember();
  const id = z.uuid().safeParse(companyId);
  // No revalidatePath: it would re-render this (now missing) company's page before the client leaves it.
  const purged: Subject[] = [];
  if (!id.success || !(await withoutQueryValues(deleteCompany(id.data, purged)))) return { ok: false, error: "not_found" };
  await queueAnalyses(purged);
  return { ok: true };
}
