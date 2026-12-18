"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CustomFields } from "@/components/custom-fields";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button, buttonVariants } from "@/components/ui/button";
import type { CustomFieldDef } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { type CompanyFormState, saveCompanyAction } from "./actions";

type Values = { name: string; website: string | null; phone: string | null; city: string | null };
const LIMITS = { name: MAX.name, website: MAX.website, phone: MAX.phone, city: MAX.city };

export function CompanyForm({ companyId, initial, fields, custom }: { companyId: string | null; initial?: Values; fields: CustomFieldDef[]; custom: Record<string, string> }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [state, setState] = useState<CompanyFormState>({});
  const [pending, startTransition] = useTransition();
  const field = (name: keyof Values, type = "text", extra: { required?: boolean; help?: string; inputMode?: "url" } = {}) => (
    <Field
      id={`company-${name}`}
      name={name}
      type={type}
      label={t(`companies.fields.${name}`)}
      defaultValue={initial?.[name] ?? ""}
      maxLength={LIMITS[name]}
      autoComplete="off"
      error={state.errors?.[name] && t(`errors.${state.errors[name]}`, { max: LIMITS[name] })}
      className="max-md:h-11"
      {...extra}
    />
  );

  return (
    <form
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(async () => {
          const result = await saveCompanyAction(companyId, form);
          setState(result);
          if (result.errors) document.getElementById(`company-${Object.keys(result.errors)[0]}`)?.focus();
          if (!result.ok || !result.id) return;
          toast({ title: companyId ? t("companies.saved") : t("companies.created", { name: result.name ?? "" }) });
          router.push(`/companies/${result.id}`);
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {field("name", "text", { required: true })}
        {/* type=text: the browser's url check would refuse "acme.pl", which is saved as https://acme.pl. */}
        {field("website", "text", { help: t("companies.fields.websiteHelp"), inputMode: "url" })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {field("phone", "tel")}
        {field("city")}
      </div>
      <CustomFields prefix="company" fields={fields} values={custom} errors={state.errors} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" pending={pending} className="max-md:h-11">
          {companyId ? t("companies.saveChanges") : t("companies.add")}
        </Button>
        <Link href={companyId ? `/companies/${companyId}` : "/companies"} className={buttonVariants({ variant: "ghost", className: "max-md:h-11" })}>
          {t("common.cancel")}
        </Link>
      </div>
    </form>
  );
}
