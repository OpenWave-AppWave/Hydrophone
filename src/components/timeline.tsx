import { ArrowRight, Check, Mic } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { BlobAvatar } from "@/components/blob-avatar";
import { customFormatter } from "@/components/custom-values";
import { EmptyState } from "@/components/empty-state";
import { NoteEntry, NoteForm } from "@/components/note-form";
import { VoiceNote } from "@/components/voice-note";
import { RefreshWhileTranscribing } from "@/components/voice-note-actions";
import { aiConfig } from "@/lib/ai/settings";
import { companyOptions } from "@/lib/companies";
import { allFields } from "@/lib/custom-fields";
import { fullName } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { dealOptions, dealTimeline } from "@/lib/deals";
import { voiceChangesFor } from "@/lib/extraction/read";
import { listNotes, type NoteParent } from "@/lib/notes";
import { personOptions } from "@/lib/people";
import { stageLabels } from "@/lib/pipelines";

// Fields a voice note can change, by record page; the others it touches (closed date, lost reason) follow the stage.
const FIELD_LABELS = {
  person: { firstName: "people.fields.firstName", lastName: "people.fields.lastName", email: "people.fields.email", phone: "people.fields.phone", title: "people.fields.title", companyId: "people.fields.company" },
  company: { name: "companies.fields.name", website: "companies.fields.website", phone: "companies.fields.phone", city: "companies.fields.city" },
  deal: { title: "deals.fields.title", amountMinor: "deals.fields.amount", currency: "deals.fields.currency", stageId: "deals.fields.stage", expectedClose: "deals.fields.expectedClose", companyId: "deals.fields.company", personId: "deals.fields.person" },
} as Record<string, Record<string, string>>;

/**
 * A person's, company's or deal's notes and voice notes, newest first, with the form to add one; a deal's stage changes
 * are on the same list.
 */
