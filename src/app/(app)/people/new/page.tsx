import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { activeFields } from "@/lib/custom-fields";
import { requireMember } from "@/lib/session";
import { PersonForm } from "../person-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("people"))("add") };
}

export default async function NewPersonPage() {
  await requireMember();
  const [fields, t] = await Promise.all([activeFields("person"), getTranslations("people")]);
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("add")} />
      <section aria-label={t("add")} className="surface-panel max-w-3xl rounded-lg p-5">
        <PersonForm personId={null} fields={fields} custom={{}} />
      </section>
    </div>
  );
}
