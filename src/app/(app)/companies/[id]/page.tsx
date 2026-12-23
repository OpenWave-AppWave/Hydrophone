import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { CrmField } from "@/components/crm-field";
import { InlineDetails, inlineKit } from "@/components/inline-details";
import { BlobAvatar } from "@/components/blob-avatar";
import { CompanyLogo } from "@/components/company-logo";
import { DeleteRecord } from "@/components/delete-record";
import { LogoControls } from "@/components/logo-controls";
import { PageHeader } from "@/components/page-header";
import { TasksSection } from "@/components/tasks-section";
import { Timeline } from "@/components/timeline";
import { buttonVariants } from "@/components/ui/button";
import { getCompany } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { DealsSection } from "../../deals/deals-section";
import { deleteCompanyAction } from "../actions";
import { ResearchPanel } from "./research-panel";

// One lookup per request for the title and the page; a malformed id is simply not found.
const load = cache(async (id: string) => (z.uuid().safeParse(id).success ? withoutQueryValues(getCompany(id)) : null));

export async function generateMetadata({ params }: PageProps<"/companies/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.name ?? (await getTranslations("companies"))("title") };
}

export default async function CompanyPage({ params }: PageProps<"/companies/[id]">) {
  const { user } = await requireMember();
  const [found, t] = await Promise.all([load((await params).id), getTranslations()]);
  if (!found) notFound();
  const link = "underline-offset-4 hover:underline";
  const { props } = await inlineKit("company");
  const editHref = `/companies/${found.id}/edit`;

  return (
    <div className="grid gap-6">
      <PageHeader
        title={
          <span className="flex min-w-0 items-center gap-3">
            <CompanyLogo id={found.id} name={found.name} logo={found.logo} size={40} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              <CrmField key={`company:${found.id}:name`} {...props(found, "name", found.name, { editHref })!} />
            </span>
          </span>
        }
        description={found.city}
        actions={
          <>
            <DeleteRecord ns="companies" name={found.name} action={deleteCompanyAction.bind(null, found.id)} listHref="/companies" />
            <Link href={`/companies/${found.id}/edit`} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
              {t("companies.edit")}
            </Link>
          </>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <div className="grid gap-4">
          <InlineDetails
            type="company"
            row={found}
            title={t("companies.details")}
            editHref={editHref}
            items={[
              // Only http(s) URLs are stored (crm-input.ts), so the link cannot run script.
              { field: "website", display: found.website && /^https?:\/\//i.test(found.website) && <a href={found.website} target="_blank" rel="noopener noreferrer" className={`font-medium text-brand-ink ${link}`}>{found.website.replace(/^https?:\/\//, "")}</a> },
              { field: "phone", display: found.phone && <a href={`tel:${found.phone.replace(/[^\d+]/g, "")}`} className={`tabular-nums ${link}`}>{found.phone}</a> },
              { field: "city", display: found.city },
              { label: t("companies.fields.nip"), value: found.nip && <span className="tabular-nums">{found.nip}</span> },
              { label: t("companies.logo.title"), value: <LogoControls companyId={found.id} shown={found.logo !== null} website={found.website !== null} due={found.logoDue} /> },
            ]}
          />
          <ResearchPanel company={found} />
          <section aria-labelledby="company-people-title" className="surface-panel grid gap-3 rounded-lg p-5">
            <h2 id="company-people-title" className="flex items-baseline justify-between gap-2 text-base font-medium">
              {t("companies.people")}
              <span className="text-sm font-normal text-text-secondary tabular-nums">{found.people.length}</span>
            </h2>
            {found.people.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("companies.noPeople")}</p>
            ) : (
              <ul className="grid gap-1">
                {found.people.map((p) => {
                  const name = fullName(p);
                  return (
                    <li key={p.id}>
                      <Link href={`/people/${p.id}`} className="-mx-2 flex min-h-10 items-center gap-3 rounded-md px-2 py-1 transition-colors duration-120 hover:bg-accent max-md:min-h-11">
                        <BlobAvatar seed={p.id} label={name} />
                        <span className="grid min-w-0">
                          <span className="truncate text-sm font-medium">{name}</span>
                          {p.title && <span className="truncate text-xs text-muted-foreground">{p.title}</span>}
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <DealsSection parent={{ companyId: found.id }} />
          <TasksSection link={{ companyId: found.id }} memberId={user.id} />
        </div>
        <Timeline parent={{ companyId: found.id }} />
      </div>
    </div>
  );
}