export async function Timeline({ parent }: { parent: NoteParent }) {
  const recordId = Object.values(parent)[0] as string;
  const type = "personId" in parent ? "person" : "companyId" in parent ? "company" : "deal";
  const [notes, changes, t, format] = await Promise.all([
    withoutQueryValues("dealId" in parent ? dealTimeline(parent.dealId) : listNotes(parent)),
    withoutQueryValues(voiceChangesFor(recordId)),
    getTranslations(),
    getFormatter(),
  ]);
  // One "Changed by voice note" entry per confirm: its rows share the note and the transaction time.
  const groups = new Map<string, { kind: "voice_change"; id: string; createdAt: Date; rows: typeof changes }>();
  for (const row of changes) {
    const key = `${row.noteId}:${row.createdAt.getTime()}`;
    const group = groups.get(key) ?? { kind: "voice_change" as const, id: row.id, createdAt: row.createdAt, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  const entries = [...notes, ...groups.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // Record pickers of proposed changes need every record; loaded only while some note waits for review.
  const reviewing = notes.some((e) => e.kind === "voice" && e.extractionStatus === "proposed");
  const options = reviewing
    ? await Promise.all([withoutQueryValues(personOptions()), withoutQueryValues(companyOptions()), withoutQueryValues(dealOptions())]).then(([people, companies, deals]) => ({
        person: people.map((p) => ({ id: p.id, label: fullName(p) })),
        company: companies.map((c) => ({ id: c.id, label: c.name })),
        deal: deals.map((d) => ({ id: d.id, label: d.title })),
      }))
    : undefined;
  // 007: custom field changes (`cf:<id>`) by the field's current label, archived ones too; a purged one is "Deleted field".
  const customDefs = changes.some((r) => r.field?.startsWith("cf:")) ? await allFields(type) : [];
  const customText = customDefs.length ? await customFormatter() : null;
  const customChange = (r: (typeof changes)[number]) => {
    const def = customDefs.find((d) => `cf:${d.id}` === r.field);
    const show = (value: unknown) => (def && customText?.(def, value, true)) || "—";
    return t("voice.changes.field", { field: def?.label ?? t("fields.deleted"), before: show(r.before), after: show(r.after) });
  };
  const canSuggest = notes.some((e) => e.kind === "voice" && e.extractionStatus === "none" && e.body) && Boolean((await aiConfig()).llm.key);
  // 008: stage names as stored now, archived ones too (FR-011).
  const stages = type === "deal" ? await withoutQueryValues(stageLabels()) : new Map();
  const stageName = (id: unknown) => {
    const found = stages.get(String(id));
    if (!found) return "—";
    return found.archived ? t("deals.archivedSuffix", { name: found.name }) : found.name;
  };
  const shown = (field: string, value: unknown, currency: string | null) => {
    if (value === null || value === undefined || value === "") return "—";
    if (field === "stageId") return stageName(value);
    if (field === "amountMinor") return format.number(Number(value) / 100, { style: "currency", currency: currency ?? "PLN" });
    if (field === "expectedClose") return format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium" });
    return String(value);
  };
  const now = new Date();
  const when = (date: Date) => {
    const full = format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
    return {
      full,
      node: (
        <time dateTime={date.toISOString()} title={full} className="text-xs text-muted-foreground tabular-nums">
          {format.relativeTime(date, now)}
        </time>
      ),
    };
  };
  return (
    <section aria-labelledby="timeline-title" className="glass-dense grid content-start gap-4 rounded-lg p-5">
      <h2 id="timeline-title" className="text-base font-semibold">
        {t("notes.title")}
      </h2>
      <NoteForm parent={parent} />
      {notes.some((e) => e.kind === "voice" && (e.transcriptStatus === "pending" || e.extractionStatus === "pending")) && <RefreshWhileTranscribing />}
      {entries.length === 0 ? (
        <EmptyState compact headingLevel={3} title={t("notes.empty")} description={t("notes.emptyBody")} />
      ) : (
        <ol className="grid gap-3">
          {entries.map((entry) => {
            if (entry.kind === "voice_change") {
              const first = entry.rows[0];
              const created = entry.rows.some((r) => r.field === null);
              const labels = FIELD_LABELS[type];
              const fields = entry.rows.filter((r) => r.field && (labels[r.field] || r.field.startsWith("cf:")));
              const home = first.notePersonId ? `/people/${first.notePersonId}` : first.noteCompanyId ? `/companies/${first.noteCompanyId}` : first.noteDealId ? `/deals/${first.noteDealId}` : null;
              const title = t(created ? "voice.changes.created" : "voice.changes.changed");
              return (
                <li key={entry.id} className="flex items-start gap-3 px-3 py-1">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-text-secondary">
                    <Mic className="size-3.5" />
                  </span>
                  <div className="grid min-w-0 gap-0.5 text-sm">
                    <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">
                        {home && !home.endsWith(recordId) ? (
                          <Link href={home} className="text-brand-ink underline-offset-4 hover:underline">
                            {title}
                          </Link>
                        ) : (
                          title
                        )}
                      </span>
                      <span className="text-text-secondary">{first.actorName ?? t("notes.unknownAuthor")}</span>
                      {when(entry.createdAt).node}
                    </p>
                    {fields.length > 0 && (
                      <ul className="grid gap-0.5 text-text-secondary">
                        {fields.map((r) => (
                          <li key={r.id} className="[overflow-wrap:anywhere]">
                            {r.field!.startsWith("cf:")
                              ? customChange(r)
                              : r.field === "companyId" || r.field === "personId"
                              ? t("voice.changes.linkChanged", { field: t(labels[r.field]) })
                              : t("voice.changes.field", { field: t(labels[r.field!]), before: shown(r.field!, r.before, first.currency), after: shown(r.field!, r.after, first.currency) })}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </li>
              );
            }
            if (entry.kind === "stage") {
              const actor = entry.actorName ?? t("notes.unknownAuthor");
              const to = stageName(entry.toStageId);
              const from = entry.fromStageId && stages.get(entry.fromStageId);
              const toLabel = stages.get(entry.toStageId);
              // A pipeline move names both pipelines (FR-007).
              const text = !entry.fromStageId
                ? t("deals.timelineCreated", { stage: to })
                : from && toLabel && from.pipelineId !== toLabel.pipelineId
                  ? t("deals.timelineMovedPipeline", { fromPipeline: from.pipelineName, from: stageName(entry.fromStageId), toPipeline: toLabel.pipelineName, to })
                  : t("deals.timelineMoved", { from: stageName(entry.fromStageId), to });
              return (
                <li key={entry.id} className="flex items-center gap-3 px-3 py-1">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-text-secondary">
                    <ArrowRight className="size-3.5" />
                  </span>
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium [overflow-wrap:anywhere]">{text}</span>
                    <span className="text-text-secondary">{actor}</span>
                    {when(entry.createdAt).node}
                  </p>
                </li>
              );
            }
            if (entry.kind === "task_done") {
              return (
                <li key={entry.id} className="flex items-center gap-3 px-3 py-1">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-cls-interested-bg text-cls-interested-fg">
                    <Check className="size-3.5" />
                  </span>
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium [overflow-wrap:anywhere]">{t("tasks.timelineDone", { title: entry.body ?? "" })}</span>
                    <span className="text-text-secondary">{entry.authorName ?? t("notes.unknownAuthor")}</span>
                    {when(entry.createdAt).node}
                  </p>
                </li>
              );
            }
            const author = entry.authorName ?? t("notes.unknownAuthor");
            const { full, node } = when(entry.createdAt);
            if (entry.kind === "voice") return <VoiceNote key={entry.id} note={entry} when={node} whenFull={full} options={options} canSuggest={canSuggest} />;
            return (
              <NoteEntry key={entry.id} id={entry.id} label={t("notes.deleteFrom", { author, date: full })}>
                <BlobAvatar seed={entry.authorId ?? "unknown"} label={author} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">{author}</span>
                    {node}
                    {entry.fromVoice && (
                      <span className="inline-flex items-center gap-1 text-xs text-text-secondary">
                        <Mic aria-hidden="true" className="size-3" />
                        {t("voice.changes.fromVoice")}
                      </span>
                    )}
                  </p>
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.body}</p>
                </div>
              </NoteEntry>
            );
          })}
        </ol>
      )}
    </section>
  );
}
