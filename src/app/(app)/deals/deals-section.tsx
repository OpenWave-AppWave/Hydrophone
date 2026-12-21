import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { withoutQueryValues } from "@/lib/db";
import { dealsFor } from "@/lib/deals";
import { activePipelines } from "@/lib/pipelines";
import { StageBadge, toneOf } from "./stage-badge";

/** A person's or company's deals, newest changes first, with "Add deal" prefilled for them. */
export async function DealsSection({ parent }: { parent: { personId: string } | { companyId: string } }) {
  const [deals, pipelines, t, format] = await Promise.all([withoutQueryValues(dealsFor(parent)), withoutQueryValues(activePipelines()), getTranslations("deals"), getFormatter()]);
  const stagesOf = (pipelineId: string) => pipelines.find((p) => p.id === pipelineId)?.stages ?? [];
  const query = "personId" in parent ? `person=${parent.personId}` : `company=${parent.companyId}`;
  return (
    <section aria-labelledby="deals-title" className="surface-panel grid gap-3 rounded-lg p-5">
      <div className="flex items-center justify-between gap-2">
        <h2 id="deals-title" className="flex items-baseline gap-2 text-base font-medium">
          {t("section")}
          <span className="text-sm font-normal text-text-secondary tabular-nums">{deals.length}</span>
        </h2>
        <Link href={`/deals/new?${query}`} className={buttonVariants({ variant: "secondary", size: "sm", className: "max-md:h-11" })}>
          {t("add")}
        </Link>
      </div>
      {deals.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("noDeals")}</p>
      ) : (
        <ul className="grid gap-1">
          {deals.map((d) => (
            <li key={d.id}>
              <Link href={`/deals/${d.id}`} className="-mx-2 grid min-h-10 gap-1 rounded-md px-2 py-1.5 transition-colors duration-120 hover:bg-accent max-md:min-h-11">
                <span className="truncate text-sm font-medium">{d.title}</span>
                <span className="flex flex-wrap items-center gap-x-2 text-xs text-text-secondary">
                  <StageBadge kind={d.stageKind} tone={toneOf(stagesOf(d.pipelineId), d.stageId)} label={`${d.pipelineName} · ${d.stageName}`} />
                  {d.amountMinor !== null && <span className="tabular-nums">{format.number(d.amountMinor / 100, { style: "currency", currency: d.currency })}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
