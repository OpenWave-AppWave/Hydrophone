"use client";

import { useFormatter, useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type AssistantCard, formatValue, type PendingView } from "@/lib/assistant/events";

/**
 * 014 (FR-013, FR-014): the cards of the conversation, one fixed component per kind, built only from the typed fields
 * the server sent (tool data, never model text). Every link is the server's internal href. Dense surface, full width.
 */
const linkClass = "font-medium text-brand-ink underline-offset-4 hover:underline [overflow-wrap:anywhere]";
const box = "surface-panel grid gap-2 rounded-lg p-3 text-sm";

type Change = { record: string; field: string; before: string | null; after: string | null };

function Rows({ rows }: { rows: Change[] }) {
  const t = useTranslations("assistant");
  const locale = useLocale();
  return (
    <ul className="grid gap-1">
      {rows.map((r, i) => (
        <li key={i} className="[overflow-wrap:anywhere]">
          <span className="font-medium">{r.record}</span>
          {r.field !== "title" && r.field !== "note" && <span className="text-text-secondary"> · {t(`fields.${r.field}` as "fields.title")}</span>}
          {": "}
          {r.before !== null && <span className="text-text-secondary line-through decoration-1">{formatValue(r.before, locale)}</span>}
          {r.before !== null && " → "}
          <span>{r.after === null ? t("cards.none") : formatValue(r.after, locale)}</span>
        </li>
      ))}
    </ul>
  );
}

/** The pending change pinned above the input (FR-019): Confirm and Cancel; focus goes to Confirm in typed mode. */
export function PendingCard({ pending, focus, onConfirm, onCancel }: { pending: PendingView; focus: boolean; onConfirm: () => Promise<unknown>; onCancel: () => void }) {
  const t = useTranslations("assistant.cards.pending");
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // Not while something is being typed: the next key would confirm.
    const at = document.activeElement;
    if (focus && !((at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement) && at.value)) confirmRef.current?.focus();
  }, [focus, pending.id]);
  return (
    <section aria-labelledby={`pending-${pending.id}`} data-pending-card="" className="surface-panel grid gap-2 rounded-lg border border-brand-ink/40 p-3 text-sm">
      <h3 id={`pending-${pending.id}`} className="text-xs font-medium text-text-secondary">
        {t("title")}
      </h3>
      <Rows rows={pending.rows} />
      {pending.requiresTap && <p className="text-xs text-warning">{t("tapOnly")}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy} className="max-md:h-11">
          {t("cancel")}
        </Button>
        <Button
          ref={confirmRef}
          type="button"
          pending={busy}
          onClick={async () => {
            setBusy(true);
            await onConfirm();
            setBusy(false);
          }}
          className="max-md:h-11"
        >
          {t("confirm")}
        </Button>
      </div>
    </section>
  );
}

