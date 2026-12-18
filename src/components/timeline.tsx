import { ArrowRight, Check } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { NoteEntry, NoteForm } from "@/components/note-form";
import { VoiceNote } from "@/components/voice-note";
import { RefreshWhileTranscribing } from "@/components/voice-note-actions";
import { withoutQueryValues } from "@/lib/db";
import { dealTimeline } from "@/lib/deals";
import { listNotes, type NoteParent } from "@/lib/notes";

/**
 * A person's, company's or deal's notes and voice notes, newest first, with the form to add one; a deal's stage changes
 * are on the same list.
 */
export async function Timeline({ parent }: { parent: NoteParent }) {
  const [entries, t, format] = await Promise.all([
    withoutQueryValues("dealId" in parent ? dealTimeline(parent.dealId) : listNotes(parent)),
    getTranslations(),
    getFormatter(),
  ]);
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
      {entries.some((e) => e.kind === "voice" && e.transcriptStatus === "pending") && <RefreshWhileTranscribing />}
      {entries.length === 0 ? (
        <EmptyState compact headingLevel={3} title={t("notes.empty")} description={t("notes.emptyBody")} />
      ) : (
        <ol className="grid gap-3">
          {entries.map((entry) => {
            if (entry.kind === "stage") {
              const actor = entry.actorName ?? t("notes.unknownAuthor");
              const to = t(`deals.stages.${entry.toStage}`);
              return (
                <li key={entry.id} className="flex items-center gap-3 px-3 py-1">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-text-secondary">
                    <ArrowRight className="size-3.5" />
                  </span>
                  <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">
                      {entry.fromStage ? t("deals.timelineMoved", { from: t(`deals.stages.${entry.fromStage}`), to }) : t("deals.timelineCreated", { stage: to })}
                    </span>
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
            if (entry.kind === "voice") return <VoiceNote key={entry.id} note={entry} when={node} whenFull={full} />;
            return (
              <NoteEntry key={entry.id} id={entry.id} label={t("notes.deleteFrom", { author, date: full })}>
                <BlobAvatar seed={entry.authorId ?? "unknown"} label={author} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">{author}</span>
                    {node}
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
