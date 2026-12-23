import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { CompanyLogo } from "@/components/company-logo";
import { CreateCompany } from "@/components/create-company";
import { CrmField } from "@/components/crm-field";
import { DeleteRecord } from "@/components/delete-record";
import { InlineDetails, inlineKit } from "@/components/inline-details";
import { InsightsSection } from "@/components/insights/insights-section";
import { PageHeader } from "@/components/page-header";
import { TasksSection } from "@/components/tasks-section";
import { Timeline } from "@/components/timeline";
import { buttonVariants } from "@/components/ui/button";
import { fullName } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { sourceOf } from "@/lib/connect/receive";
import { getDeal } from "@/lib/deals";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { deleteDealAction } from "../actions";
import { DealStage } from "../deal-move";
import { DealStagePath, StageBadge, toneOf } from "../stage-badge";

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
  const source = await withoutQueryValues(sourceOf(found.id));
  // Moves stay within the deal's pipeline (FR-005); another pipeline is an edit (FR-007).
  const stages = pipelines.find((p) => p.id === found.pipelineId)?.stages ?? [];
  const link = "font-medium text-brand-ink underline-offset-4 hover:underline";
  const amount = found.amountMinor !== null && format.number(found.amountMinor / 100, { style: "currency", currency: found.currency });
  const day = (value: string) => format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const { props } = await inlineKit("deal");
  const editHref = `/deals/${found.id}/edit`;
  const personName = fullName({ firstName: found.personFirstName ?? "", lastName: found.personLastName });

  return (
    <div className="grid gap-6">
      <PageHeader
        title={
          <span className="[overflow-wrap:anywhere]">
            <CrmField key={`deal:${found.id}:title`} {...props(found, "title", found.title, { editHref })!} />
          </span>
        }
        description={
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StageBadge kind={found.stageKind} tone={toneOf(stages, found.stageId)} label={`${found.pipelineName} · ${found.stageName}`} />
            {amount && <span className="font-medium text-foreground tabular-nums">{amount}</span>}
            {found.companyId && (
              <Link href={`/companies/${found.companyId}`} className={`${link} inline-flex items-center gap-1.5`}>
                <CompanyLogo id={found.companyId} name={found.companyName!} logo={found.companyLogo} size={20} />
                {found.companyName}
              </Link>
            )}
          </div>
            <DealStagePath stages={stages} stageId={found.stageId} label={t("deals.fields.stage")} />
          </div>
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
        <InlineDetails
          type="deal"
          row={found}
          title={t("deals.details")}
          editHref={editHref}
          items={[
            { field: "amount", display: amount && <span className="tabular-nums">{amount}</span> },
            { field: "ownerId", display: found.ownerName, extra: { currentLabel: found.ownerName ?? undefined } },
            { field: "companyId", display: found.companyId && <Link href={`/companies/${found.companyId}`} className={link}>{found.companyName}</Link>, extra: { currentLabel: found.companyName ?? undefined }, after: !found.companyId && <CreateCompany subject={{ type: "deal", id: found.id }} /> },
            { field: "personId", display: found.personId && <Link href={`/people/${found.personId}`} className={link}>{personName}</Link>, extra: { currentLabel: personName, scope: found.companyId ?? "" } },
            { field: "expectedClose", display: found.expectedClose && <span className="tabular-nums">{day(found.expectedClose)}</span> },
            ...(found.closedAt ? [{ label: t("deals.fields.closedAt"), value: <span className="tabular-nums">{format.dateTime(found.closedAt, { dateStyle: "medium" })}</span> }] : []),
            ...(source
              ? [
                  {
                    label: t("deals.source"),
                    value: (
                      <a href={source.url} target="_blank" rel="noopener noreferrer" className={`${link} inline-flex items-center gap-1 max-md:py-3`}>
                        {source.name}
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                        <span className="sr-only">{t("companies.research.newTab")}</span>
                      </a>
                    ),
                  },
                ]
              : []),
            // Lost reason only in a lost stage (unit condition).
            ...(found.stageKind === "lost" ? [{ field: "lostReason", display: found.lostReason && <span className="whitespace-pre-wrap">{found.lostReason}</span> }] : []),
          ]}
        >
          <div className="grid gap-1.5">
            <label htmlFor="deal-stage" className="text-xs text-muted-foreground">
              {t("deals.fields.stage")}
            </label>
            <DealStage deal={found} stages={stages} label={t("deals.fields.stage")} />
          </div>
        </InlineDetails>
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
