"use server";

import { getLocale } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { RegistrySource } from "@/db/schema";
import { addNip, companyNip, createCompany, deleteCompany, nipOwner, nipTaken, updateCompany, writeRegistry } from "@/lib/companies";
import { companyInput, nip as nipInput, parseForm } from "@/lib/crm-input";
import { activeFields, currentCustom, parseCustom } from "@/lib/custom-fields";
import { db, withoutQueryValues } from "@/lib/db";
import { forgetLogo, setLogo } from "@/lib/logo/store";
import { queueAnalyses, queueLogos, type Subject } from "@/lib/queue";
import { allow } from "@/lib/rate-limit";
import { type Facts, lookupRegistries, openFacts, refreshRegistry, sealFacts } from "@/lib/registry/lookup";
import { confirmResearch, dismissResearch, startResearch, type WebState } from "@/lib/research/apply";
import { gusKey } from "@/lib/research/settings";
import { type LeadSubject, linkCompany, LinkRefused, lockLeadCompanies, type SimilarCompany, similarCompanies } from "@/lib/lead-company";
import { saveForm } from "@/lib/inline-edit";
import { sameSession, type Tx } from "@/lib/team";
import { requireMember } from "@/lib/session";

/** What "Fetch from registries" found, with the sealed token for the save. */
export type NipLookup = { ok: true; facts: Facts; answered: RegistrySource[]; failed: RegistrySource[]; limit: boolean; token: string };
/** What "Research company" did: the registries (null without a NIP) and the web part. */
export type RegistryOutcome = { answered: RegistrySource[]; failed: RegistrySource[]; limit: boolean; found: boolean };
export type ResearchOutcome = { ok: true; registry: RegistryOutcome | null; web: WebState };
export type CompanyFormState = { ok?: boolean; id?: string; name?: string; error?: string; errors?: Record<string, string>; owner?: { id: string; name: string }; /** Companies this may be already: nothing was saved. */ similar?: SimilarCompany[] };

const leadInput = z.object({ type: z.enum(["person", "deal"]), id: z.uuid() });

/**
 * Creates a company (`companyId` null) or saves its changes. A `registry` token from "Fetch from registries" stores the
 * facts it sealed when it is genuine, fresh and for the saved NIP (FR-006, SR-015); otherwise it is ignored. 018: a new
 * company with `for` ("person:<id>", "deal:<id>") is linked to that lead in the same transaction; one we may have already
 * is named first, unless it was (`shown`: their ids).
 */
