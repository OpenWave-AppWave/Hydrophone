import { Globe } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { CrmField } from "@/components/crm-field";
import { inlineKit } from "@/components/inline-details";
import type { DescriptionSource, RegistrySource } from "@/db/schema";
import { withoutQueryValues } from "@/lib/db";
import { confirmedBy, latestResearch } from "@/lib/research/apply";
import { RegistryFacts, type ShownFacts, SourceLinks } from "../registry-facts";
import { ResearchActions } from "./research-actions";

type Company = ShownFacts & {
  id: string;
  registrySources: RegistrySource[] | null;
  registryCheckedAt: Date | null;
  description: string | null;
  descriptionSources: DescriptionSource[] | null;
};

/**
 * The company page's research panel (FR-010, FR-013): registry facts with their check date and sources, what the
 * company does (with its sources, who confirmed it and the zero-data-retention notice when it came from web search),
 * and the research controls with the latest run.
 */
export async function ResearchPanel({ company }: { company: Company }) {
  const [t, format, latest, confirmed, { props }] = await Promise.all([
    getTranslations("companies"),
    getFormatter(),
    withoutQueryValues(latestResearch(company.id)),
    company.descriptionSources ? withoutQueryValues(confirmedBy(company.id)) : null,
    inlineKit("company"),
  ]);
  const sources = company.registrySources?.length ? format.list(company.registrySources.map((s) => t(`registry.sources.${s}`))) : null;
  const fromWeb = company.descriptionSources;
  return (
    <section aria-labelledby="research-title" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="grid gap-1">
        <h2 id="research-title" className="text-base font-semibold">
          {t("research.title")}
        </h2>
        <p className="text-xs text-text-secondary">{t("research.intro")}</p>
      </div>
      {company.registryCheckedAt ? (
        <div className="grid gap-2">
          <RegistryFacts facts={company} />
          <p className="text-xs text-muted-foreground">
            {t("research.checked", { date: format.dateTime(company.registryCheckedAt, { dateStyle: "medium", timeStyle: "short" }), sources: sources ?? "" })}
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{company.nip ? t("research.never") : t("research.noNip")}</p>
      )}
      <div aria-labelledby="research-about-title" role="group" className="grid gap-2 border-t border-border pt-4">
        <h3 id="research-about-title" className="text-sm font-semibold">
          {t("research.about")}
        </h3>
        <CrmField
          key={`company:${company.id}:description`}
          {...props(company, "description", company.description, { editHref: `/companies/${company.id}/edit` })!}
        />
        {fromWeb && (
          <>
            <SourceLinks sources={fromWeb} />
            {confirmed?.at && <p className="text-xs text-muted-foreground">{t("research.confirmedBy", { name: confirmed.name ?? "—", date: format.dateTime(confirmed.at, { dateStyle: "medium" }) })}</p>}
            <p className="flex items-start gap-1.5 text-xs text-text-secondary">
              <Globe aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              {t("research.zdr")}
            </p>
          </>
        )}
      </div>
      <ResearchActions
        companyId={company.id}
        hasNip={Boolean(company.nip)}
        latest={latest && { id: latest.id, status: latest.status, error: latest.error, domain: latest.domain, proposal: latest.proposal, createdAt: latest.createdAt.getTime() }}
      />
    </section>
  );
}
