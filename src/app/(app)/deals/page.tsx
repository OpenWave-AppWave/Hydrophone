import { cn } from "cn";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { ListSearch, Pager } from "@/components/list-search";
import { LiveFilterForm } from "@/components/live-filter-form";
import { NativeSelect } from "@/components/native-select";
import { PageHeader } from "@/components/page-header";
import { buttonVariants } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ListView } from "@/components/views/list-view";
import { ViewTable } from "@/components/views/view-table";
import { fullName, listParams } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { BOARD_COLUMN_CAP, boardDeals, dealCount, listDeals } from "@/lib/deals";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { boardPipeline, clearHref, encodeFilters, listHref } from "@/lib/views/config";
import { resolveView, viewList } from "@/lib/views/resolve";
import { warsawToday } from "@/lib/warsaw";
import { Board } from "./board";
import { DealStage } from "./deal-move";
import { StageBadge } from "./stage-badge";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("deals"))("title") };
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";

/**
 * Board (default) or `?layout=list` of every pipeline, both under the active view's filters (FR-015). The board shows
 * `?pipeline=`, else the one pipeline the view filters on, else the first (FR-013a); the list also takes the view's
 * columns and sort.
 */
export default async function DealsPage({ searchParams }: PageProps<"/deals">) {
  const { user } = await requireMember();
  const params = await searchParams;
  const list = one(params.layout) === "list";
  const { q, page } = listParams(params);
  const view = await withoutQueryValues(resolveView("deal", params, user.id));
  const ctx = { userId: user.id, today: warsawToday(new Date()) };
  const [count, pipelines, t, format] = await Promise.all([dealCount(), withoutQueryValues(activePipelines()), getTranslations(), getFormatter()]);
  const shown = boardPipeline(one(params.pipeline), view.effective.filters, pipelines);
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
        <EmptyState title={t("deals.empty")} description={t("deals.emptyBody")} options={[{ key: "deal", title: t("firstSteps.deal.title"), description: t("firstSteps.deal.description"), href: list ? "/deals/new" : `/deals/new?pipeline=${shown.id}` }, { key: "company", title: t("firstSteps.company.title"), description: t("firstSteps.company.description"), href: "/companies/new" }]} />
      </div>
    );
  }

  const tab = "inline-flex h-9 items-center rounded-md px-3 text-sm font-medium text-text-secondary transition-colors duration-120 hover:text-foreground max-md:h-11";
  // The view and its overrides survive the switch; the board's pipeline stays a board parameter.
  const layouts = (
    <nav aria-label={t("deals.views.label")} className="surface-panel flex gap-1 self-end rounded-lg p-1">
      <Link href={listHref("/deals", view.query, { layout: null, q: null })} aria-current={list ? undefined : "page"} className={cn(tab, !list && "bg-accent text-foreground")}>
        {t("deals.views.board")}
      </Link>
      <Link href={listHref("/deals", view.query, { layout: "list", pipeline: null })} aria-current={list ? "page" : undefined} className={cn(tab, list && "bg-accent text-foreground")}>
        {t("deals.views.list")}
      </Link>
    </nav>
  );
  // FR-005: the board's pipeline; a few as link tabs, more in a select; nothing to switch with one.
  const many = pipelines.length > 4;
  const switcher =
    !list &&
    pipelines.length > 1 &&
    (many ? (
      <LiveFilterForm keep={["view", "f"]} aria-label={t("deals.pipelineSwitcher")}>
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
      </LiveFilterForm>
    ) : (
      <nav aria-label={t("deals.pipelineSwitcher")} className="surface-panel flex max-w-full gap-1 self-end overflow-x-auto rounded-lg p-1 contain-inline-size">
        {pipelines.map((p) => (
          <Link key={p.id} href={listHref("/deals", view.query, { pipeline: p.id })} aria-current={p.id === shown.id ? "page" : undefined} className={cn(tab, "shrink-0", p.id === shown.id && "bg-accent text-foreground")}>
            {p.name}
          </Link>
        ))}
      </nav>
    ));
  const toolbar = (
    <div className="flex min-w-0 flex-wrap items-end justify-between gap-3">
      {list ? <ListSearch label={t("deals.search")} help={t("deals.searchHelp")} q={q} /> : <span />}
      <div className="flex max-w-full min-w-0 flex-wrap items-end gap-3">
        {switcher}
        {layouts}
      </div>
    </div>
  );

  if (!list) {
    const { deals, stats } = await viewList("deal", view, ctx, (c) => boardDeals({ pipelineId: shown.id, where: c.where }));
    // T026a: "Show all N" opens the list on that stage under the same view.
    const others = view.effective.filters.filter((f) => f.field !== "stageId");
    const showAll = Object.fromEntries(
      shown.stages.map((s) => [s.id, listHref("/deals", view.query, { layout: "list", pipeline: null, q: null, f: encodeFilters([...others, { field: "stageId", op: "any_of", value: [s.id] }]) })]),
    );
    return (
      <div className="group/live grid min-w-0 grid-cols-1 gap-6">
        {header}
        <ListView entity="deal" path="/deals" view={view} userId={user.id} columns={false} />
        {toolbar}
        <div className="min-w-0 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
          {/* Remounted per pipeline and view: optimistic state of one board never shows on another. */}
          <Board key={`${shown.id}:${JSON.stringify(view.effective.filters)}`} deals={deals} stats={stats} stages={shown.stages} cap={BOARD_COLUMN_CAP} showAll={showAll} />
        </div>
      </div>
    );
  }

  const result = await viewList("deal", view, ctx, (c) => listDeals({ q, page, ...c }));
  const money = (minor: number | null, currency: string) => minor !== null && format.number(minor / 100, { style: "currency", currency });
  return (
    <div className="group/live grid min-w-0 gap-6">
      {header}
      <ListView entity="deal" path="/deals" view={view} userId={user.id} />
      {toolbar}
      <section aria-labelledby="deals-count" className="surface-panel grid min-w-0 gap-3 rounded-lg p-5 transition-opacity duration-120 group-has-[[data-pending]]/live:opacity-60">
        <h2 id="deals-count" tabIndex={-1} aria-live="polite" className="text-sm font-medium text-text-secondary tabular-nums">
          {t("deals.count", { count: result.total })}
        </h2>
        {result.total === 0 ? (
          <EmptyState
            compact
            headingLevel={3}
            title={t("deals.noResults")}
            action={
              <Link href={clearHref("/deals", view.query)} className={buttonVariants({ variant: "secondary", className: "max-md:h-11" })}>
                {t("deals.clear")}
              </Link>
            }
          />
        ) : (
          <ViewTable
            entity="deal"
            path="/deals"
            query={view.query}
            fields={view.fields}
            columns={view.effective.columns}
            sort={view.effective.sort}
            baseSort={view.baseConfig.sort}
            rows={result.rows}
            name={(d) => (
              <Link href={`/deals/${d.id}`} className="block truncate font-medium underline-offset-4 hover:underline max-md:py-3">
                {d.title}
              </Link>
            )}
            cells={{
              pipelineId: (d) => d.pipelineName,
              // FR-024: 008's move (lost reason dialog, Undo, stage history), within the deal's pipeline.
              stageId: (d) => {
                const stages = pipelines.find((p) => p.id === d.pipelineId)?.stages;
                return stages ? <DealStage deal={d} stages={stages} label={t("deals.stageFor", { name: d.title })} id="" className="min-w-36 max-md:h-11" /> : <StageBadge kind={d.stageKind} label={d.stageName} />;
              },
              amount: (d) => money(d.amountMinor, d.currency),
              companyId: (d) =>
                d.companyId && (
                  <Link href={`/companies/${d.companyId}`} className="underline-offset-4 hover:text-foreground hover:underline">
                    {d.companyName}
                  </Link>
                ),
              personId: (d) =>
                d.personId && (
                  <Link href={`/people/${d.personId}`} className="underline-offset-4 hover:text-foreground hover:underline">
                    {fullName({ firstName: d.personFirstName ?? "", lastName: d.personLastName })}
                  </Link>
                ),
              ownerId: (d) => d.ownerName,
            }}
            edit={{
              type: "deal",
              countId: "deals-count",
              extra: (d, unit) =>
                unit === "companyId"
                  ? { currentLabel: d.companyName ?? undefined }
                  : unit === "personId"
                    ? { currentLabel: fullName({ firstName: d.personFirstName ?? "", lastName: d.personLastName }), scope: d.companyId ?? "" }
                    : unit === "ownerId"
                      ? { currentLabel: d.ownerName ?? undefined }
                      : {},
            }}
          />
        )}
        <Pager path="/deals" params={view.query} page={result.page} pages={result.pages} />
      </section>
    </div>
  );
}
