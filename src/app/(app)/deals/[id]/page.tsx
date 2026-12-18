import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { z } from "zod";
import { customDetails } from "@/components/custom-values";
import { DeleteRecord } from "@/components/delete-record";
import { InsightsSection } from "@/components/insights/insights-section";
import { PageHeader } from "@/components/page-header";
import { TasksSection } from "@/components/tasks-section";
import { Timeline } from "@/components/timeline";
import { buttonVariants } from "@/components/ui/button";
import { fullName } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { getDeal } from "@/lib/deals";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { deleteDealAction } from "../actions";
import { DealStage } from "../deal-move";
import { StageBadge } from "../stage-badge";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getDeal(id)) : null));

export async function generateMetadata({ params }: PageProps<"/deals/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.title ?? (await getTranslations("deals"))("title") };
}

export default async function DealPage({ params }: PageProps<"/deals/[id]">) {
  const { user } = await requireMember();
  const [found, pipelines, t, format] = await Promise.all([load((await params).id), withoutQueryValues(activePipelines()), getTranslations(), getFormatter()]);
  if (!found) notFound();
  // Moves stay within the deal's pipeline (FR-005); another pipeline is an edit (FR-007).
  const stages = pipelines.find((p) => p.id === found.pipelineId)?.stages ?? [];
  const link = "font-medium text-brand-ink underline-offset-4 hover:underline";
  const amount = found.amountMinor !== null && format.number(found.amountMinor / 100, { style: "currency", currency: found.currency });
  const day = (value: string) => format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const details: [string, ReactNode][] = [
    [t("deals.fields.amount"), amount && <span className="tabular-nums">{amount}</span>],
    [t("deals.fields.owner"), found.ownerName],
    [t("deals.fields.company"), found.companyId && <Link href={`/companies/${found.companyId}`} className={link}>{found.companyName}</Link>],
    [t("deals.fields.person"), found.personId && <Link href={`/people/${found.personId}`} className={link}>{fullName({ firstName: found.personFirstName ?? "", lastName: found.personLastName })}</Link>],
    [t("deals.fields.expectedClose"), found.expectedClose && <span className="tabular-nums">{day(found.expectedClose)}</span>],
    ...(found.closedAt ? ([[t("deals.fields.closedAt"), <span key="closed" className="tabular-nums">{format.dateTime(found.closedAt, { dateStyle: "medium" })}</span>]] as [string, ReactNode][]) : []),
    ...(found.stageKind === "lost" ? ([[t("deals.fields.lostReason"), found.lostReason && <span className="whitespace-pre-wrap">{found.lostReason}</span>]] as [string, ReactNode][]) : []),
    ...(await customDetails(await activeFields("deal"), found.custom)),
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        title={<span className="[overflow-wrap:anywhere]">{found.title}</span>}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StageBadge kind={found.stageKind} label={`${found.pipelineName} · ${found.stageName}`} />
            {amount && <span className="font-medium text-foreground tabular-nums">{amount}</span>}
            {found.companyId && (
              <Link href={`/companies/${found.companyId}`} className={link}>
                {found.companyName}
              </Link>
            )}
          </span>
        }
        actions={
          <>
            <DeleteRecord ns="deals" name={found.title} action={deleteDealAction.bind(null, found.id)} listHref="/deals" />
            <Link href={`/deals/${found.id}/edit`} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
              {t("deals.edit")}
            </Link>
          </>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
        <section aria-labelledby="details-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="details-title" className="text-base font-semibold">
            {t("deals.details")}
          </h2>
          <div className="grid gap-1.5">
            <label htmlFor="deal-stage" className="text-xs text-muted-foreground">
              {t("deals.fields.stage")}
            </label>
            <DealStage deal={found} stages={stages} label={t("deals.fields.stage")} />
          </div>
          <dl className="grid gap-3 text-sm">
            {details.map(([label, value], i) => (
              <div key={i} className="grid gap-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="[overflow-wrap:anywhere]">{value || <span className="text-muted-foreground">{t("deals.none")}</span>}</dd>
              </div>
            ))}
          </dl>
        </section>
        <TasksSection link={{ dealId: found.id }} memberId={user.id} />
        </div>
        <div className="grid min-w-0 gap-4">
          <InsightsSection subject={{ type: "deal", id: found.id }} label={found.title} memberId={user.id} />
          <Timeline parent={{ dealId: found.id }} />
        </div>
      </div>
    </div>
  );
}
