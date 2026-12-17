import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { ListSearch, Pager } from "@/components/list-search";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fullName, listParams } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { listPeople } from "@/lib/people";
import { requireMember } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("people"))("title") };
}

export default async function PeoplePage({ searchParams }: PageProps<"/people">) {
  await requireMember();
  const { q, page } = listParams(await searchParams);
  const [result, t, format] = await Promise.all([withoutQueryValues(listPeople({ q, page })), getTranslations(), getFormatter()]);
  const add = (
    <Link href="/people/new" className={buttonVariants({ className: "max-md:h-11" })}>
      {t("people.add")}
    </Link>
  );
  const header = <PageHeader title={t("people.title")} description={t("pageHeader.people")} actions={add} />;

  if (!q && result.total === 0) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyState title={t("people.empty")} description={t("people.emptyBody")} action={add} />
      </div>
    );
  }

  return (
    <div className="group/live grid gap-6">
      {header}
      <ListSearch label={t("people.search")} help={t("people.searchHelp")} q={q} />
      <section aria-labelledby="people-count" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="people-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("people.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("people.noResults")}
            action={
              <Link href="/people" className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                {t("people.clear")}
              </Link>
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("people.columns.name")}</TableHead>
                <TableHead>{t("people.columns.company")}</TableHead>
                <TableHead className="max-md:hidden">{t("people.columns.email")}</TableHead>
                <TableHead className="max-lg:hidden">{t("people.columns.phone")}</TableHead>
                <TableHead className="max-lg:hidden">{t("people.columns.updated")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((p) => {
                const name = fullName(p);
                return (
                  <TableRow key={p.id}>
                    <TableCell className="max-w-72">
                      <div className="flex min-w-0 items-center gap-3">
                        <BlobAvatar seed={p.id} label={name} />
                        <div className="min-w-0">
                          <Link href={`/people/${p.id}`} className="block truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                            {name}
                          </Link>
                          {p.title && <div className="truncate text-xs text-muted-foreground">{p.title}</div>}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-48 truncate">
                      {p.companyId && (
                        <Link href={`/companies/${p.companyId}`} className="text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                          {p.companyName}
                        </Link>
                      )}
                    </TableCell>
                    <TableCell className="max-w-56 truncate text-text-secondary max-md:hidden">{p.email}</TableCell>
                    <TableCell className="text-text-secondary tabular-nums max-lg:hidden">{p.phone}</TableCell>
                    <TableCell className="text-text-secondary tabular-nums max-lg:hidden">
                      <time dateTime={p.updatedAt.toISOString()}>{format.dateTime(p.updatedAt, { dateStyle: "medium" })}</time>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        <Pager path="/people" q={q} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
