import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { ListSearch, Pager } from "@/components/list-search";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listCompanies } from "@/lib/companies";
import { listParams } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("companies"))("title") };
}

export default async function CompaniesPage({ searchParams }: PageProps<"/companies">) {
  await requireMember();
  const { q, page } = listParams(await searchParams);
  const [result, t, format] = await Promise.all([withoutQueryValues(listCompanies({ q, page })), getTranslations(), getFormatter()]);
  const add = (
    <Link href="/companies/new" className={buttonVariants({ className: "max-md:h-11" })}>
      {t("companies.add")}
    </Link>
  );
  const header = <PageHeader title={t("companies.title")} description={t("pageHeader.companies")} actions={add} />;

  if (!q && result.total === 0) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyState title={t("companies.empty")} description={t("companies.emptyBody")} action={add} />
      </div>
    );
  }

  return (
    <div className="group/live grid gap-6">
      {header}
      <ListSearch label={t("companies.search")} help={t("companies.searchHelp")} q={q} />
      <section aria-labelledby="companies-count" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="companies-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("companies.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("companies.noResults")}
            action={
              <Link href="/companies" className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                {t("companies.clear")}
              </Link>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("companies.columns.name")}</TableHead>
                <TableHead>{t("companies.columns.city")}</TableHead>
                <TableHead className="max-md:hidden">{t("companies.columns.website")}</TableHead>
                <TableHead className="max-lg:hidden">{t("companies.columns.phone")}</TableHead>
                <TableHead className="text-right">{t("companies.columns.people")}</TableHead>
                <TableHead className="max-lg:hidden">{t("companies.columns.updated")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((c) => (
                <TableRow key={c.id}>
                  <TableCell className="max-w-72">
                    <div className="flex min-w-0 items-center gap-3">
                      <BlobAvatar seed={c.id} label={c.name} />
                      <Link href={`/companies/${c.id}`} className="block min-w-0 truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                        {c.name}
                      </Link>
                    </div>
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-text-secondary">{c.city}</TableCell>
                  <TableCell className="max-w-56 truncate text-text-secondary max-md:hidden">{c.website?.replace(/^https?:\/\//, "")}</TableCell>
                  <TableCell className="text-text-secondary tabular-nums max-lg:hidden">{c.phone}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.people}</TableCell>
                  <TableCell className="text-text-secondary tabular-nums max-lg:hidden">
                    <time dateTime={c.updatedAt.toISOString()}>{format.dateTime(c.updatedAt, { dateStyle: "medium" })}</time>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager path="/companies" q={q} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
