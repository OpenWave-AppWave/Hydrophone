import { Mic } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { stageTone } from "@/app/(app)/deals/stage-tone";
import { changeGroups, changeRenderer, whoDid } from "@/components/change-entries";
import { EmptyState } from "@/components/empty-state";
import { NoteEntry, NoteForm } from "@/components/note-form";
import { ReceivedEntry } from "@/components/received-entry";
import { SteadyList } from "@/components/steady-list";
import { TimelineEntry, TimelineList, type TimelineMarker } from "@/components/timeline-list";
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
  // TimelineList (DESIGN.md v3): a move is marked in its target stage's ramp colour; Lost and archived stages stay quiet.
  const stageMark = (id: string): TimelineMarker => {
    const found = stages.get(id);
    if (!found || found.archived || found.kind === "lost") return "system";
    const open = [...stages].filter(([, s]) => s.pipelineId === found.pipelineId && s.kind === "open" && !s.archived).map(([key]) => key);
    return stageTone(found.kind, open.indexOf(id), open.length);
  };
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  return (
    <section aria-labelledby="timeline-title" className="surface-panel grid content-start gap-4 rounded-lg p-5">
      <h2 id="timeline-title" className="text-base font-medium">
        {t("notes.title")}
      </h2>
      <NoteForm parent={parent} />
      {notes.some((e) => e.kind === "voice" && (e.transcriptStatus === "pending" || e.extractionStatus === "pending") || (e.kind !== "stage" && e.received?.type === "recording" && e.received.state === "loading")) && <RefreshWhileTranscribing />}
      {entries.length === 0 ? (
        <EmptyState compact headingLevel={3} title={t("notes.empty")} description={t("notes.emptyBody")} />
      ) : (
        <SteadyList>
          <TimelineList label={t("notes.title")}>
            {entries.map((entry) => {
              if (entry.kind === "voice_change") return change(entry, when(entry.createdAt));
              const at = entry.createdAt.toISOString();
              if (entry.kind === "stage") {
                const actor = whoDid(t, entry, entry.actorName);
                const to = stageName(entry.toStageId);
                const from = entry.fromStageId && stages.get(entry.fromStageId);
                const toLabel = stages.get(entry.toStageId);
                // A pipeline move names both pipelines (FR-007).
                const text = !entry.fromStageId
                  ? t("deals.timelineCreated", { stage: to })
                  : from && toLabel && from.pipelineId !== toLabel.pipelineId
                    ? t("deals.timelineMovedPipeline", { fromPipeline: from.pipelineName, from: stageName(entry.fromStageId), toPipeline: toLabel.pipelineName, to })
                    : t("deals.timelineMoved", { from: stageName(entry.fromStageId), to });
                return <TimelineEntry key={entry.id} at={at} time={when(entry.createdAt)} marker={stageMark(entry.toStageId)} title={<Sentence text={text} actor={actor} />} />;
              }
              if (entry.kind === "task_done") {
                return (
                  <TimelineEntry
                    key={entry.id}
                    id={`note-${entry.id}`}
                    at={at}
                    time={when(entry.createdAt)}
                    marker="success"
                    className="scroll-mt-20 target:outline-2 target:outline-offset-4 target:outline-brand-ink"
                    title={<Sentence text={t("tasks.timelineDone", { title: entry.body ?? "" })} actor={whoDid(t, entry, entry.authorName)} />}
                  />
                );
              }
              if (entry.received) return <ReceivedEntry key={entry.id} id={entry.id} createdAt={entry.createdAt} time={when(entry.createdAt)} app={entry.originName!} received={entry.received} body={entry.body} file={{ mime: entry.audioMime, durationMs: entry.durationMs, recordedAt: entry.recordedAt, deletedAt: entry.audioDeletedAt, diarization: entry.diarization }} />;
              const author = whoDid(t, entry, entry.authorName);
              const full = when(entry.createdAt);
              if (entry.kind === "voice") return <VoiceNote key={entry.id} note={entry} whenFull={full} canSuggest={canSuggest} parent={parent} />;
              return (
                <NoteEntry
                  key={entry.id}
                  id={entry.id}
                  label={t("notes.deleteFrom", { author, date: full })}
                  at={at}
                  time={full}
                  marker="note"
                  title={
                    <>
                      <span className="font-medium [overflow-wrap:anywhere]">{author}</span>
                      {entry.fromVoice && (
                        <span className="ml-2 inline-flex items-center gap-1 text-xs text-text-secondary">
                          <Mic aria-hidden="true" className="size-3" />
                          {t("voice.changes.fromVoice")}
                        </span>
                      )}
                    </>
                  }
                  comment={entry.body}
                />
              );
            })}
          </TimelineList>
        </SteadyList>
      )}
    </section>
  );
}

/** An app sentence on the rail: what happened, then who did it. */
function Sentence({ text, actor }: { text: string; actor: string }) {
  return (
    <>
      <span className="font-medium [overflow-wrap:anywhere]">{text}</span> <span className="text-text-secondary [overflow-wrap:anywhere]">{actor}</span>
    </>
  );
}
