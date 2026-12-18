import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { companyOptions } from "@/lib/companies";
import { activeFields } from "@/lib/custom-fields";
import { requireMember } from "@/lib/session";
import { PersonForm } from "../person-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("people"))("add") };
}

export default async function NewPersonPage() {
  await requireMember();
  const [companies, fields, t] = await Promise.all([companyOptions(), activeFields("person"), getTranslations("people")]);
  return (
    <div className="grid gap-6">
      <PageHeader title={t("add")} />
      <section aria-label={t("add")} className="glass-dense max-w-3xl rounded-lg p-5">
        <PersonForm personId={null} companies={companies} fields={fields} custom={{}} />
      </section>
    </div>
  );
}
