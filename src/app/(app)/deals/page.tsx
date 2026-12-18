import { cn } from "cn";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { Pager } from "@/components/list-search";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { listParams, MAX } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { boardDeals, dealCount, listDeals } from "@/lib/deals";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { Board } from "./board";
import { StageBadge } from "./stage-badge";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("deals"))("title") };
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/** Board (default) of `?pipeline=` (else the first) or `?view=list` of every pipeline; `?owner=me` on both, `?q=` on the list. */
export default async function DealsPage({ searchParams }: PageProps<"/deals">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const list = one(params.view) === "list";
  const mine = one(params.owner) === "me";
  const { q, page } = listParams(params);
  const ownerId = mine ? user.id : undefined;
  const [count, pipelines, t, format] = await Promise.all([dealCount(), withoutQueryValues(activePipelines()), getTranslations(), getFormatter()]);
  // An archived or unknown id falls back to the first pipeline (no error page).
  const shown = pipelines.find((p) => p.id === one(params.pipeline)) ?? pipelines[0];
  const add = (
    <Link href={list ? "/deals/new" : `/deals/new?pipeline=${shown.id}`} className={buttonVariants({ className: "max-md:h-11" })}>
      {t("deals.add")}
    </Link>
  );
  const header = <PageHeader title={t("deals.title")} description={t("pageHeader.deals")} actions={add} />;
  if (count === 0) {
    return (
      <div className="grid gap-6">
        {header}
        <EmptyState title={t("deals.empty")} description={t("deals.emptyBody")} action={add} />
      </div>
    );
  }

  const ownerQuery = mine ? "&owner=me" : "";
  const tab = "inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-text-secondary transition-colors duration-120 hover:text-foreground max-md:h-11";
  const views = (
    <nav aria-label={t("deals.views.label")} className="glass-dense flex gap-1 self-end rounded-lg p-1">
      <Link href={`/deals?pipeline=${shown.id}${ownerQuery}`} aria-current={list ? undefined : "page"} className={cn(tab, !list && "bg-accent text-foreground")}>
        {t("deals.views.board")}
      </Link>
      <Link href={`/deals?view=list${ownerQuery}`} aria-current={list ? "page" : undefined} className={cn(tab, list && "bg-accent text-foreground")}>
        {t("deals.views.list")}
      </Link>
    </nav>
  );
  // FR-005: the board's pipeline; a few as link tabs, more in a select; nothing to switch with one.
  const many = pipelines.length > 4;
  const switcher = !list && pipelines.length > 1 && !many && (
    <nav aria-label={t("deals.pipelineSwitcher")} className="glass-dense flex max-w-full gap-1 self-end overflow-x-auto rounded-lg p-1">
      {pipelines.map((p) => (
        <Link key={p.id} href={`/deals?pipeline=${p.id}${ownerQuery}`} aria-current={p.id === shown.id ? "page" : undefined} className={cn(tab, "shrink-0", p.id === shown.id && "bg-accent text-foreground")}>
          {p.name}
        </Link>
      ))}
    </nav>
  );
  const filters = (
    <LiveFilterForm keep={["view", "pipeline"]} aria-label={t("deals.search")} className="flex flex-wrap items-end gap-3">
      {!list && many && (
        <div className="grid gap-1.5">
          <Label htmlFor="deals-pipeline">{t("deals.fields.pipeline")}</Label>
          <NativeSelect id="deals-pipeline" name="pipeline" defaultValue={shown.id} className="w-48 max-md:h-11">
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </NativeSelect>
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor="deals-owner">{t("deals.filters.owner")}</Label>
        <NativeSelect id="deals-owner" name="owner" defaultValue={mine ? "me" : ""} className="w-40 max-md:h-11">
          <option value="">{t("deals.filters.anyone")}</option>
          <option value="me">{t("deals.filters.mine")}</option>
        </NativeSelect>
      </div>
      {list && (
        <div className="grid gap-1.5 max-sm:w-full">
          <Label htmlFor="list-q">{t("deals.search")}</Label>
          <Input id="list-q" name="q" type="search" defaultValue={q} maxLength={MAX.name} aria-describedby="list-q-help" aria-keyshortcuts="/" className="w-full max-md:h-11 sm:w-72" />
          <p id="list-q-help" className="sr-only">
            {t("deals.searchHelp")}
          </p>
        </div>
      )}
    </LiveFilterForm>
  );
  const toolbar = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      {filters}
      <div className="flex max-w-full flex-wrap items-end gap-3">
        {switcher}
        {views}
      </div>
    </div>
  );

  if (!list) {
    const deals = await withoutQueryValues(boardDeals({ pipelineId: shown.id, ownerId }));
    return (
      <div className="group/live grid min-w-0 grid-cols-1 gap-6">
        {header}
        {toolbar}
        <div className="min-w-0 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
          {/* Remounted per pipeline: optimistic state of one board never shows on another. */}
          <Board key={shown.id} deals={deals} stages={shown.stages} />
        </div>
      </div>
    );
  }

  const result = await withoutQueryValues(listDeals({ q, ownerId, page }));
  const filtered = Boolean(q || mine);
  return (
    <div className="group/live grid gap-6">
      {header}
      {toolbar}
      <section aria-labelledby="deals-count" className="glass-dense grid gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="deals-count" aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("deals.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("deals.noResults")}
            action={
              filtered && (
                <Link href="/deals?view=list" className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                  {t("deals.clear")}
                </Link>
              )
            }
          />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("deals.columns.title")}</TableHead>
                <TableHead className="max-md:hidden">{t("deals.columns.pipeline")}</TableHead>
                <TableHead className="max-sm:hidden">{t("deals.columns.stage")}</TableHead>
                <TableHead className="text-right">{t("deals.columns.amount")}</TableHead>
                <TableHead className="max-md:hidden">{t("deals.columns.company")}</TableHead>
                <TableHead className="max-lg:hidden">{t("deals.columns.owner")}</TableHead>
                <TableHead className="max-lg:hidden">{t("deals.columns.expectedClose")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.rows.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="max-w-36 sm:max-w-72">
                    <Link href={`/deals/${d.id}`} className="block truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                      {d.title}
                    </Link>
                    <div className="mt-1 sm:hidden">
                      <StageBadge kind={d.stageKind} label={`${d.pipelineName} · ${d.stageName}`} />
                    </div>
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-text-secondary max-md:hidden">{d.pipelineName}</TableCell>
                  <TableCell className="max-sm:hidden">
                    <StageBadge kind={d.stageKind} label={d.stageName} />
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap tabular-nums">
                    {d.amountMinor !== null && format.number(d.amountMinor / 100, { style: "currency", currency: d.currency })}
                  </TableCell>
                  <TableCell className="max-w-48 truncate max-md:hidden">
                    {d.companyId && (
                      <Link href={`/companies/${d.companyId}`} className="text-text-secondary underline-offset-4 hover:text-foreground hover:underline">
                        {d.companyName}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="max-w-40 truncate text-text-secondary max-lg:hidden">{d.ownerName}</TableCell>
                  <TableCell className="text-text-secondary tabular-nums max-lg:hidden">
                    {d.expectedClose && <time dateTime={d.expectedClose}>{format.dateTime(new Date(`${d.expectedClose}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}</time>}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        <Pager path="/deals" q={q} params={{ view: "list", ...(mine && { owner: "me" }) }} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
