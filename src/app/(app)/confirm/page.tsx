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
import { ConfirmList } from "./confirm-list";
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
      <ConfirmList
        label={t("title")}
        empty={<EmptyState title={t("empty")} description={t("emptyBody")} />}
        cards={items.map((p) => ({
          id: p.id,
          // After a change of the record, or of a person it names, the card starts again from what is there now.
          key: "what" in p ? p.id : `${p.id}:${p.version}:${p.gone}`,
          content: (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-text-secondary">
                <p className="[overflow-wrap:anywhere]">{t("what" in p ? "erasure.from" : "from", { name: "what" in p ? p.app : p.client, date: format.dateTime(p.createdAt, { dateStyle: "medium", timeStyle: "short" }) })}</p>
                {p.href && (
                  <Link href={p.href} className="font-medium text-brand-ink underline-offset-4 hover:underline max-md:py-3">
                    {t("open")}
                  </Link>
                )}
              </div>
              {"what" in p ? <ErasureCard item={p} /> : <ProposalCard item={{ id: p.id, gone: p.gone, moved: p.moved, version: p.version, proposal: p.proposal }} stages={stages} />}
            </>
          ),
        }))}
      />
      {total > items.length && <p className="text-sm text-text-secondary">{t("more", { count: total - items.length })}</p>}
    </div>
  );
}
