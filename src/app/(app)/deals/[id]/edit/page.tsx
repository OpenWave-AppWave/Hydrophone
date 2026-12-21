import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { activeFields, customFormValues } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { getDeal } from "@/lib/deals";
import { requireMember } from "@/lib/session";
import { DealForm } from "../../deal-form";
import { dealFormOptions } from "../../options";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("deals"))("edit") };
}

export default async function EditDealPage({ params }: PageProps<"/deals/[id]/edit">) {
  await requireMember();
  const id = z.uuid().safeParse((await params).id);
  const [found, fields, locale, t] = await Promise.all([
    id.success ? withoutQueryValues(getDeal(id.data)) : null,
    activeFields("deal"),
    getLocale(),
    getTranslations("deals"),
  ]);
  if (!found) notFound();
  const options = await withoutQueryValues(dealFormOptions(found));
  // A deactivated owner stays selectable on their own deals only.
  const owners =
    found.ownerId && !options.owners.some((o) => o.id === found.ownerId)
      ? [...options.owners, { id: found.ownerId, name: t("deactivated", { name: found.ownerName ?? "" }) }]
      : options.owners;
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("editTitle", { name: found.title })} />
      <section aria-label={t("edit")} className="surface-panel max-w-3xl rounded-lg p-5">
        <DealForm dealId={found.id} initial={found} {...options} owners={owners} fields={fields} custom={customFormValues(fields, found.custom, locale === "pl" ? "," : ".")} />
      </section>
    </div>
  );
}
