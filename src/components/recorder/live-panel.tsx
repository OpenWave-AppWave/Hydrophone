"use client";

import { cn } from "cn";
import { X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ProposalStage, ProposalView, RecordOptions } from "@/components/proposals/proposal-row";
import { ProposalsPanel } from "@/components/proposals/proposals-panel";
import { Button } from "@/components/ui/button";
import type { CustomEntity, CustomFieldDef } from "@/lib/crm-constants";
import type { Link as AnswerLink } from "@/lib/live/intent";
import type { QueryAnswer } from "@/lib/live/queries";
import type { LiveProposalView } from "@/lib/live/views";
import type { LiveView } from "./live";

export type FinishAnswer =
  | { intent: "note"; proposals: LiveProposalView[]; failed?: boolean; lost?: boolean }
  | { intent: "navigate"; href: string; label: string; page?: string }
  | { intent: "navigate"; choices: AnswerLink[] }
  | { intent: "search"; href: string; text: string; list: "people" | "companies" | "deals" | "tasks" }
  | { intent: "question"; answer: QueryAnswer }
  | { intent: "unsupported"; examples: ("open" | "tasks" | "question")[] };
export type ReviewData = {
  noteId: string;
  version: number;
  proposals: ProposalView[];
  options: RecordOptions;
  customFields: Record<CustomEntity, CustomFieldDef[]>;
  stages: ProposalStage[];
};
export type Review = { status: "loading" | "offline" | "none" | "later" } | { status: "ready"; data: ReviewData };
export type Panel = { stage: "recording" | "finishing" | "result" | "note"; view: LiveView | null; notice?: string; result?: Exclude<FinishAnswer, { intent: "note" }>; review?: Review };

/** The name a live proposal is about, from its values (read-only during speech). */
function subject(p: LiveProposalView) {
  const v = p.values;
  if (p.kind === "add_note") return v.body ?? "";
  if (p.kind.startsWith("update")) return (p.targetId && p.labels[p.targetId]) || "";
  return v.title || v.name || [v.firstName, v.lastName].filter(Boolean).join(" ");
}

/**
 * 011: the live panel (FR-021–FR-023): a non-modal region above the microphone (a bottom sheet on phones, under the
 * top-bar button from `lg`) with the orb, the transcript (finished phrases, then the words still being recognised),
 * proposals by key during speech, and after Stop the 006 review or the result of a command or question. Nothing in it
 * is a live region: the recorder's polite region announces start, fallback and summary once.
 */
