"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { CustomFields } from "@/components/custom-fields";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CustomFieldDef } from "@/lib/crm-constants";
import { MAX, nip as nipInput } from "@/lib/crm-input";
import { runLong } from "@/lib/run-long";
import type { SimilarCompany } from "@/lib/lead-company";
import { type CompanyFormState, type NipLookup, saveCompanyAction } from "./actions";
import { RegistryFacts, useSourceNames } from "./registry-facts";

type Values = { name: string; website: string | null; phone: string | null; city: string | null; nip?: string | null; description?: string | null; descriptionSources?: unknown };
const LIMITS = { name: MAX.name, website: MAX.website, phone: MAX.phone, city: MAX.city, nip: MAX.nip };
/** 018: the form at a lead: what it starts with, what gets the company, and companies this may be already. */
export type LeadForm = { subject: string; name: string; website: string; similar: SimilarCompany[]; onLink: (company: SimilarCompany) => void; onDone: () => void };
type NipProblem = { error: string; owner?: { id: string; name: string } };

export function CompanyForm({ companyId, initial, fields, custom, lead }: { lead?: LeadForm; companyId: string | null; initial?: Values & { updatedAt: Date }; fields: CustomFieldDef[]; custom: Record<string, string> }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const sourceNames = useSourceNames();
  const formRef = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<CompanyFormState>({});
  const [lookup, setLookup] = useState<{ result: NipLookup; filled: boolean }>();
  const [problem, setProblem] = useState<NipProblem>();
  const [pending, startTransition] = useTransition();
  const [fetching, startFetch] = useTransition();
  const field = (name: keyof typeof LIMITS, type = "text", extra: { required?: boolean; help?: string; inputMode?: "url" | "numeric" } = {}) => (
    <Field
      id={`company-${name}`}
      name={name}
      type={type}
      label={t(`companies.fields.${name}`)}
      defaultValue={initial?.[name] ?? (name === "name" || name === "website" ? lead?.[name] : undefined) ?? ""}
      maxLength={LIMITS[name]}
      autoComplete="off"
      error={state.errors?.[name] && t(`errors.${state.errors[name]}`, { max: LIMITS[name] })}
      className="max-md:h-11"
      {...extra}
    />
  );
  // A NIP problem from the save (field error) or from the fetch.
  const nipProblem: NipProblem | undefined = state.errors?.nip ? { error: state.errors.nip, owner: state.owner } : problem;

  const similar = lead ? [...new Map([...(nipProblem?.owner ? [nipProblem.owner] : []), ...(state.similar ?? lead.similar)].map((c) => [c.id, c])).values()] : [];

  /** "Fetch from registries" (FR-006): checked here first, so an invalid NIP never reaches a registry (SC-002). */
  function fetchRegistries() {
    const form = formRef.current!;
    const input = form.elements.namedItem("nip") as HTMLInputElement;
    const local = nipInput.safeParse(input.value);
    setState(({ errors, ...rest }) => ({ ...rest, errors: errors && Object.fromEntries(Object.entries(errors).filter(([key]) => key !== "nip")) }));
    setLookup(undefined);
    if (!local.success || !local.data) {
      setProblem({ error: "nip_invalid" });
      return input.focus();
    }
    const nip = local.data;
    startFetch(async () => {
      const result = await runLong("lookupNip", { nip, companyId });
      if (!result.ok) return setProblem({ error: result.error, owner: "owner" in result ? result.owner : undefined });
      setProblem(undefined);
      input.value = nip;
      let filled = false;
      // Only empty fields: what the member typed stays (FR-005).
      for (const [name, value] of [["name", result.facts.legalName], ["city", result.facts.city], ["website", result.facts.website]] as const) {
        const target = form.elements.namedItem(name) as HTMLInputElement;
        if (value && !target.value.trim()) {
          target.value = value;
          filled = true;
        }
      }
      setLookup({ result, filled });
    });
  }

  return (
    <form
      method="post"
      ref={formRef}
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await saveCompanyAction(companyId, form);
          setProblem(undefined);
          setState(result);
          if (result.similar) document.getElementById("company-similar")?.focus();
          if (result.errors) document.getElementById(`company-${Object.keys(result.errors)[0]}`)?.focus();
          if (!result.ok || !result.id) return;
          toast({ title: companyId ? t("companies.saved") : t(lead ? "companies.lead.created" : "companies.created", { name: result.name ?? "" }) });
          if (lead) return lead.onDone();
          router.push(`/companies/${result.id}`);
        });
      }}
    >
      {/* As it was loaded: saving refuses if someone changed the record meanwhile. */}
      <input type="hidden" name="version" value={initial?.updatedAt?.toISOString() ?? ""} />
      {lead && (
        <>
          <input type="hidden" name="for" value={lead.subject} />
          {/* Saving goes on past these: the member has seen them. */}
          <input type="hidden" name="shown" value={similar.map((c) => c.id).join()} />
          {similar.length > 0 && (
            <section id="company-similar" tabIndex={-1} aria-labelledby="company-similar-title" className="grid gap-3 rounded-md border border-border p-4 outline-none">
              <h3 id="company-similar-title" className="text-sm font-medium">
                {t("companies.lead.similar")}
              </h3>
              <ul className="grid gap-2">
                {similar.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="min-w-0 text-sm [overflow-wrap:anywhere]">{c.name}</span>
                    <Button type="button" variant="secondary" disabled={pending} onClick={() => lead.onLink(c)} aria-label={t("companies.lead.linkNamed", { name: c.name })} className="max-md:h-11">
                      {t("companies.lead.link")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
      <div className="grid gap-2">
        <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field
            id="company-nip"
            name="nip"
            label={t("companies.fields.nip")}
            help={t("companies.fields.nipHelp")}
            defaultValue={initial?.nip ?? ""}
            maxLength={MAX.nip}
            inputMode="numeric"
            autoComplete="off"
            error={nipProblem && (nipProblem.error === "nip_invalid" || nipProblem.error === "nip_taken") ? t(`errors.${nipProblem.error}`) : undefined}
            onChange={() => setLookup(undefined)}
            className="max-md:h-11"
          />
          <Button type="button" variant="secondary" pending={fetching} onClick={fetchRegistries} className="max-md:h-11 sm:mt-[1.875rem]">
            {t("companies.registry.fetch")}
          </Button>
        </div>
        {nipProblem?.owner && !lead && (
          <Link href={`/companies/${nipProblem.owner.id}`} className="inline-flex items-center justify-self-start text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
            {t("companies.registry.open", { name: nipProblem.owner.name })}
          </Link>
        )}
        {nipProblem && !["nip_invalid", "nip_taken"].includes(nipProblem.error) && <FormMessage error={t(`errors.${nipProblem.error as "registry_limit"}`)} />}
        {lookup && (
          <section aria-labelledby="registry-preview-title" className="grid gap-3 rounded-md border border-border p-4">
            <h3 id="registry-preview-title" className="text-sm font-medium">
              {t("companies.registry.preview")}
            </h3>
            <RegistryFacts facts={lookup.result.facts} />
            <p role="status" className="grid gap-0.5 text-xs text-text-secondary">
              <span>{t("companies.registry.found", { sources: sourceNames(lookup.result.answered) })}</span>
              {lookup.result.failed.length > 0 && <span>{t("companies.registry.failed", { sources: sourceNames(lookup.result.failed) })}</span>}
              {lookup.filled && <span>{t("companies.registry.prefilled")}</span>}
            </p>
          </section>
        )}
        <input type="hidden" name="registry" value={lookup?.result.token ?? ""} />
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        {field("name", "text", { required: true })}
        {/* type=text: the browser's url check would refuse "acme.pl", which is saved as https://acme.pl. */}
        {field("website", "text", { help: t("companies.fields.websiteHelp"), inputMode: "url" })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {field("phone", "tel")}
        {field("city")}
      </div>
      <Textarea
        id="company-description"
        name="description"
        label={t("companies.fields.description")}
        help={initial?.descriptionSources ? t("companies.fields.descriptionHelp") : undefined}
        defaultValue={initial?.description ?? ""}
        maxLength={MAX.description}
        rows={4}
        error={state.errors?.description && t(`errors.${state.errors.description}`, { max: MAX.description })}
      />
      <CustomFields prefix="company" fields={fields} values={custom} errors={state.errors} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending} className="max-md:h-11">
          {companyId ? t("companies.saveChanges") : t(state.similar ? "companies.lead.anyway" : "companies.add")}
        </Button>
        {lead ? (
          <Button type="button" variant="ghost" disabled={pending} onClick={lead.onDone} className="max-md:h-11">
            {t("common.cancel")}
          </Button>
        ) : (
        <Link href={companyId ? `/companies/${companyId}` : "/companies"} className={buttonVariants({ variant: "ghost", className: "max-md:h-11" })}>
          {t("common.cancel")}
        </Link>
        )}
      </div>
    </form>
  );
}
