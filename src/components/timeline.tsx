import { ArrowRight, Check, Mic } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { BlobAvatar } from "@/components/blob-avatar";
import { changeGroups, changeRenderer } from "@/components/change-entries";
import { EmptyState } from "@/components/empty-state";
import { NoteEntry, NoteForm } from "@/components/note-form";
import { VoiceNote } from "@/components/voice-note";
import { RefreshWhileTranscribing } from "@/components/voice-note-actions";
import { aiConfig } from "@/lib/ai/settings";
import { withoutQueryValues } from "@/lib/db";
import { dealTimeline } from "@/lib/deals";
import { voiceChangesFor } from "@/lib/extraction/read";
import { listNotes, type NoteParent } from "@/lib/notes";
import { stageLabels } from "@/lib/pipelines";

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
  const entries = [...notes, ...changeGroups(changes)].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const change = await changeRenderer(type, recordId, changes);
  const canSuggest = notes.some((e) => e.kind === "voice" && e.extractionStatus === "none" && e.body) && Boolean((await aiConfig()).llm.key);
  // 008: stage names as stored now, archived ones too (FR-011).
  const stages = type === "deal" ? await withoutQueryValues(stageLabels()) : new Map();
  const stageName = (id: unknown) => {
    const found = stages.get(String(id));
    if (!found) return "—";
    return found.archived ? t("deals.archivedSuffix", { name: found.name }) : found.name;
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
            if (entry.kind === "voice_change") return change(entry, when(entry.createdAt).node);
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
                <li key={entry.id} id={`note-${entry.id}`} className="flex scroll-mt-20 items-center gap-3 px-3 py-1 target:rounded-md target:ring-2 target:ring-brand-ink">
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
            if (entry.kind === "voice") return <VoiceNote key={entry.id} note={entry} when={node} whenFull={full} canSuggest={canSuggest} parent={parent} />;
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
