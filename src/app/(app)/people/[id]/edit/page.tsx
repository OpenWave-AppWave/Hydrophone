import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { companyOptions } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { getPerson } from "@/lib/people";
import { requireMember } from "@/lib/session";
import { PersonForm } from "../../person-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("people"))("edit") };
}

export default async function EditPersonPage({ params }: PageProps<"/people/[id]/edit">) {
  await requireMember();
  const id = z.uuid().safeParse((await params).id);
  const [found, companies, fields, locale, t] = await Promise.all([
    id.success ? withoutQueryValues(getPerson(id.data)) : null,
    companyOptions(),
    activeFields("person"),
    getLocale(),
    getTranslations("people"),
  ]);
  if (!found) notFound();
  const name = fullName(found);
  return (
    <div className="grid gap-6">
      <PageHeader title={t("editTitle", { name })} />
      <section aria-label={t("edit")} className="glass-dense max-w-3xl rounded-lg p-5">
        <PersonForm personId={found.id} initial={found} companies={companies} fields={fields} custom={customFormValues(fields, found.custom, locale === "pl" ? "," : ".")} />
      </section>
    </div>
  );
}
