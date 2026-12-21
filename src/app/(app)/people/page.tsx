import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { ListSearch, Pager } from "@/components/list-search";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { ListView } from "@/components/views/list-view";
import { ViewTable } from "@/components/views/view-table";
import { fullName, listParams } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { listPeople } from "@/lib/people";
import { requireMember } from "@/lib/session";
import { clearHref } from "@/lib/views/config";
import { resolveView, viewList } from "@/lib/views/resolve";
import { warsawToday } from "@/lib/warsaw";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("people"))("title") };
}

export default async function PeoplePage({ searchParams }: PageProps<"/people">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const { q, page } = listParams(params);
  const view = await withoutQueryValues(resolveView("person", params, user.id));
  const [result, t] = await Promise.all([viewList("person", view, { userId: user.id, today: warsawToday(new Date()) }, (c) => listPeople({ q, page, ...c })), getTranslations()]);
  const add = (
    <Link href="/people/new" className={buttonVariants({ className: "max-md:h-11" })}>
      {t("people.add")}
    </Link>
  );
  const header = <PageHeader title={t("people.title")} description={t("pageHeader.people")} actions={add} />;

  if (!q && !view.effective.filters.length && result.total === 0) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyState title={t("people.empty")} description={t("people.emptyBody")} options={[{ key: "person", title: t("firstSteps.person.title"), description: t("firstSteps.person.description"), href: "/people/new" }, { key: "company", title: t("firstSteps.company.title"), description: t("firstSteps.company.description"), href: "/companies/new" }]} />
      </div>
    );
  }

  return (
    <div className="group/live grid min-w-0 gap-6">
      {header}
      <ListView entity="person" path="/people" view={view} userId={user.id} />
      <ListSearch label={t("people.search")} help={t("people.searchHelp")} q={q} />
      <section aria-labelledby="people-count" className="surface-panel grid min-w-0 gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="people-count" tabIndex={-1} aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("people.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("people.noResults")}
            action={
              <Link href={clearHref("/people", view.query)} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                {t("people.clear")}
              </Link>
            }
          />
        ) : (
          <ViewTable
            entity="person"
            path="/people"
            query={view.query}
            fields={view.fields}
            columns={view.effective.columns}
            sort={view.effective.sort}
            baseSort={view.baseConfig.sort}
            rows={result.rows}
            name={(p) => {
              const name = fullName(p);
              return (
                <div className="flex min-w-0 items-center gap-3">
                  <BlobAvatar seed={p.id} label={name} />
                  <div className="min-w-0">
                    <Link href={`/people/${p.id}`} className="block truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                      {name}
                    </Link>
                    {p.title && <div className="truncate text-xs text-muted-foreground">{p.title}</div>}
                  </div>
                </div>
              );
            }}
            cells={{
              companyId: (p) =>
                p.companyId && (
                  <Link href={`/companies/${p.companyId}`} className="underline-offset-4 hover:text-foreground hover:underline">
                    {p.companyName}
                  </Link>
                ),
            }}
            edit={{ type: "person", countId: "people-count", extra: (p, unit) => (unit === "companyId" ? { currentLabel: p.companyName ?? undefined } : {}) }}
          />
        )}
        <Pager path="/people" params={view.query} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
