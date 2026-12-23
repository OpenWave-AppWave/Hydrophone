import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { CompanyLogo } from "@/components/company-logo";
import { EmptyState } from "@/components/empty-state";
import { ListSearch, Pager } from "@/components/list-search";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ListView } from "@/components/views/list-view";
import { ViewTable } from "@/components/views/view-table";
import { listCompanies } from "@/lib/companies";
import { listParams } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { clearHref } from "@/lib/views/config";
import { resolveView, viewList } from "@/lib/views/resolve";
import { warsawToday } from "@/lib/warsaw";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("companies"))("title") };
}

export default async function CompaniesPage({ searchParams }: PageProps<"/companies">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const { q, page } = listParams(params);
  const view = await withoutQueryValues(resolveView("company", params, user.id));
  const [result, t] = await Promise.all([viewList("company", view, { userId: user.id, today: warsawToday(new Date()) }, (c) => listCompanies({ q, page, ...c })), getTranslations()]);
  const add = (
    <Link href="/companies/new" className={buttonVariants({ className: "max-md:h-11" })}>
      {t("companies.add")}
    </Link>
  );
  const header = <PageHeader title={t("companies.title")} description={t("pageHeader.companies")} actions={add} />;

  if (!q && !view.effective.filters.length && result.total === 0) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyState title={t("companies.empty")} description={t("companies.emptyBody")} options={[{ key: "company", title: t("firstSteps.company.title"), description: t("firstSteps.company.description"), href: "/companies/new" }, { key: "person", title: t("firstSteps.person.title"), description: t("firstSteps.person.description"), href: "/people/new" }]} />
      </div>
    );
  }

  return (
    <div className="group/live grid min-w-0 gap-6">
      {header}
      <ListView entity="company" path="/companies" view={view} userId={user.id} />
      <ListSearch label={t("companies.search")} help={t("companies.searchHelp")} q={q} />
      <section aria-labelledby="companies-count" className="surface-panel grid min-w-0 gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="companies-count" tabIndex={-1} aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("companies.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("companies.noResults")}
            action={
              <Link href={clearHref("/companies", view.query)} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                {t("companies.clear")}
              </Link>
            }
          />
        ) : (
          <ViewTable
            entity="company"
            path="/companies"
            query={view.query}
            fields={view.fields}
            columns={view.effective.columns}
            sort={view.effective.sort}
            baseSort={view.baseConfig.sort}
            rows={result.rows}
            name={(c) => (
              <div className="flex min-w-0 items-center gap-3">
                <CompanyLogo id={c.id} name={c.name} logo={c.logo} />
                <Link href={`/companies/${c.id}`} className="block min-w-0 truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                  {c.name}
                </Link>
              </div>
            )}
            cells={{
              vatStatus: (c) => c.vatStatus && t(`companies.vatStatus.${c.vatStatus}`),
              registrySources: (c) => c.registrySources?.map((s) => t(`companies.registry.sources.${s}`)).join(", "),
            }}
            edit={{ type: "company", countId: "companies-count" }}
          />
        )}
        <Pager path="/companies" params={view.query} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
