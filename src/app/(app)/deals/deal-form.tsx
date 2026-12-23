"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ComponentProps, type ReactNode, useState, useTransition } from "react";
import { CustomFields } from "@/components/custom-fields";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { RecordCombobox } from "@/components/record-combobox";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { CURRENCIES, type CustomFieldDef, type StageOption } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { amountInput } from "@/lib/money";
import { type DealFormState, saveDealAction, searchDealPeopleAction } from "./actions";

export type DealValues = {
  title: string;
  amountMinor: number | null;
  currency: string;
  pipelineId: string;
  stageId: string;
  ownerId: string | null;
  companyId: string | null;
  personId: string | null;
  expectedClose: string | null;
  lostReason: string | null;
  updatedAt?: Date;
};
type Option = { id: string; name: string };

export function DealForm({
  dealId,
  initial,
  company,
  person,
  owners,
  pipelines,
  fields,
  custom,
}: {
  dealId: string | null;
  initial: DealValues;
  /** The picked company and person by name; others are searched as the member types. */
  company: Option | null;
  person: (Option & { companyId: string | null; companyName: string | null }) | null;
  owners: Option[];
  pipelines: (Option & { stages: StageOption[] })[];
  fields: CustomFieldDef[];
  custom: Record<string, string>;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState<DealFormState>({});
  const [pending, startTransition] = useTransition();
  const [companyId, setCompanyId] = useState(initial.companyId ?? "");
  const [personId, setPersonId] = useState(initial.personId ?? "");
  const [companyLabel, setCompanyLabel] = useState(company?.name);
  // The company of each person the search found (and the initial one): picking another company drops a person who does
  // not work there, picking a person first fills in their company.
  const [companyOf] = useState(() => new Map<string, Option | null>(person ? [[person.id, person.companyId ? { id: person.companyId, name: person.companyName ?? "" } : null]] : []));
  // FR-007: another pipeline clears the stage, and a stage is required to save.
  const [pipelineId, setPipelineId] = useState(initial.pipelineId);
  const [stageId, setStageId] = useState(initial.stageId);
  const stages = pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  const kind = stages.find((s) => s.id === stageId)?.kind;
  const error = (field: string) => state.errors?.[field] && t(`errors.${state.errors[field]}`, { max: field === "lostReason" ? MAX.lostReason : MAX.title });
  const select = (field: string, label: string, props: Omit<ComponentProps<typeof Select>, "name" | "id">, help?: string) => labelled(field, label, help, (id, describedBy) => (
    <Select id={id} name={field} invalid={Boolean(error(field))} aria-describedby={describedBy} className="w-full max-md:h-11" {...props} />
  ));
  const labelled = (field: string, label: string, help: string | undefined, control: (id: string, describedBy: string | undefined) => ReactNode) => {
    const id = `deal-${field}`;
    const describedBy = [help && `${id}-help`, error(field) && `${id}-error`].filter(Boolean).join(" ") || undefined;
    return (
      <div className="grid content-start gap-1.5">
        <Label htmlFor={id}>{label}</Label>
        {control(id, describedBy)}
        {help && (
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {help}
          </p>
        )}
        {error(field) && (
          <p id={`${id}-error`} className="text-xs text-destructive">
            {error(field)}
          </p>
        )}
      </div>
    );
  };

  return (
    <form
      method="post"
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await saveDealAction(dealId, form);
          setState(result);
          // A stage archived meanwhile: fresh stage options.
          if (result.errors?.stageId === "stage_missing") router.refresh();
          if (result.errors) document.getElementById(`deal-${Object.keys(result.errors)[0]}`)?.focus();
          if (!result.ok || !result.id) return;
          toast({ title: dealId ? t("deals.saved") : t("deals.created", { name: result.name ?? "" }) });
          router.push(`/deals/${result.id}`);
        });
      }}
    >
      {/* As it was loaded: saving refuses if someone changed the record meanwhile. */}
      <input type="hidden" name="version" value={initial.updatedAt?.toISOString() ?? ""} />
      {/* The stage the form was opened with: saving refuses if someone moved the deal meanwhile. */}
      <input type="hidden" name="loadedStageId" value={initial.stageId} />
      <Field id="deal-title" name="title" label={t("deals.fields.title")} defaultValue={initial.title} maxLength={MAX.title} required autoComplete="off" error={error("title") || undefined} className="max-md:h-11" />
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
        <Field
          id="deal-amount"
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          label={t("deals.fields.amount")}
          help={t("deals.fields.amountHelp")}
          defaultValue={amountInput(initial.amountMinor, locale === "pl" ? "," : ".")}
          maxLength={20}
          error={error("amount") || undefined}
          className="tabular-nums max-md:h-11"
        />
        {select(
          "currency",
          t("deals.fields.currency"),
          { defaultValue: initial.currency, options: CURRENCIES.map((c) => ({ value: c, label: c })) },
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {select("pipelineId", t("deals.fields.pipeline"), {
          value: pipelineId,
          onValueChange: (next) => {
            setPipelineId(next);
            setStageId(next === initial.pipelineId ? initial.stageId : "");
          },
          options: pipelines.map((p) => ({ value: p.id, label: p.name })),
        })}
        {select("stageId", t("deals.fields.stage"), {
          value: stageId,
          required: true,
          onValueChange: setStageId,
          placeholder: t("deals.fields.chooseStage"),
          options: stages.map((s) => ({ value: s.id, label: s.name })),
        })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {select("ownerId", t("deals.fields.owner"), {
          defaultValue: initial.ownerId ?? "",
          options: [{ value: "", label: t("deals.fields.noOwner") }, ...owners.map((o) => ({ value: o.id, label: o.name }))],
        })}
      </div>
      {kind === "lost" && (
        <Textarea
          id="deal-lostReason"
          name="lostReason"
          rows={2}
          maxLength={MAX.lostReason}
          label={t("deals.fields.lostReason")}
          help={t("deals.fields.lostReasonHelp", { max: MAX.lostReason })}
          defaultValue={initial.lostReason ?? ""}
          error={error("lostReason") || undefined}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {labelled("companyId", t("deals.fields.company"), undefined, (id, describedBy) => (
          <>
            <input type="hidden" name="companyId" value={companyId} />
            <RecordCombobox
              id={id}
              name={t("deals.fields.company")}
              types={["company"]}
              value={companyId}
              valueLabel={companyLabel}
              empty={t("deals.fields.noCompany")}
              invalid={!!error("companyId")}
              describedBy={describedBy}
              onChange={(value, label) => {
                setCompanyId(value);
                setCompanyLabel(label);
                if (value && companyOf.get(personId)?.id !== value) setPersonId("");
              }}
            />
          </>
        ))}
        {labelled("personId", t("deals.fields.person"), companyId ? t("deals.fields.personHelp") : undefined, (id, describedBy) => (
          <>
            <input type="hidden" name="personId" value={personId} />
            {/* A picked company narrows the people to its own. */}
            <RecordCombobox
              id={id}
              name={t("deals.fields.person")}
              types={["person"]}
              value={personId}
              valueLabel={person?.id === personId ? person.name : undefined}
              empty={t("deals.fields.noPerson")}
              searcher={async (q) =>
                (await searchDealPeopleAction(companyId || null, q)).map((p) => {
                  companyOf.set(p.id, p.companyId ? { id: p.companyId, name: p.companyName ?? "" } : null);
                  return { value: p.id, label: p.label };
                })
              }
              scope={companyId}
              invalid={!!error("personId")}
              describedBy={describedBy}
              onChange={(value) => {
                setPersonId(value);
                const of = companyOf.get(value);
                if (!companyId && of) {
                  setCompanyId(of.id);
                  setCompanyLabel(of.name);
                }
              }}
            />
          </>
        ))}
      </div>
      <DateField id="deal-expectedClose" name="expectedClose" label={t("deals.fields.expectedClose")} defaultValue={initial.expectedClose ?? ""} error={error("expectedClose") || undefined} className="w-full sm:w-48" />
      <CustomFields prefix="deal" fields={fields} values={custom} errors={state.errors} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending} className="max-md:h-11">
          {dealId ? t("deals.saveChanges") : t("deals.add")}
        </Button>
        <Link href={dealId ? `/deals/${dealId}` : "/deals"} className={buttonVariants({ variant: "ghost", className: "max-md:h-11" })}>
          {t("common.cancel")}
        </Link>
      </div>
    </form>
  );
}
