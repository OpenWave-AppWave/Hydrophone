import { CheckSquare } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { AnalyseButton } from "@/components/insights/analyse-button";
import { CitationChips } from "@/components/insights/citation-chip";
import type { ProposalView } from "@/components/proposals/proposal-row";
import { ProposalsPanel } from "@/components/proposals/proposals-panel";
import { ConversationControls } from "@/components/recorder/conversation-controls";
import { Badge } from "@/components/ui/badge";
import { RefreshWhileTranscribing } from "@/components/voice-note-actions";
import { aiConfig } from "@/lib/ai/settings";
import { withoutQueryValues } from "@/lib/db";
import type { Payload } from "@/lib/extraction/schema";
import { insightFor } from "@/lib/insights/read";
import { SIGNALS } from "@/lib/insights/schema";
import type { Subject } from "@/lib/queue";
import { recordingRetention } from "@/lib/voice-notes";

const FAILURES = new Set(["invalid_key", "quota_exceeded", "no_zdr_endpoint", "unreachable", "timeout", "model_not_found", "rate_limited", "bad_response", "invalid_output", "not_configured", "postponed"]);
const BADGE = { known: "success", unknown: "neutral", risk: "warning" } as const;

/**
 * 012: the Insights section of a deal or person (FR-003, FR-007, FR-013): Analyse/Update, the state of the last run,
 * the brief with a source chip on every statement, next steps as proposals to confirm, and the conversation recorder.
 * All model text renders as plain text (SR-011). `label`: the record's name, for the next steps' "About" field.
 */
