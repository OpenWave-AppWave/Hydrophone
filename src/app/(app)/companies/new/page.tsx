import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { activeFields } from "@/lib/custom-fields";
import { requireMember } from "@/lib/session";
import { CompanyForm } from "../company-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("companies"))("add") };
}

export default async function NewCompanyPage() {
  await requireMember();
  const [fields, t] = await Promise.all([activeFields("company"), getTranslations("companies")]);
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("add")} />
      <section aria-label={t("add")} className="surface-panel max-w-3xl rounded-lg p-5">
        <CompanyForm companyId={null} fields={fields} custom={{}} />
      </section>
    </div>
  );
}
