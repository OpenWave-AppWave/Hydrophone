"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CustomFields } from "@/components/custom-fields";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { RecordCombobox } from "@/components/record-combobox";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { CustomFieldDef } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { type PersonFormState, savePersonAction } from "./actions";

type Values = { firstName: string; lastName: string | null; email: string | null; phone: string | null; title: string | null; companyId: string | null; companyName: string | null };
const LIMITS: Partial<Record<keyof Values, number>> = { firstName: MAX.name, lastName: MAX.name, email: MAX.email, phone: MAX.phone, title: MAX.title };

export function PersonForm({
  personId,
  initial,
  fields,
  custom,
}: {
  personId: string | null;
  initial?: Values & { updatedAt: Date };
  fields: CustomFieldDef[];
  custom: Record<string, string>;
}) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState<PersonFormState>({});
  const [pending, startTransition] = useTransition();
  const [companyId, setCompanyId] = useState(initial?.companyId ?? "");
  const error = (field: keyof Values) =>
    field === "email" && state.existing ? t("people.emailTaken", { name: state.existing.name }) : state.errors?.[field] && t(`errors.${state.errors[field]}`, { max: LIMITS[field] ?? "" });
  const text = (field: Exclude<keyof Values, "companyId">, type = "text", extra: { required?: boolean; autoComplete?: string } = {}) => (
    <Field
      id={`person-${field}`}
      name={field}
      type={type}
      label={t(`people.fields.${field}`)}
      defaultValue={initial?.[field] ?? ""}
      maxLength={LIMITS[field]}
      error={error(field) || undefined}
      className="max-md:h-11"
      {...extra}
    />
  );

  return (
    <form
      method="post"
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await savePersonAction(personId, form);
          setState(result);
          if (result.errors) document.getElementById(`person-${Object.keys(result.errors)[0]}`)?.focus();
          if (!result.ok || !result.id) return;
          toast({ title: personId ? t("people.saved") : t("people.created", { name: result.name ?? "" }) });
          router.push(`/people/${result.id}`);
        });
      }}
    >
      {/* As it was loaded: saving refuses if someone changed the record meanwhile. */}
      <input type="hidden" name="version" value={initial?.updatedAt?.toISOString() ?? ""} />
      <div className="grid gap-4 sm:grid-cols-2">
        {text("firstName", "text", { required: true, autoComplete: "off" })}
        {text("lastName", "text", { autoComplete: "off" })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-1.5">
          {text("email", "email", { autoComplete: "off" })}
          {state.existing && (
            <Link href={`/people/${state.existing.id}`} className="text-xs font-medium text-brand-ink underline underline-offset-2">
              {t("people.openExisting", { name: state.existing.name })}
            </Link>
          )}
        </div>
        {text("phone", "tel", { autoComplete: "off" })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {text("title")}
        <div className="grid gap-1.5">
          <Label htmlFor="person-companyId">{t("people.fields.company")}</Label>
          <input type="hidden" name="companyId" value={companyId} />
          <RecordCombobox
            id="person-companyId"
            name={t("people.fields.company")}
            types={["company"]}
            value={companyId}
            valueLabel={initial?.companyId === companyId ? (initial.companyName ?? undefined) : undefined}
            empty={t("people.fields.noCompany")}
            invalid={!!state.errors?.companyId}
            describedBy={state.errors?.companyId ? "person-companyId-error" : undefined}
            onChange={(value) => setCompanyId(value)}
          />
          {state.errors?.companyId && (
            <p id="person-companyId-error" className="text-xs text-destructive">
              {error("companyId")}
            </p>
          )}
        </div>
      </div>
      <CustomFields prefix="person" fields={fields} values={custom} errors={state.errors} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending} className="max-md:h-11">
          {personId ? t("people.saveChanges") : t("people.add")}
        </Button>
        <Link href={personId ? `/people/${personId}` : "/people"} className={buttonVariants({ variant: "ghost", className: "max-md:h-11" })}>
          {t("common.cancel")}
        </Link>
      </div>
    </form>
  );
}