export function LivePanel({ panel, root, onClose, onSaveAsNote }: { panel: Panel; root: Ref<HTMLDivElement>; onClose: () => void; onSaveAsNote: () => void }) {
  const t = useTranslations();
  const view = panel.view;
  const transcript = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const text = view?.segments.join(" ") ?? "";
  // The newest words stay in view unless the member scrolled up.
  useLayoutEffect(() => {
    const el = transcript.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [text, view?.partial]);
  const recording = panel.stage === "recording";
  const lost = view?.status === "lost" || view?.status === "limit";
  return (
    <div
      ref={root}
      role="region"
      aria-label={t("voice.live.region")}
      data-live-panel=""
      className="glass-float pointer-events-auto fixed inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-40 grid max-h-[min(70dvh,40rem)] animate-enter grid-cols-1 content-start gap-3 overflow-y-auto rounded-xl p-4 lg:top-14 lg:right-6 lg:bottom-auto lg:left-auto lg:w-[26rem]"
    >
      <div className="flex items-center gap-3">
        {recording && view && (
          <>
            <span aria-hidden="true" className="voice-orb shrink-0" />
            <span aria-hidden="true" className="voice-level shrink-0" />
          </>
        )}
        <p className="min-w-0 flex-1 text-sm font-medium">
          {panel.stage === "finishing" ? t("voice.live.finishing") : !view ? t("voice.live.region") : view.status === "connecting" ? t("voice.live.connecting") : view.status === "live" ? t("voice.live.listening") : t("voice.live.region")}
        </p>
        {!recording && panel.stage !== "finishing" && (
          <Button type="button" variant="ghost" size="icon" aria-label={t("voice.live.close")} title={t("voice.live.close")} onClick={onClose} className="shrink-0 rounded-full max-md:size-11">
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      {panel.notice && <p className="text-sm text-warning">{panel.notice}</p>}
      {recording && view && view.status === "live" && view.secondsLeft < 300 && <p className="text-xs text-muted-foreground">{t("voice.live.minutesLeft", { minutes: Math.max(1, Math.floor(view.secondsLeft / 60)) })}</p>}
      {view && (
        <div
          ref={transcript}
          role="group"
          aria-label={t("voice.live.region")}
          tabIndex={0}
          onScroll={(event) => {
            const el = event.currentTarget;
            stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
          }}
          className="max-h-40 overflow-y-auto rounded-md text-sm/6 [overflow-wrap:anywhere]"
        >
          <p aria-live="off" data-transcript="" className={cn(lost && "text-muted-foreground")}>
            {text}
            {view.partial && (
              <>
                {text && " "}
                <span className="text-partial" data-partial="">
                  {view.partial}
                </span>
              </>
            )}
            {!text && !view.partial && <span className="text-muted-foreground">{t("voice.live.empty")}</span>}
          </p>
        </div>
      )}
      {view && (panel.stage === "recording" || panel.stage === "finishing") && view.proposals.length > 0 && <LiveProposals proposals={view.proposals} />}
      {view && !view.llm && (
        <p className="text-xs text-text-secondary">
          {t.rich("voice.live.noLlm", { link: (chunks) => <Link href="/integrations" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link> })}
        </p>
      )}
      {panel.stage === "note" && panel.review && <NoteReview review={panel.review} />}
      {panel.stage === "result" && panel.result && <Result result={panel.result} onSaveAsNote={onSaveAsNote} />}
    </div>
  );
}

/**
 * Proposals during speech, by key: a new key pops in, a changed value flashes once, a withdrawn key fades out for
 * `--dur-micro` and is removed; static under reduced motion (the global rule). Read-only (FR-011).
 */
function LiveProposals({ proposals }: { proposals: LiveProposalView[] }) {
  const t = useTranslations();
  const format = useFormatter();
  // Each key's first values: a row flashes only when its values differ from them.
  const [first, setFirst] = useState(() => new Map(proposals.map((p) => [p.key, JSON.stringify(p.values)])));
  const [previous, setPrevious] = useState(proposals);
  const [gone, setGone] = useState<LiveProposalView[]>([]);
  if (previous !== proposals) {
    const keys = new Set(proposals.map((p) => p.key));
    setGone([...gone, ...previous].filter((p) => !keys.has(p.key)));
    setFirst(new Map([...proposals.map((p) => [p.key, JSON.stringify(p.values)] as const), ...first]));
    setPrevious(proposals);
  }
  // Withdrawn rows stay for one `--dur-micro` fade, then go.
  useEffect(() => {
    if (!gone.length) return;
    const timer = setTimeout(() => setGone([]), 150);
    return () => clearTimeout(timer);
  }, [gone]);
  const rows = [...proposals, ...gone.map((p) => ({ ...p, gone: true }))];
  const detail = (p: LiveProposalView) => {
    const v = p.values;
    if (v.amount) return format.number(Number(v.amount), { style: "currency", currency: v.currency || "PLN", maximumFractionDigits: 2 });
    if (v.dueDate) return `${format.dateTime(new Date(`${v.dueDate}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}${v.dueTime ? ` ${v.dueTime}` : ""}`;
    return "";
  };
  return (
    <section aria-label={t("voice.live.proposalsTitle")} className="grid gap-1.5">
      <h3 className="text-xs font-medium text-text-secondary">{t("voice.live.proposalsTitle")}</h3>
      <ul className="grid gap-1.5">
        {rows.map((p) => {
          const hash = JSON.stringify(p.values);
          return (
            <li key={p.key} data-key={p.key} data-proposal={p.kind} className={cn("animate-pop rounded-md bg-background/60 transition-opacity duration-[var(--dur-micro)]", "gone" in p && "opacity-0")}>
              <div key={hash} className={cn("grid gap-0.5 rounded-md px-3 py-2 text-sm", first.get(p.key) !== hash && "flash")}>
                <span className="text-xs text-text-secondary">{t(`voice.proposals.kinds.${p.kind}`)}</span>
                <span className="font-medium [overflow-wrap:anywhere]">{subject(p)}</span>
                {detail(p) && <span className="text-text-secondary tabular-nums">{detail(p)}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function NoteReview({ review }: { review: Review }) {
  const t = useTranslations();
  if (review.status === "ready") {
    const d = review.data;
    return <ProposalsPanel key={d.version} noteId={d.noteId} version={d.version} proposals={d.proposals} options={d.options} customFields={d.customFields} stages={d.stages} />;
  }
  const text = { loading: "voice.live.loading", offline: "voice.live.savedOffline", none: "voice.live.noProposals", later: "voice.live.proposalsLater" } as const;
  return <p className="text-sm text-text-secondary">{t(text[review.status])}</p>;
}

const linkClass = "font-medium text-brand-ink underline-offset-4 hover:underline";

function Result({ result, onSaveAsNote }: { result: NonNullable<Panel["result"]>; onSaveAsNote: () => void }) {
  const t = useTranslations();
  const format = useFormatter();
  let body;
  if (result.intent === "navigate") {
    body =
      "choices" in result ? (
        <>
          <p className="text-sm">{t("voice.live.choose")}</p>
          <ul className="grid gap-1 text-sm">
            {result.choices.map((c) => (
              <li key={c.href}>
                <Link href={c.href} className={linkClass}>
                  {c.label}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="text-sm">
          <Link href={result.href} className={linkClass}>
            {t("voice.live.opening", { name: result.page ? t(`nav.${result.page as "home"}`) : result.label })}
          </Link>
        </p>
      );
  } else if (result.intent === "search") {
    body = (
      <p className="text-sm">
        <Link href={result.href} className={linkClass}>
          {t("voice.live.searching", { list: t(`voice.live.lists.${result.list}`), text: result.text })}
        </Link>
      </p>
    );
  } else if (result.intent === "question") {
    const a = result.answer;
    const values = { ...a.values, ...(a.key === "last_contact" && a.values.date !== "none" && { when: format.dateTime(new Date(String(a.values.date)), { dateStyle: "medium", timeStyle: "short" }) }) };
    body = (
      <>
        <p className="text-sm">{a.key === "choice" ? t("voice.answers.choice") : t(`voice.answers.${a.key}`, values)}</p>
        {a.totals.length > 0 && (
          <p className="text-sm text-text-secondary tabular-nums">
            {t("voice.answers.total", { amounts: a.totals.map((x) => format.number(x.amountMinor / 100, { style: "currency", currency: x.currency })).join(" · ") })}
          </p>
        )}
        {a.links.length > 0 && (
          <ul className="grid gap-1 text-sm">
            {a.links.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className={linkClass}>
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        )}
        {a.more && Number(a.values.count) > a.links.length && (
          <Link href={a.more} className={cn(linkClass, "text-sm")}>
            {t("voice.answers.more")}
          </Link>
        )}
      </>
    );
  } else {
    body = (
      <>
        <p className="text-sm">{t("voice.live.unsupported")}</p>
        <ul className="grid list-inside list-disc gap-1 text-sm text-text-secondary">
          {result.examples.map((e) => (
            <li key={e}>{t(`voice.live.examples.${e}`)}</li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div className="grid gap-2" data-live-result={result.intent}>
      {body}
      <Button type="button" variant="secondary" onClick={onSaveAsNote} className="justify-self-start max-md:h-11">
        {t("voice.live.saveAsNote")}
      </Button>
    </div>
  );
}