export async function InsightsSection({ subject, label, memberId }: { subject: Subject; label: string; memberId: string }) {
  const [view, { llm }, { days }, t, format] = await Promise.all([withoutQueryValues(insightFor(subject)), aiConfig(), recordingRetention(), getTranslations(), getFormatter()]);
  const insight = view?.insight ?? null;
  const pending = view?.status === "pending";
  const reason = view?.error && (FAILURES.has(view.error) ? view.error : view.error.startsWith("http_") ? "http" : "unknown");
  const proposals = (view?.proposals ?? []) as (Omit<ProposalView, "payload"> & { payload: Payload; resultId: string | null })[];
  const passages = view?.passages ?? {};
  const heading = (id: string, text: string) => (
    <h3 id={id} className="text-sm font-medium">
      {text}
    </h3>
  );
  return (
    <section aria-labelledby="insights-title" className="surface-panel grid min-w-0 content-start gap-4 rounded-lg p-5" data-insights={view?.status ?? "none"}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-0.5">
          <h2 id="insights-title" className="text-base font-medium">
            {t("insights.title")}
          </h2>
          <p className="text-xs text-text-secondary">{t("insights.intro")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ConversationControls parent={subject} memberId={memberId} retentionDays={days} />
          <AnalyseButton subject={subject} disabled={!llm.key || pending} label={t(insight ? "insights.update" : "insights.analyse")} />
        </div>
      </div>
      {!llm.key && (
        <p className="text-sm text-text-secondary">
          {t.rich("insights.noLlm", { link: (chunks) => <Link href="/integrations" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link> })}
        </p>
      )}
      {pending && <RefreshWhileTranscribing />}
      <div role="status" aria-live="polite" className="grid gap-1 text-sm empty:hidden">
        {pending && (
          <p>
            <Badge variant="info">{t(insight ? "insights.updating" : "insights.analysing")}</Badge>
          </p>
        )}
        {view?.status === "failed" && (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive">{t("insights.failed", { reason: t(`insights.failures.${reason ?? "unknown"}`, { code: view.error ?? "" }) })}</p>
            {llm.key && <AnalyseButton subject={subject} label={t("insights.retry")} secondary />}
          </div>
        )}
        {insight && !pending && view?.newNotes && <p className="font-medium text-warning">{t("insights.newNotes")}</p>}
      </div>
      {!view && <p className="text-sm text-text-secondary">{t("insights.emptyBody")}</p>}
      {view && insight && (
        <div className="grid gap-5">
          <p className="text-xs text-text-secondary">
            {t("insights.basedOn", { count: insight.sources.length, omitted: insight.omitted })}{" "}
            {insight.dropped > 0 && t("insights.dropped", { count: insight.dropped })}{" "}
            <time dateTime={insight.at}>{t("insights.at", { when: format.dateTime(new Date(insight.at), { dateStyle: "medium", timeStyle: "short" }) })}</time>
          </p>
          {insight.summary.length > 0 && (
            <div aria-labelledby="insights-summary" role="group" className="grid gap-2">
              {heading("insights-summary", t("insights.summary"))}
              <ul className="grid list-disc gap-1.5 pl-5 text-sm">
                {insight.summary.map((c, i) => (
                  <li key={i} className="[overflow-wrap:anywhere]">
                    {c.text} <CitationChips cites={c.cites} passages={passages} />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div aria-labelledby="insights-qualification" role="group" className="grid gap-2">
            {heading("insights-qualification", t("insights.qualification"))}
            <dl className="grid gap-2 text-sm">
              {SIGNALS.map((key) => {
                const s = insight.signals[key];
                return (
                  <div key={key} className="grid gap-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-3" data-signal={key}>
                    <dt className="font-medium">{t(`insights.signals.${key}`)}</dt>
                    <dd className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                      <Badge variant={BADGE[s.status]}>{t(`insights.status.${s.status}`)}</Badge>
                      {s.text && <span className="[overflow-wrap:anywhere]">{s.text}</span>}
                      <CitationChips cites={s.cites} passages={passages} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </div>
          <div aria-labelledby="insights-risks" role="group" className="grid gap-2">
            {heading("insights-risks", t("insights.risks"))}
            {insight.risks.length ? (
              <ul className="grid list-disc gap-1.5 pl-5 text-sm">
                {insight.risks.map((c, i) => (
                  <li key={i} className="[overflow-wrap:anywhere]">
                    {c.text} <CitationChips cites={c.cites} passages={passages} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-text-secondary">{t("insights.noRisks")}</p>
            )}
          </div>
          <div aria-labelledby="insights-steps" role="group" className="grid gap-2">
            {heading("insights-steps", t("insights.nextSteps"))}
            {pending ? (
              <p className="text-sm text-text-secondary">{t("insights.stepsUpdating")}</p>
            ) : view.status === "proposed" && proposals.some((p) => p.status !== "applied") ? (
              <ProposalsPanel
                key={view.version}
                noteId={view.id}
                version={view.version}
                proposals={proposals}
                // Only the analysed record: a next step is about it (never every record in the CRM).
                suggestions={{ deal: subject.type === "deal" ? [{ id: subject.id, label }] : [], person: subject.type === "person" ? [{ id: subject.id, label }] : [], company: [] }}
                customFields={{ person: [], company: [], deal: [], task: [] }}
                stages={[]}
                analysis={subject}
                passages={passages}
              />
            ) : view.status === "dismissed" ? (
              <p className="text-sm text-text-secondary">{t("insights.stepsDismissed")}</p>
            ) : proposals.some((p) => p.status === "applied" && p.resultId) ? (
              <ul className="grid gap-1 text-sm">
                {proposals
                  .filter((p) => p.status === "applied" && p.resultId)
                  .map((p) => (
                    <li key={p.id} className="flex min-w-0 items-baseline gap-2">
                      <CheckSquare aria-hidden="true" className="size-3.5 shrink-0 self-center text-success" />
                      <span className="shrink-0 text-text-secondary">{t("insights.added")}</span>
                      <Link href={`/tasks/${p.resultId}`} className="truncate font-medium text-brand-ink underline-offset-4 hover:underline">
                        {p.payload.values.title}
                      </Link>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="text-sm text-text-secondary">{t("insights.noSteps")}</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
