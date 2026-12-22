import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { z } from "zod";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { openProposals } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
import { stageLabels } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { ErasureCard } from "./erasure-card";
import { ProposalCard } from "./proposal-card";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("confirm"))("title") };
}

/** 017 (FR-039): what AI clients propose and who other apps deleted, the one a link asks for first; nothing changes until a member confirms it. */
export default async function ConfirmPage({ searchParams }: { searchParams: Promise<{ p?: string | string[] }> }) {
  await requireMember();
  const asked = z.uuid().safeParse((await searchParams).p).data;
  const [{ total, items }, names, t, format] = await Promise.all([withoutQueryValues(openProposals(asked)), stageLabels(), getTranslations("confirm"), getFormatter()]);
  const stages = [...names].map(([id, s]) => ({ id, name: s.name, kind: s.kind, pipelineId: s.pipelineId, pipelineName: s.pipelineName, archived: s.archived }));
  return (
    <div className="grid w-full max-w-work grid-cols-1 gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      {items.length === 0 ? (
        <EmptyState title={t("empty")} description={t("emptyBody")} />
      ) : (
        <>
          <ul aria-label={t("title")} className="grid grid-cols-1 gap-4">
            {items.map((p) => {
              const href = "person" in p ? `/people/${p.person.id}` : p.href;
              return (
                // The version in the key: after a change of the record the card starts again from what is there now.
                <li key={"person" in p ? p.id : `${p.id}:${p.version}`} data-waiting={p.id} className="surface-panel grid grid-cols-1 gap-3 rounded-lg p-5 max-sm:p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-text-secondary">
                    <p className="[overflow-wrap:anywhere]">{t("person" in p ? "erasure.from" : "from", { name: "person" in p ? p.app : p.client, date: format.dateTime(p.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
                    {href && (
                      <Link href={href} className="font-medium text-brand-ink underline-offset-4 hover:underline max-md:py-3">
                        {t("open")}
                      </Link>
                    )}
                  </div>
                  {"person" in p ? <ErasureCard item={p} /> : <ProposalCard item={{ id: p.id, gone: p.gone, moved: p.moved, version: p.version, proposal: p.proposal }} stages={stages} />}
                </li>
              );
            })}
          </ul>
          {total > items.length && <p className="text-sm text-text-secondary">{t("more", { count: total - items.length })}</p>}
        </>
      )}
    </div>
  );
}
