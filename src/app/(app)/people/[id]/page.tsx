import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { z } from "zod";
import { customDetails } from "@/components/custom-values";
import { BlobAvatar } from "@/components/blob-avatar";
import { DeleteRecord } from "@/components/delete-record";
import { InsightsSection } from "@/components/insights/insights-section";
import { PageHeader } from "@/components/page-header";
import { TasksSection } from "@/components/tasks-section";
import { Timeline } from "@/components/timeline";
import { buttonVariants } from "@/components/ui/button";
import { fullName } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { getPerson } from "@/lib/people";
import { requireMember } from "@/lib/session";
import { DealsSection } from "../../deals/deals-section";
import { deletePersonAction } from "../actions";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getPerson(id)) : null));

export async function generateMetadata({ params }: PageProps<"/people/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found ? fullName(found) : (await getTranslations("people"))("title") };
}

export default async function PersonPage({ params }: PageProps<"/people/[id]">) {
  const { user } = await requireMember();
  const [found, t] = await Promise.all([load((await params).id), getTranslations()]);
  if (!found) notFound();
  const name = fullName(found);
  const details: [string, ReactNode][] = [
    [t("people.fields.email"), found.email && <a href={`mailto:${found.email}`} className="underline-offset-4 hover:underline">{found.email}</a>],
    [t("people.fields.phone"), found.phone && <a href={`tel:${found.phone.replace(/[^\d+]/g, "")}`} className="tabular-nums underline-offset-4 hover:underline">{found.phone}</a>],
    [t("people.fields.title"), found.title],
    [t("people.fields.company"), found.companyId && <Link href={`/companies/${found.companyId}`} className="font-medium text-brand-ink underline-offset-4 hover:underline">{found.companyName}</Link>],
    ...(await customDetails(await activeFields("person"), found.custom)),
  ];

  return (
    <div className="grid gap-6">
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <BlobAvatar seed={found.id} label={name} size={40} />
            <span className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
          </span>
        }
        description={
          (found.title || found.companyId) && (
            <>
              {found.title}
              {found.title && found.companyId && " · "}
              {found.companyId && (
                <Link href={`/companies/${found.companyId}`} className="font-medium text-brand-ink underline-offset-4 hover:underline">
                  {found.companyName}
                </Link>
              )}
            </>
          )
        }
        actions={
          <>
            <DeleteRecord ns="people" name={name} action={deletePersonAction.bind(null, found.id)} listHref="/people" />
            <Link href={`/people/${found.id}/edit`} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
              {t("people.edit")}
            </Link>
          </>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="grid gap-4">
        <section aria-labelledby="details-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <h2 id="details-title" className="text-base font-semibold">
            {t("people.details")}
          </h2>
          <dl className="grid gap-3 text-sm">
            {details.map(([label, value], i) => (
              <div key={i} className="grid gap-0.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="[overflow-wrap:anywhere]">{value || <span className="text-muted-foreground">{t("people.none")}</span>}</dd>
              </div>
            ))}
          </dl>
        </section>
        <DealsSection parent={{ personId: found.id }} />
        <TasksSection link={{ personId: found.id }} memberId={user.id} />
        </div>
        <div className="grid min-w-0 gap-4">
          <InsightsSection subject={{ type: "person", id: found.id }} label={name} memberId={user.id} />
          <Timeline parent={{ personId: found.id }} />
        </div>
      </div>
    </div>
  );
}