function Applied({ card, onUndo }: { card: Extract<AssistantCard, { kind: "applied" }>; onUndo: (token: string) => Promise<{ ok: boolean }> }) {
  const t = useTranslations("assistant.cards.applied");
  const [state, setState] = useState<"open" | "busy" | "undone" | "failed" | "expired">("open");
  // Undo is offered for 30 s (FR-022).
  useEffect(() => {
    const timer = setTimeout(() => setState((s) => (s === "open" ? "expired" : s)), Math.max(0, card.undoUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [card.undoUntil]);
  return (
    <div className={box} data-card="applied">
      <p className="font-medium text-success">{state === "undone" ? t("undone") : t("title")}</p>
      <Rows rows={card.rows} />
      {state === "failed" && <p className="text-destructive">{t("undoFailed")}</p>}
      {(state === "open" || state === "busy") && (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          pending={state === "busy"}
          className="justify-self-start max-md:h-11"
          onClick={async () => {
            setState("busy");
            const result = await onUndo(card.undo);
            setState(result.ok ? "undone" : "failed");
          }}
        >
          {t("undo")}
        </Button>
      )}
    </div>
  );
}

export function Card({ card, onUndo }: { card: AssistantCard; onUndo: (token: string) => Promise<{ ok: boolean }> }) {
  const t = useTranslations("assistant");
  const format = useFormatter();
  const money = (minor: number | null, currency: string) => (minor === null ? "" : format.number(minor / 100, { style: "currency", currency }));
  const day = (date: string | null) => (date ? format.dateTime(new Date(`${date}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) : "");
  const more = (href: string) => (
    <Link href={href} className={`${linkClass} text-xs`}>
      {t("cards.more")}
    </Link>
  );
  switch (card.kind) {
    case "records":
      return (
        <ul className={box} data-card="records">
          {card.items.map((i) => (
            <li key={i.href} className="grid">
              <Link href={i.href} className={linkClass}>
                {i.label}
              </Link>
              {i.detail && <span className="text-xs text-text-secondary">{i.detail}</span>}
            </li>
          ))}
        </ul>
      );
    case "deals":
      return (
        <div className={box} data-card="deals">
          <p className="text-xs text-text-secondary">
            {t("cards.count", { count: card.count })}
            {card.totals.length > 0 && ` · ${t("cards.total")}: ${card.totals.map((x) => money(x.amountMinor, x.currency)).join(" · ")}`}
          </p>
          <ul className="grid gap-1.5">
            {card.items.map((d) => (
              <li key={d.href} className="grid gap-0.5 sm:flex sm:items-baseline sm:justify-between sm:gap-3">
                <Link href={d.href} className={linkClass}>
                  {d.label}
                </Link>
                <span className="text-xs text-text-secondary tabular-nums">{[d.stage, money(d.amountMinor, d.currency), day(d.expectedClose)].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
          {card.more && more(card.more.href)}
        </div>
      );
    case "tasks":
      return (
        <div className={box} data-card="tasks">
          <p className="text-xs text-text-secondary">{t("cards.count", { count: card.count })}</p>
          <ul className="grid gap-1.5">
            {card.items.map((task) => (
              <li key={task.href} className="grid gap-0.5 sm:flex sm:items-baseline sm:justify-between sm:gap-3">
                <Link href={task.href} className={linkClass}>
                  {task.label}
                </Link>
                <span className="text-xs text-text-secondary tabular-nums">{[day(task.due), task.time, task.about].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
          {card.more && more(card.more.href)}
        </div>
      );
    case "details":
      return (
        <div className={box} data-card="details">
          <Link href={card.record.href} className={linkClass}>
            {card.record.label}
          </Link>
          <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5">
            {card.rows.map((row) => (
              <div key={row.field} className="contents">
                <dt className="text-text-secondary">{t(`fields.${row.field}` as "fields.title")}</dt>
                <dd className="[overflow-wrap:anywhere]">{row.field === "expectedClose" || row.field === "due" || row.field === "lastContact" ? day(row.value) || row.value : row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      );
    case "timeline":
      return (
        <div className={box} data-card="timeline">
          <Link href={card.record.href} className={linkClass}>
            {card.record.label}
          </Link>
          <ol className="grid gap-1.5">
            {card.items.map((e, i) => (
              <li key={i} className="grid gap-0.5">
                <span className="text-xs text-text-secondary">
                  {format.dateTime(new Date(e.at), { dateStyle: "medium" })} · {t(`cards.timelineKinds.${e.kind}` as "cards.timelineKinds.note")} · {e.author}
                </span>
                <span className="[overflow-wrap:anywhere]">{e.text}</span>
              </li>
            ))}
          </ol>
        </div>
      );
    case "insight":
      return (
        <div className={box} data-card="insight">
          <Link href={card.record.href} className={linkClass}>
            {card.record.label}
          </Link>
          {(["summary", "nextSteps", "risks"] as const).map((key) =>
            card[key].length ? (
              <section key={key} className="grid gap-0.5">
                <h4 className="text-xs font-medium text-text-secondary">{t(`cards.insight.${key}`)}</h4>
                <ul className="list-disc pl-4">
                  {card[key].map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </section>
            ) : null,
          )}
        </div>
      );
    case "brief":
      return (
        <div className={box} data-card="brief">
          {card.record && (
            <Link href={card.record.href} className={linkClass}>
              {card.record.label}
            </Link>
          )}
          {card.rows.length > 0 && (
            <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-3 gap-y-0.5">
              {card.rows.map((row) => (
                <div key={row.field} className="contents">
                  <dt className="text-text-secondary">{t(`fields.${row.field}` as "fields.title")}</dt>
                  <dd className="[overflow-wrap:anywhere]">{row.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {card.sections.map((section) => (
            <section key={section.key} className="grid gap-0.5" data-section={section.key}>
              <h4 className="text-xs font-medium text-text-secondary">
                {t(`cards.sections.${section.key}` as "cards.sections.tasksToday")} ({section.count})
              </h4>
              {section.items.length > 0 && (
                <ul className="grid gap-0.5">
                  {section.items.map((i, n) => (
                    <li key={`${i.href}-${n}`}>
                      <Link href={i.href} className={linkClass}>
                        {i.label}
                      </Link>
                      {i.detail && <span className="text-xs text-text-secondary"> · {/^\d{4}-\d{2}-\d{2}$/.test(i.detail) ? day(i.detail) : i.detail}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      );
    case "navigation":
      return (
        <p className="text-xs text-text-secondary" data-card="navigation">
          {t("cards.open")}:{" "}
          <Link href={card.link.href} className={linkClass}>
            {card.link.label}
          </Link>
        </p>
      );
    case "choice":
      return (
        <div className={box} data-card="choice">
          <p>{t(`cards.choice.${card.reason}` as "cards.choice.unknown_view")}</p>
          <ul className="grid gap-1">
            {card.items.map((i) => (
              <li key={i.href}>
                <Link href={i.href} className={linkClass}>
                  {i.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      );
    case "applied":
      return <Applied card={card} onUndo={onUndo} />;
    case "cancelled":
      return (
        <p className="text-sm text-text-secondary" data-card="cancelled">
          {t(`cards.cancelled.${card.reason}` as "cards.cancelled.cancelled")}
        </p>
      );
    case "notice":
      return (
        <p className="text-sm text-warning" data-card="notice">
          {t(`cards.notice.${card.code}` as "cards.notice.turn_limit")}
        </p>
      );
  }
}
