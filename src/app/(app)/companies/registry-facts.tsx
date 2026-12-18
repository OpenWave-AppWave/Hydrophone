import { useFormatter, useTranslations } from "next-intl";
import type { RegistrySource } from "@/db/schema";

export type ShownFacts = Partial<Record<"nip" | "legalName" | "vatStatus" | "regon" | "krs" | "legalForm" | "pkd" | "registeredAddress", string | null>>;
const ORDER = ["nip", "legalName", "vatStatus", "regon", "krs", "legalForm", "pkd", "registeredAddress"] as const;

/** "VAT list, KRS": the registries' names in the member's language. */
export function useSourceNames() {
  const t = useTranslations("companies.registry.sources");
  const format = useFormatter();
  return (sources: readonly RegistrySource[]) => format.list(sources.map((s) => t(s)));
}

/** Registry facts as plain text (SR-011), in a fixed order; empty ones are left out. Server or client. */
export function RegistryFacts({ facts }: { facts: ShownFacts }) {
  const t = useTranslations("companies");
  const shown = ORDER.filter((key) => facts[key]);
  if (!shown.length) return null;
  return (
    <dl className="grid gap-2 text-sm">
      {shown.map((key) => (
        <div key={key} className="grid gap-0.5">
          <dt className="text-xs text-muted-foreground">{t(`facts.${key}`)}</dt>
          <dd className="[overflow-wrap:anywhere]">{key === "vatStatus" ? t(`vatStatus.${facts.vatStatus as "active"}`) : facts[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Opens outside the app; only http(s) URLs from the company's domain are stored (SR-006, SR-011). */
const SOURCE_LINK = { target: "_blank", rel: "noopener noreferrer nofollow" } as const;

/** The pages a description is based on: their titles, opening in a new tab. Server or client. */
export function SourceLinks({ sources }: { sources: { url: string; title: string }[] }) {
  const t = useTranslations("companies.research");
  return (
    <ul aria-label={t("sources")} className="grid gap-1 text-sm">
      {sources.map((s) => (
        <li key={s.url} className="min-w-0">
          <a href={s.url} title={s.url} {...SOURCE_LINK} className="inline-flex min-h-6 max-w-full items-center font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
            <span className="truncate">{s.title}</span>
            <span className="sr-only"> {t("newTab")}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
