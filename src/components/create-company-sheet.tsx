"use client";

import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { linkCompanyAction } from "@/app/(app)/companies/actions";
import { CompanyForm, type LeadForm } from "@/app/(app)/companies/company-form";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import type { CustomFieldDef } from "@/lib/crm-constants";
import type { LeadSubject, SimilarCompany } from "@/lib/lead-company";

function useLink(subject: LeadSubject) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const link = (company: SimilarCompany, done?: () => void) =>
    startTransition(async () => {
      const result = await linkCompanyAction(subject, company.id);
      if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error}`) });
      toast({ title: t("companies.lead.linked", { name: company.name }) });
      done?.();
    });
  return { link, pending };
}

export function LinkCompanyButton({ subject, company }: { subject: LeadSubject; company: SimilarCompany }) {
  const t = useTranslations("companies.lead");
  const { link, pending } = useLink(subject);
  return (
    <Button type="button" variant="secondary" size="sm" pending={pending} onClick={() => link(company)} className="h-auto min-h-8 max-w-full whitespace-normal max-md:min-h-11">
      {t("linkContact", { name: company.name })}
    </Button>
  );
}

/** The company form in a sheet beside the lead; closing it drops what was typed. */
export function CreateCompanySheet({ subject, fields, lead }: { subject: LeadSubject; fields: CustomFieldDef[]; lead: Pick<LeadForm, "name" | "website" | "similar"> & { /** What gets the company. */ links: string } }) {
  const t = useTranslations("companies.lead");
  const [open, setOpen] = useState(false);
  const { link } = useLink(subject);
  const close = () => setOpen(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button type="button" variant="secondary" size="sm" className="max-md:h-11">
          <Plus aria-hidden="true" />
          {t("create")}
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-xl">
        <SheetHeader className="p-6 pb-2">
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{lead.links}</SheetDescription>
        </SheetHeader>
        <div className="p-6 pt-4">
          <CompanyForm companyId={null} fields={fields} custom={{}} lead={{ ...lead, subject: `${subject.type}:${subject.id}`, onLink: (company) => link(company, close), onDone: close }} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
