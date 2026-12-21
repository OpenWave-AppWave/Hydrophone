import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { getCompany } from "@/lib/companies";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { CompanyForm } from "../../company-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("companies"))("edit") };
}

export default async function EditCompanyPage({ params }: PageProps<"/companies/[id]/edit">) {
  await requireMember();
  const id = z.uuid().safeParse((await params).id);
  const [found, fields, locale, t] = await Promise.all([id.success ? withoutQueryValues(getCompany(id.data)) : null, activeFields("company"), getLocale(), getTranslations("companies")]);
  if (!found) notFound();
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("editTitle", { name: found.name })} />
      <section aria-label={t("edit")} className="surface-panel max-w-3xl rounded-lg p-5">
        <CompanyForm companyId={found.id} initial={found} fields={fields} custom={customFormValues(fields, found.custom, locale === "pl" ? "," : ".")} />
      </section>
    </div>
  );
}
