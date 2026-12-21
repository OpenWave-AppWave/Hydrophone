"use client";

import { cn } from "cn";
import { GripVertical } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { type DragEvent, type PointerEvent, useOptimistic, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StageOption } from "@/lib/crm-constants";
import type { DealRow, StageStat } from "@/lib/deals";
import { StageSelect, useDealMove } from "./deal-move";
import { STAGE_MARK, stageTone } from "./stage-tone";

type BoardDeal = Pick<DealRow, "id" | "title" | "stageId" | "amountMinor" | "currency" | "companyName" | "ownerName">;

/**
 * The stage column at a screen point (touch drags have no drop events); short columns count down to the bottom. Only
 * a stage of the shown pipeline counts (the server checks again).
 */
function stageAt(stages: StageOption[], x: number, y: number): string | undefined {
  const column = [...document.querySelectorAll<HTMLElement>("[data-stage]")].find((el) => {
    const box = el.getBoundingClientRect();
    return x >= box.left && x <= box.right && y >= box.top;
  });
  return stages.find((s) => s.id === column?.dataset.stage)?.id;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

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

/**
 * One pipeline, adapted from MailOcean's CRM board: one column per active stage. Cards move by drag and drop (HTML5
 * with a mouse, the grip with touch or pen) or with each card's stage select (the keyboard and screen-reader path).
 * Every move shows at once, rolls back when the server refuses it and offers Undo.
 */
export function Board({ deals, stats, stages, cap, showAll }: { deals: BoardDeal[]; stats: StageStat[]; stages: StageOption[]; cap: number; showAll: Record<string, string> }) {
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
  // Touch drag: the finger's position for the floating label; the ref blocks a parallel HTML5 drag.
  const [ghost, setGhost] = useState<{ title: string; x: number; y: number } | null>(null);
  const touchDrag = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lastStep = useRef(0);
  const loaded = new Map(deals.map((d) => [d.id, d.stageId]));
  const open = stages.filter((s) => s.kind === "open");

  const money = (minor: number, currency: string) => format.number(minor / 100, { style: "currency", currency });
  const dropOn = (stage: string, id: string) => {
    // Only cards from this board: dropped text that happens to be some deal's id moves nothing.
    const found = items.find((d) => d.id === id);
    if (found) move(found, stage);
  };
  const endDrag = () => {
    touchDrag.current = null;
    setDragging(null);
    setGhost(null);
    setOver(null);
  };
  const drop = (stage: string) => (e: DragEvent) => {
    e.preventDefault();
    // The moved card remounts in its new column, so its own dragend never reaches React: reset here.
    endDrag();
    dropOn(stage, e.dataTransfer.getData("text/plain"));
  };
  const grip = (deal: BoardDeal) => ({
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      // A mouse drags the whole card with HTML5 drag and drop.
      if (e.pointerType === "mouse") return;
      e.currentTarget.setPointerCapture(e.pointerId);
      touchDrag.current = deal.id;
      setDragging(deal.id);
      setGhost({ title: deal.title, x: e.clientX, y: e.clientY });
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (touchDrag.current !== deal.id) return;
      setGhost({ title: deal.title, x: e.clientX, y: e.clientY });
      setOver(stageAt(stages, e.clientX, e.clientY) ?? null);
      // Near an edge the board steps one column (it snaps per column), at most every 500 ms.
      // shortcut: steps only while the finger moves; a timer-driven scroll if members ask for it.
      const box = scroller.current?.getBoundingClientRect();
      const edge = box && (e.clientX < box.left + 48 ? -1 : e.clientX > box.right - 48 ? 1 : 0);
      if (edge && e.timeStamp - lastStep.current > 500) {
        lastStep.current = e.timeStamp;
        scroller.current?.scrollBy({ left: edge * 300, behavior: "smooth" });
      }
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      if (touchDrag.current !== deal.id) return;
      const stage = stageAt(stages, e.clientX, e.clientY);
      endDrag();
      if (stage) dropOn(stage, deal.id);
    },
    onPointerCancel: endDrag,
  });

  return (
    <>
      {/* Edge to edge on a phone, but columns snap to the page padding (scroll-px), at the start and at the end. */}
      <div
        ref={scroller}
        role="group"
        aria-label={t("stageBoard")}
        className="-mx-4 flex snap-x snap-mandatory scroll-px-4 items-start gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:snap-proximity md:scroll-px-0 md:px-0"
      >
        {stages.map(({ id: stage, name, kind }) => {
          const inStage = items.filter((d) => d.stageId === stage);
          const total = totals(stage, stats, items, loaded);
          const capped = deals.filter((d) => d.stageId === stage).length >= cap && total.count > inStage.length;
          const target = over === stage && dragging !== null && items.find((d) => d.id === dragging)?.stageId !== stage;
          const closed = kind !== "open";
          const mark = kind === "lost" ? "lost" : stageTone(kind, open.findIndex((s) => s.id === stage), open.length);
          return (
            <section
              key={stage}
              data-stage={stage}
              aria-labelledby={`stage-${stage}`}
              onDragOver={(e) => {
                e.preventDefault();
                setOver(stage);
              }}
              onDragLeave={() => setOver((current) => (current === stage ? null : current))}
              onDrop={drop(stage)}
              className={cn(
                "surface-panel relative grid w-[min(18rem,85vw)] shrink-0 snap-start content-start gap-3 rounded-lg p-3 transition-colors duration-120",
                target && "border-brand-ink ring-2 ring-brand/40",
              )}
            >
              <header className="grid gap-0.5 px-1">
                <h2 id={`stage-${stage}`} className="flex items-baseline gap-2 text-sm font-medium">
                  <span aria-hidden className={cn("size-2 shrink-0 self-center", STAGE_MARK[mark])} />
                  <span data-stage-name className="min-w-0 [overflow-wrap:anywhere]">{name}</span>
                  <span className="font-normal text-muted-foreground tabular-nums">{total.count}</span>
                  {closed && <span className="ml-auto text-xs font-normal text-muted-foreground">{t("recentClosed")}</span>}
                </h2>
                <p className="flex min-h-4 flex-wrap gap-x-3 text-xs text-text-secondary tabular-nums">
                  {total.sums.map(([currency, sum]) => (
                    <span key={currency}>{money(sum, currency)}</span>
                  ))}
                </p>
              </header>
              {/* Long columns scroll on their own, so every stage stays in view. */}
              <ol className="-mr-1 grid max-h-[calc(100dvh-18rem)] gap-2 overflow-y-auto pr-1">
                {inStage.map((deal) => (
                  <li
                    key={deal.id}
                    draggable
                    onDragStart={(e) => {
                      if (touchDrag.current) return e.preventDefault();
                      e.dataTransfer.setData("text/plain", deal.id);
                      e.dataTransfer.effectAllowed = "move";
                      setDragging(deal.id);
                    }}
                    onDragEnd={endDrag}
                    className={cn(
                      "grid cursor-grab gap-2 rounded-md border border-border bg-muted p-3 transition-[background-color,border-color,opacity] duration-120 hover:border-input active:cursor-grabbing",
                      moved === deal.id && "flash",
                      dragging === deal.id && "opacity-50",
                    )}
                  >
                    <div className="flex min-w-0 items-start gap-2">
                      <div className="grid min-w-0 gap-0.5">
                        <Link href={`/deals/${deal.id}`} className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] hover:underline max-md:py-1">
                          {deal.title}
                        </Link>
                        {deal.companyName && <span className="truncate text-xs text-text-secondary">{deal.companyName}</span>}
                      </div>
                      {/* Touch and pen drag from the grip (the card itself keeps scrolling); the stage select is the accessible path. */}
                      <span
                        aria-hidden="true"
                        title={t("dragHint")}
                        {...grip(deal)}
                        className="-my-1 -mr-1 ml-auto grid size-8 shrink-0 cursor-grab touch-none place-items-center rounded-md text-muted-foreground transition-colors hover:text-foreground max-md:size-11"
                      >
                        <GripVertical className="size-4" />
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <StageSelect
                        deal={deal}
                        stages={stages}
                        label={t("stageFor", { name: deal.title })}
                        onMove={(next) => move(deal, next)}
                        className="h-7 min-w-0 border-transparent bg-transparent px-2 text-xs text-text-secondary shadow-none hover:border-input focus-visible:border-ring max-md:h-11"
                      />
                      {deal.amountMinor !== null && <span className="ml-auto text-xs font-medium whitespace-nowrap tabular-nums">{money(deal.amountMinor, deal.currency)}</span>}
                      {deal.ownerName && (
                        <span title={deal.ownerName} className={cn("grid size-6 shrink-0 place-items-center bg-accent text-[0.625rem] font-medium text-text-secondary", deal.amountMinor === null && "ml-auto")}>
                          <span aria-hidden="true">{initials(deal.ownerName)}</span>
                          <span className="sr-only">{deal.ownerName}</span>
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
              {capped && (
                <Link href={showAll[stage]} className="px-1 text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:py-3">
                  {t("showAll", { count: total.count })}
                </Link>
              )}
              {target && <div aria-hidden="true" className="h-14 rounded-md border-2 border-dashed border-brand-ink/50" />}
              {inStage.length === 0 && !target && <p className="px-1 text-xs text-muted-foreground">{t("emptyStage")}</p>}
            </section>
          );
        })}
      </div>
      {ghost &&
        createPortal(
          <div
            aria-hidden="true"
            className="surface-float pointer-events-none fixed z-50 max-w-60 truncate rounded-md px-3 py-2 text-sm font-medium"
            style={{ left: ghost.x, top: ghost.y, transform: "translate(-50%, calc(-100% - 16px))" }}
          >
            {ghost.title}
          </div>,
          document.body,
        )}
      {dialog}
    </>
  );
}
