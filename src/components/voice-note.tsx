import { Mic } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { Badge } from "@/components/ui/badge";
import { DeleteVoiceNote, RetryTranscription } from "@/components/voice-note-actions";
import type { TRANSCRIPT_STATUSES } from "@/db/schema";

export type VoiceNoteData = {
  id: string;
  body: string | null;
  authorId: string | null;
  authorName: string | null;
  durationMs: number | null;
  transcriptStatus: (typeof TRANSCRIPT_STATUSES)[number] | null;
  transcriptError: string | null;
  audioDeletedAt: Date | null;
};

const FAILURES = new Set(["invalid_key", "quota_exceeded", "no_zdr_endpoint", "unreachable", "timeout", "model_not_found", "rate_limited", "bad_response", "audio_missing"]);
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/**
 * A voice note on a timeline or in the Voice inbox: author, time and length, the recording (streamed only to members,
 * loaded when played), its transcription status and the transcript as plain text (SR-004).
 */
export async function VoiceNote({ note, when, whenFull, children }: { note: VoiceNoteData; when: ReactNode; whenFull: string; children?: ReactNode }) {
  const t = await getTranslations();
  const author = note.authorName ?? t("notes.unknownAuthor");
  const status = note.transcriptStatus;
  const reason = note.transcriptError && (FAILURES.has(note.transcriptError) ? note.transcriptError : note.transcriptError.startsWith("http_") ? "http" : "unknown");
  return (
    <li className="flex animate-enter items-start gap-3 rounded-md bg-muted/50 p-3">
      <BlobAvatar seed={note.authorId ?? "unknown"} label={author} />
      <div className="grid min-w-0 flex-1 gap-2">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-medium">{author}</span>
          {when}
          <span className="inline-flex items-center gap-1 text-xs text-text-secondary">
            <Mic aria-hidden="true" className="size-3" />
            <span className="sr-only">{t("voice.voiceNote")}, </span>
            {note.durationMs != null && <span className="tabular-nums">{clock(note.durationMs)}</span>}
          </span>
          {status === "pending" && <Badge variant="info">{t("voice.status.pending")}</Badge>}
          {status === "waiting_provider" && <Badge variant="warning">{t("voice.status.waiting_provider")}</Badge>}
          {/* On the muted note background the danger tint falls just under 4.5:1: an opaque chip keeps the contrast. */}
          {status === "failed" && (
            <Badge variant="danger" className="bg-background dark:bg-background">
              {t("voice.status.failed")}
            </Badge>
          )}
        </p>
        {note.audioDeletedAt ? (
          <p className="text-xs text-muted-foreground">{t("voice.audioDeleted")}</p>
        ) : (
          <audio controls preload="none" src={`/api/voice-notes/${note.id}/audio`} aria-label={t("voice.playFrom", { author, date: whenFull })} className="h-10 w-full max-w-md" />
        )}
        {status === "done" && (note.body ? <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p> : <p className="text-sm text-muted-foreground">{t("voice.noSpeech")}</p>)}
        {status === "waiting_provider" && (
          <p className="text-xs text-text-secondary">
            {t.rich("voice.waitingHelp", { link: (chunks) => <Link href="/integrations" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link> })}
          </p>
        )}
        {status === "failed" && (
          <>
            <p className="text-sm text-destructive">{t(`voice.failures.${reason ?? "unknown"}`, { code: note.transcriptError ?? "" })}</p>
            {!note.audioDeletedAt && <RetryTranscription id={note.id} />}
          </>
        )}
        {children}
      </div>
      <DeleteVoiceNote id={note.id} label={t("voice.deleteFrom", { author, date: whenFull })} />
    </li>
  );
}