export async function saveCompanyAction(companyId: string | null, form: FormData): Promise<CompanyFormState> {
  const { user } = await requireMember();
  const id = z.uuid().nullable().safeParse(companyId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(companyInput, form);
  const custom = parseCustom(await activeFields("company"), form, id.data ? await currentCustom("company", id.data) : {});
  if (!parsed.ok || !custom.ok) return { errors: { ...(parsed.ok ? {} : parsed.errors), ...(custom.ok ? {} : custom.errors) } };
  const [type, leadId] = id.data ? [] : String(form.get("for") ?? "").split(":");
  const lead = type ? leadInput.safeParse({ type, id: leadId }).data : undefined;
  if (type && !lead) return { error: "not_found" };
  const shown = String(form.get("shown") ?? "").split(",");
  const sealed = openFacts(String(form.get("registry") ?? ""), parsed.data.nip);
  // The unique index decides a NIP clash (two saves at once cannot slip past a check); read before the error loses its code.
  const save = async (tx: Tx) => {
    if (lead) {
      await lockLeadCompanies(tx);
      const similar = await similarCompanies(parsed.data.website, parsed.data.name, tx);
      if (similar.some((c) => !shown.includes(c.id))) return { ok: false, error: "similar", similar } as const;
    }
    const done = id.data ? (await updateCompany(id.data, parsed.data, tx, custom.values)) && id.data : await createCompany(user.id, parsed.data, tx, custom.values);
    if (!done) return { ok: false, error: "not_found" } as const;
    if (sealed && parsed.data.nip) await writeRegistry(tx, done, parsed.data.nip, sealed, sealed.at);
    if (lead) await linkCompany(tx, user.id, lead, done);
    return { ok: true, id: done } as const;
  };
  const saved = await withoutQueryValues(
    (id.data ? saveForm(user.id, "company", id.data, form.get("version"), save) : db.transaction(save)).catch(async (error: unknown) => ({ ok: false as const, ...(error instanceof LinkRefused ? ({ error: "lead_changed" } as const) : await nipTaken(error, parsed.data.nip)) })),
  );
  if (!saved.ok && "similar" in saved) return { similar: saved.similar };
  if (!saved.ok) return saved.error === "nip_taken" ? { errors: { nip: "nip_taken" }, owner: saved.owner } : { error: saved.error };
  if (parsed.data.website) await queueLogos();
  revalidatePath("/(app)", "layout");
  return { ok: true, id: saved.id, name: parsed.data.name };
}

/** 018: links a company we have to the lead, as creating one does. */
export async function linkCompanyAction(subject: LeadSubject, companyId: string) {
  const { user } = await requireMember();
  const input = z.object({ lead: leadInput, companyId: z.uuid() }).safeParse({ lead: subject, companyId });
  if (!input.success) return { ok: false, error: "not_found" } as const;
  try {
    await withoutQueryValues(db.transaction((tx) => linkCompany(tx, user.id, input.data.lead, input.data.companyId)));
  } catch (error) {
    if (error instanceof LinkRefused) return { ok: false, error: "lead_changed" } as const;
    throw error;
  }
  revalidatePath("/(app)", "layout");
  return { ok: true } as const;
}

const logoChange = async (companyId: unknown, change: (id: string) => ReturnType<typeof setLogo>) => {
  const { user } = await requireMember();
  if (!allow(`logo:${user.id}`, 30, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const id = z.uuid().safeParse(companyId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(change(id.data));
  if (result.ok) revalidatePath("/(app)", "layout");
  return result;
};

/** 018: a member's own logo for the company (FR-011). */
export async function uploadLogoAction(companyId: string, form: FormData) {
  return logoChange(companyId, async (id) => {
    const file = form.get("logo");
    return file instanceof File ? setLogo(id, Buffer.from(await file.arrayBuffer())) : { ok: false, error: "logo_unsupported" };
  });
}

export async function removeLogoAction(companyId: string) {
  return logoChange(companyId, (id) => setLogo(id, null));
}

/** The website's logo again, kept up to date from now on. */
export async function refetchLogoAction(companyId: string) {
  return logoChange(companyId, async (id) => {
    await forgetLogo(id);
    await queueLogos();
    return { ok: true };
  });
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

// 013: one bucket for every registry and research call of a member (SR-001).
const researchAllowed = (memberId: string) => allow(`research:${memberId}`, 10, 60_000);
const validNip = nipInput.refine((value): value is string => value !== null, "nip_invalid");
const lookupInput = z.object({ nip: validNip, companyId: z.uuid().nullish() });

/**
 * "Fetch from registries" on the form (FR-006): asks the registries and returns what they know with a sealed token
 * for the save. Writes nothing. `companyId`: the company being edited (its own NIP is not a duplicate).
 */
export async function lookupNipAction(input: z.input<typeof lookupInput>): Promise<NipLookup | { ok: false; error: string; owner?: { id: string; name: string }; failed?: RegistrySource[] }> {
  const { user } = await requireMember();
  if (!researchAllowed(user.id)) return { ok: false, error: "rate_limited" } as const;
  const parsed = lookupInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "nip_invalid" } as const;
  const { nip, companyId } = parsed.data;
  const owner = await withoutQueryValues(nipOwner(nip, companyId ?? undefined));
  if (owner) return { ok: false, error: "nip_taken", owner } as const;
  const result = await withoutQueryValues(lookupRegistries(nip, await gusKey()));
  if (!result.answered.length) return { ok: false, error: result.limit ? "registry_limit" : "registry_unavailable", failed: result.failed } as const;
  if (!result.found) return { ok: false, error: "registry_not_found", failed: result.failed } as const;
  return { ok: true, facts: result.facts, answered: result.answered, failed: result.failed, limit: result.limit, token: sealFacts(nip, result) };
}

// The facts themselves stay on the server: the page re-renders with them.
const outcomeOf = ({ answered, failed, limit, found }: RegistryOutcome): RegistryOutcome => ({ answered, failed, limit, found });
const researchInput = z.object({ companyId: z.uuid(), nip: validNip.optional() });

/**
 * "Research company" (FR-003, FR-007): the registries for the company's NIP (a NIP typed in the panel is saved first
 * when the company has none), then the web part when it can run. Returns what happened to each.
 */
export async function researchCompanyAction(input: z.input<typeof researchInput>): Promise<ResearchOutcome | { ok: false; error: string; owner?: { id: string; name: string } }> {
  const { user, session } = await requireMember();
  if (!researchAllowed(user.id)) return { ok: false, error: "rate_limited" } as const;
  const parsed = researchInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message === "nip_invalid" ? "nip_invalid" : "not_found" } as const;
  const { companyId } = parsed.data;
  let nip = await withoutQueryValues(companyNip(companyId));
  if (nip === undefined) return { ok: false, error: "not_found" } as const;
  if (!nip && parsed.data.nip) {
    const added = await withoutQueryValues(addNip(companyId, parsed.data.nip).catch((error: unknown) => nipTaken(error, parsed.data.nip)));
    if (typeof added === "object") return { ok: false, ...added };
    // Someone added a NIP (or deleted the company) since the page was shown.
    if (!added) return { ok: false, error: "changed" } as const;
    nip = parsed.data.nip;
  }
  const registry = nip ? await withoutQueryValues(refreshRegistry(companyId, nip, sameSession(user, session))) : null;
  const web = await withoutQueryValues(startResearch(companyId, user.id, (await getLocale()) === "en" ? "en" : "pl", sameSession(user, session)));
  revalidatePath(`/companies/${companyId}`);
  return { ok: true, registry: registry && outcomeOf(registry), web };
}

const confirmInput = z.object({ researchId: z.uuid(), description: z.string().max(10_000), includeNip: z.boolean() });

/** Confirms a web research proposal (FR-009); a confirmed NIP gets the registry facts at once. */
export async function confirmResearchAction(input: z.input<typeof confirmInput>) {
  const { user, session } = await requireMember();
  if (!researchAllowed(user.id)) return { ok: false, error: "rate_limited" } as const;
  const parsed = confirmInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  const { researchId, ...values } = parsed.data;
  const result = await withoutQueryValues(confirmResearch(researchId, values, user.id, sameSession(user, session)));
  if (!result.ok) return result;
  const registry = result.nip ? await withoutQueryValues(refreshRegistry(result.companyId, result.nip, sameSession(user, session))) : null;
  revalidatePath(`/companies/${result.companyId}`);
  return { ok: true, registry: registry && outcomeOf(registry) } as const;
}

export async function dismissResearchAction(researchId: string) {
  const { user } = await requireMember();
  if (!researchAllowed(user.id)) return { ok: false, error: "rate_limited" } as const;
  const id = z.uuid().safeParse(researchId);
  if (!id.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(dismissResearch(id.data, user.id));
  revalidatePath("/companies/[id]", "page");
  return result;
}
