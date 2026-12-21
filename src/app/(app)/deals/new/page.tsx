import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { defaultStage } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { DealForm } from "../deal-form";
import { dealFormOptions } from "../options";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("deals"))("add") };
}

const prefill = z.uuid().catch("");

/** `?company=` and `?person=` prefill the links (from a company or person page), `?pipeline=` the pipeline (from its board). */
export default async function NewDealPage({ searchParams }: PageProps<"/deals/new">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const [{ company, person, ...options }, fields, stage, t] = await Promise.all([
    withoutQueryValues(dealFormOptions({ companyId: prefill.parse(params.company) || null, personId: prefill.parse(params.person) || null })),
    activeFields("deal"),
    withoutQueryValues(defaultStage(prefill.parse(params.pipeline))),
    getTranslations("deals"),
  ]);
  // Without `?company=` the person's company is picked.
  const picked = company ?? (person?.companyId ? { id: person.companyId, name: person.companyName ?? "" } : null);
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("add")} />
      <section aria-label={t("add")} className="surface-panel max-w-3xl rounded-lg p-5">
        <DealForm
          dealId={null}
          initial={{
            title: "",
            amountMinor: null,
            currency: "PLN",
            pipelineId: stage.pipelineId,
            stageId: stage.id,
            ownerId: user.id,
            companyId: picked?.id ?? null,
            personId: person?.id ?? null,
            expectedClose: null,
            lostReason: null,
          }}
          {...options}
          company={picked}
          person={person}
          fields={fields}
          custom={{}}
        />
      </section>
    </div>
  );
}
