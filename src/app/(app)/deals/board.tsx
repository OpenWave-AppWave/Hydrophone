"use client";

import { cn } from "cn";
import { ArrowLeftRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { type DragEvent, Fragment, useOptimistic, useState } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { FigureValue } from "@/components/figure";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { StageOption } from "@/lib/crm-constants";
import type { DealRow, StageStat } from "@/lib/deals";
import { useDealMove } from "./deal-move";
import { STAGE_MARK, stageTone } from "./stage-tone";

type BoardDeal = Pick<DealRow, "id" | "title" | "stageId" | "amountMinor" | "currency" | "companyName" | "ownerId" | "ownerName" | "expectedClose">;

/**
 * A column's count and sums (integer minor units per currency, never mixed): the server's totals over every matching
 * deal of the stage, shown cards or not (T026a), plus the cards moved in or out here since.
 */
function totals(stage: string, stats: StageStat[], items: BoardDeal[], loaded: Map<string, string>) {
  const rows = stats.filter((s) => s.stageId === stage);
  let count = rows.reduce((n, r) => n + r.count, 0);
  const sums = new Map(rows.filter((r) => r.priced).map((r) => [r.currency, r.sum]));
  for (const d of items) {
    const from = loaded.get(d.id);
    const sign = from === d.stageId ? 0 : d.stageId === stage ? 1 : from === stage ? -1 : 0;
    if (!sign) continue;
    count += sign;
    if (d.amountMinor !== null) sums.set(d.currency, (sums.get(d.currency) ?? 0) + sign * d.amountMinor);
  }
  return { count, sums: [...sums].filter(([, sum]) => sum !== 0).sort(([a], [b]) => a.localeCompare(b)) };
}

const markOf = (stage: StageOption, open: StageOption[]) => (stage.kind === "lost" ? "lost" : stageTone(stage.kind, open.findIndex((s) => s.id === stage.id), open.length));

/**
 * One pipeline: a lane per active stage, open stages first, then Won and Lost apart. Each lane wears its stage colour
 * as a top rule; deals are cards on the lane, opened with a click anywhere on them. A card moves by mouse drag and drop
 * or with its move menu (keyboard, screen readers, touch). Every move shows at once, rolls back when the server refuses
 * it and offers Undo.
 */
export function Board({ deals, stats, stages, cap, showAll, today }: { deals: BoardDeal[]; stats: StageStat[]; stages: StageOption[]; cap: number; showAll: Record<string, string>; today: string }) {
  const t = useTranslations("deals");
  const format = useFormatter();
  const [items, moveOptimistic] = useOptimistic(deals, (state, moved: { id: string; stageId: string }) => state.map((d) => (d.id === moved.id ? { ...d, stageId: moved.stageId } : d)));
  const [moved, setMoved] = useState<string | null>(null);
  const { move, dialog } = useDealMove(stages, (id, stageId) => {
    setMoved(id);
    moveOptimistic({ id, stageId });
  });
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const loaded = new Map(deals.map((d) => [d.id, d.stageId]));
  const open = stages.filter((s) => s.kind === "open");
  const firstClosed = stages.findIndex((s) => s.kind !== "open");

  const money = (minor: number, currency: string) => format.number(minor / 100, { style: "currency", currency });
  const day = (date: string) => format.dateTime(new Date(`${date}T12:00:00`), { day: "numeric", month: "short" });
  const endDrag = () => {
    setDragging(null);
    setOver(null);
  };
  const drop = (stage: string) => (e: DragEvent) => {
    e.preventDefault();
    // The moved card remounts in its new lane, so its own dragend never reaches React: reset here.
    endDrag();
    // Only cards from this board: dropped text that happens to be some deal's id moves nothing.
    const found = items.find((d) => d.id === e.dataTransfer.getData("text/plain"));
    if (found) move(found, stage);
  };

  return (
    <>
      {/* Lanes share the width from a laptop up (a six-stage pipeline fits from 1600 px); below that they snap one by one, edge to edge. */}
      <div role="group" aria-label={t("stageBoard")} className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-3 md:mx-0 md:snap-proximity md:scroll-px-0 md:px-0">
        {stages.map((s, index) => {
          const { id: stage, name, kind } = s;
          const inStage = items.filter((d) => d.stageId === stage);
          const total = totals(stage, stats, items, loaded);
          const capped = deals.filter((d) => d.stageId === stage).length >= cap && total.count > inStage.length;
          const target = over === stage && dragging !== null && items.find((d) => d.id === dragging)?.stageId !== stage;
          const closed = kind !== "open";
          return (
            <Fragment key={stage}>
              {index === firstClosed && index > 0 && <div aria-hidden="true" className="w-px shrink-0 bg-border" />}
              <section
                data-stage={stage}
                aria-labelledby={`stage-${stage}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(stage);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((current) => (current === stage ? null : current));
                }}
                onDrop={drop(stage)}
                className={cn(
                  "flex w-[min(17rem,82vw)] shrink-0 snap-start flex-col bg-muted transition-colors duration-120 md:min-h-[calc(100dvh-20rem)] md:w-auto md:flex-1",
                  closed ? "md:min-w-48" : "md:min-w-52",
                  target && "bg-accent shadow-[inset_0_0_0_2px_var(--brand-ink)]",
                )}
              >
                <span aria-hidden="true" className={cn("h-0.5 shrink-0", STAGE_MARK[markOf(s, open)])} />
                <header className="grid gap-1 px-3 pt-3 pb-2">
                  <h2 id={`stage-${stage}`} className="flex items-baseline gap-2 text-sm font-medium">
                    <span data-stage-name className="min-w-0 wrap-anywhere">{name}</span>
                    <span className="font-normal text-muted-foreground tabular-nums">{total.count}</span>
                    {closed && <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">{t("recentClosed")}</span>}
                  </h2>
                  <p className="flex min-h-6 flex-wrap gap-x-3 text-base tabular-nums">
                    {total.sums.map(([currency, sum]) => (
                      <span key={currency} className="whitespace-nowrap">
                        <FigureValue value={money(sum, currency)} />
                      </span>
                    ))}
                  </p>
                </header>
                {/* From a tablet up long lanes scroll on their own, so every stage stays in view; a phone scrolls the page. The 1 px top
                    padding keeps the first card's edge (an outer shadow) inside the scroll box. */}
                <ol className="grid min-h-24 flex-1 md:max-h-[calc(100dvh-19rem)] content-start gap-2 overflow-y-auto px-2 pt-px pb-2">
                  {inStage.map((deal) => {
                    const overdue = kind === "open" && deal.expectedClose !== null && deal.expectedClose < today;
                    return (
                      <li
                        key={deal.id}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("text/plain", deal.id);
                          e.dataTransfer.effectAllowed = "move";
                          setDragging(deal.id);
                        }}
                        onDragEnd={endDrag}
                        className={cn(
                          "relative grid gap-3 bg-card p-3 shadow-(--elev-panel) transition-[box-shadow,opacity] duration-120 hover:shadow-(--elev-float) active:cursor-grabbing",
                          moved === deal.id && "flash",
                          dragging === deal.id && "opacity-40",
                        )}
                      >
                        <div className="flex min-w-0 items-start gap-1">
                          <div className="grid min-w-0 flex-1 gap-0.5">
                            {/* The whole card opens the deal: the link's ::after covers it; the move menu sits above. */}
                            <Link
                              href={`/deals/${deal.id}`}
                              draggable={false}
                              className="line-clamp-2 text-sm font-medium wrap-anywhere outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-ring"
                            >
                              {deal.title}
                            </Link>
                            {deal.companyName && <span className="truncate text-xs text-text-secondary">{deal.companyName}</span>}
                          </div>
                          <MoveMenu deal={deal} stages={stages} open={open} label={t("stageFor", { name: deal.title })} hint={t("moveTo")} onMove={(next) => move(deal, next)} />
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                          {deal.amountMinor !== null && (
                            <span className="text-sm whitespace-nowrap tabular-nums">
                              <FigureValue value={money(deal.amountMinor, deal.currency)} />
                            </span>
                          )}
                          <span className="ml-auto flex items-center gap-2">
                            {kind === "open" && deal.expectedClose && (
                              <span className={cn("text-xs whitespace-nowrap tabular-nums", overdue ? "font-medium text-destructive" : "text-muted-foreground")}>
                                {t(overdue ? "overdueOn" : "closeBy", { date: day(deal.expectedClose) })}
                              </span>
                            )}
                            {deal.ownerId && deal.ownerName && (
                              <span className="relative z-10 flex">
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <span>
                                      <BlobAvatar seed={deal.ownerId} label={deal.ownerName} size={24} />
                                    </span>
                                  </TooltipTrigger>
                                  <TooltipContent>{deal.ownerName}</TooltipContent>
                                </Tooltip>
                                <span className="sr-only">{deal.ownerName}</span>
                              </span>
                            )}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                  {target && <li aria-hidden="true" className="h-16 border border-dashed border-brand-ink" />}
                  {inStage.length === 0 && !target && <li className="px-1 py-6 text-center text-xs text-muted-foreground">{t("emptyStage")}</li>}
                </ol>
                {capped && (
                  <Link href={showAll[stage]} className="px-3 pb-3 text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:py-3">
                    {t("showAll", { count: total.count })}
                  </Link>
                )}
              </section>
            </Fragment>
          );
        })}
      </div>
      {dialog}
    </>
  );
}

/** A card's move: the stages of the pipeline as a radio menu, each with its mark; the keyboard, screen-reader and touch path. */
function MoveMenu({ deal, stages, open, label, hint, onMove }: { deal: BoardDeal; stages: StageOption[]; open: StageOption[]; label: string; hint: string; onMove: (stageId: string) => void }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={label} className="relative z-10 -my-1 -mr-1 shrink-0 text-muted-foreground hover:text-foreground data-[state=open]:bg-accent">
              <ArrowLeftRight />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="min-w-48">
        <DropdownMenuLabel>{hint}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={deal.stageId} onValueChange={onMove}>
          {stages.map((s) => (
            <DropdownMenuRadioItem key={s.id} value={s.id} className="max-md:h-11">
              <span aria-hidden="true" className={cn("size-2 shrink-0", STAGE_MARK[markOf(s, open)])} />
              {s.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
