import { getFormatter, getTranslations } from "next-intl/server";
import { BlobAvatar } from "@/components/blob-avatar";
import { EmptyState } from "@/components/empty-state";
import { NoteEntry, NoteForm } from "@/components/note-form";
import { withoutQueryValues } from "@/lib/db";
import { listNotes, type NoteParent } from "@/lib/notes";

/** A person's or company's notes, newest first, with the form to add one. Voice notes (005) join this list. */
export async function Timeline({ parent }: { parent: NoteParent }) {
  const [notes, t, format] = await Promise.all([withoutQueryValues(listNotes(parent)), getTranslations("notes"), getFormatter()]);
  const now = new Date();
  return (
    <section aria-labelledby="timeline-title" className="glass-dense grid content-start gap-4 rounded-lg p-5">
      <h2 id="timeline-title" className="text-base font-semibold">
        {t("title")}
      </h2>
      <NoteForm parent={parent} />
      {notes.length === 0 ? (
        <EmptyState compact headingLevel={3} title={t("empty")} description={t("emptyBody")} />
      ) : (
        <ol className="grid gap-3">
          {notes.map((note) => {
            const author = note.authorName ?? t("unknownAuthor");
            const full = format.dateTime(note.createdAt, { dateStyle: "medium", timeStyle: "short" });
            return (
              <NoteEntry key={note.id} id={note.id} label={t("deleteFrom", { author, date: full })}>
                <BlobAvatar seed={note.authorId ?? "unknown"} label={author} />
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                    <span className="font-medium">{author}</span>
                    <time dateTime={note.createdAt.toISOString()} title={full} className="text-xs text-muted-foreground tabular-nums">
                      {format.relativeTime(note.createdAt, now)}
                    </time>
                  </p>
                  <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p>
                </div>
              </NoteEntry>
            );
          })}
        </ol>
      )}
    </section>
  );
}
