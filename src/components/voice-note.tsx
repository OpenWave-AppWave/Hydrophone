import { inArray } from "drizzle-orm";
import { Mic } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { BlobAvatar } from "@/components/blob-avatar";
import { RecordingTranscript } from "@/components/insights/speaker-labels";
import type { ProposalView, RecordOptions } from "@/components/proposals/proposal-row";
import { ProposalsPanel } from "@/components/proposals/proposals-panel";
import { Badge } from "@/components/ui/badge";
import { DeleteVoiceNote, RerunExtraction, RetryTranscription } from "@/components/voice-note-actions";
import { type EXTRACTION_STATUSES, person, type TRANSCRIPT_STATUSES } from "@/db/schema";
import { fullName } from "@/lib/crm-input";
import { activeFieldsByEntity } from "@/lib/custom-fields";
import { db, withoutQueryValues } from "@/lib/db";
import { noteProposals } from "@/lib/extraction/read";
import type { Payload } from "@/lib/extraction/schema";
import { speakerChoices } from "@/lib/insights/labels";
import { readDiarization } from "@/lib/insights/schema";
import type { NoteParent } from "@/lib/notes";
import { stageLabels } from "@/lib/pipelines";

export type VoiceNoteData = {
  id: string;
  body: string | null;
  authorId: string | null;
  authorName: string | null;
  durationMs: number | null;
  transcriptStatus: (typeof TRANSCRIPT_STATUSES)[number] | null;
  transcriptError: string | null;
  audioDeletedAt: Date | null;
  extractionStatus: (typeof EXTRACTION_STATUSES)[number];
  extractionError: string | null;
  extractionVersion: number;
  noticeVersion?: number | null;
  diarization?: unknown;
};

const EXTRACT_FAILURES = new Set(["invalid_key", "quota_exceeded", "no_zdr_endpoint", "unreachable", "timeout", "model_not_found", "rate_limited", "bad_response", "invalid_output"]);
const RECORD_PATH: Partial<Record<ProposalView["kind"], string>> = {
  create_person: "/people/",
  update_person: "/people/",
  create_company: "/companies/",
  update_company: "/companies/",
  create_deal: "/deals/",
  update_deal: "/deals/",
  create_task: "/tasks/",
};

const FAILURES = new Set(["invalid_key", "quota_exceeded", "no_zdr_endpoint", "unreachable", "timeout", "model_not_found", "rate_limited", "bad_response", "audio_missing"]);
const clock = (ms: number) => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/**
 * A voice note on a timeline or in the Voice inbox: author, time and length, the recording (streamed only to members,
 * loaded when played), its transcription status and the transcript as plain text (SR-004). `canSuggest`: a language
 * model is configured, so a note without proposals offers to ask for them.
 */
export async function VoiceNote({
  note,
  when,
  whenFull,
  options,
  canSuggest = false,
  parent,
  children,
}: {
  note: VoiceNoteData;
  when: ReactNode;
  whenFull: string;
  options?: RecordOptions;
  canSuggest?: boolean;
  // 012: the record whose timeline shows it (the people a client label may name).
  parent?: NoteParent;
  children?: ReactNode;
}) {
  const t = await getTranslations();
  const author = note.authorName ?? t("notes.unknownAuthor");
  const recording = note.noticeVersion != null;
  const diarization = recording ? readDiarization(note.diarization) : null;
  let speakers: { choices: { id: string; label: string }[]; names: Record<string, string> } | null = null;
  if (diarization) {
    const choices = parent && !("companyId" in parent) ? await withoutQueryValues(speakerChoices({ dealId: "dealId" in parent ? parent.dealId : null, personId: "personId" in parent ? parent.personId : null })) : [];
    const labelled = Object.values(diarization.labels).flatMap((l) => (l.personId ? [l.personId] : []));
    const named = labelled.length ? await withoutQueryValues(db.select({ id: person.id, firstName: person.firstName, lastName: person.lastName }).from(person).where(inArray(person.id, labelled))) : [];
    speakers = { choices, names: Object.fromEntries(named.map((p) => [p.id, fullName(p)])) };
  }
  const status = note.transcriptStatus;
  const reason = note.transcriptError && (FAILURES.has(note.transcriptError) ? note.transcriptError : note.transcriptError.startsWith("http_") ? "http" : "unknown");
  const extraction = note.extractionStatus;
  const proposals =
    extraction === "proposed" || extraction === "applied" ? ((await withoutQueryValues(noteProposals(note.id))) as (Omit<ProposalView, "payload"> & { payload: Payload; resultId: string | null })[]) : [];
  const extractReason = note.extractionError && (EXTRACT_FAILURES.has(note.extractionError) ? note.extractionError : note.extractionError.startsWith("http_") ? "http" : "unknown");
  return (
    <li id={`note-${note.id}`} className="grid animate-enter scroll-mt-20 grid-cols-1 gap-3 rounded-md bg-muted/50 p-3 target:ring-2 target:ring-brand-ink">
      <div className="flex items-start gap-3">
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
            {recording && <Badge variant="neutral">{t("recordings.badge")}</Badge>}
            {status === "pending" && <Badge variant="info">{t("voice.status.pending")}</Badge>}
            {status === "waiting_provider" && <Badge variant="warning">{t("voice.status.waiting_provider")}</Badge>}
            {/* On the muted note background the danger tint falls just under 4.5:1: an opaque chip keeps the contrast. */}
            {status === "failed" && (
              <Badge variant="danger" className="bg-background dark:bg-background">
                {t("voice.status.failed")}
              </Badge>
            )}
          </p>
          {note.audioDeletedAt && <p className="text-xs text-muted-foreground">{t("voice.audioDeleted")}</p>}
          {diarization && speakers ? (
            <RecordingTranscript
              noteId={note.id}
              audio={note.audioDeletedAt ? null : `/api/voice-notes/${note.id}/audio`}
              audioLabel={t("voice.playFrom", { author, date: whenFull })}
              turns={diarization.turns}
              labels={diarization.labels}
              names={speakers.names}
              choices={speakers.choices}
            />
          ) : (
            !note.audioDeletedAt && <audio controls preload="none" src={`/api/voice-notes/${note.id}/audio`} aria-label={t("voice.playFrom", { author, date: whenFull })} className="h-10 w-full max-w-md" />
          )}
          {status === "done" && !diarization?.turns.length && (note.body ? <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p> : <p className="text-sm text-muted-foreground">{t("voice.noSpeech")}</p>)}
          {status === "waiting_provider" && (
            <p className="text-xs text-text-secondary">
              {t.rich(note.transcriptError === "needs_elevenlabs" ? "voice.errors.needs_elevenlabs" : "voice.waitingHelp", {
                link: (chunks) => <Link href="/integrations" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link>,
              })}
            </p>
          )}
          {status === "failed" && (
            <>
              <p className="text-sm text-destructive">{t(`voice.failures.${reason ?? "unknown"}`, { code: note.transcriptError ?? "" })}</p>
              {!note.audioDeletedAt && <RetryTranscription id={note.id} />}
            </>
          )}
          {status === "done" && extraction === "pending" && (
            <p>
              <Badge variant="info">{t("voice.proposals.finding")}</Badge>
            </p>
          )}
          {status === "done" && extraction === "failed" && (
            <>
              <p className="text-sm text-destructive">{t(`voice.proposals.failures.${extractReason ?? "unknown"}`, { code: note.extractionError ?? "" })}</p>
              <RerunExtraction id={note.id} />
            </>
          )}
          {status === "done" && extraction === "none" && canSuggest && note.body && <RerunExtraction id={note.id} first />}
          {status === "done" && extraction === "dismissed" && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs text-text-secondary">{t("voice.proposals.wasDismissed")}</p>
              <RerunExtraction id={note.id} />
            </div>
          )}
          {status === "done" && extraction === "applied" && (
            <div className="grid gap-1">
              <p className="text-xs font-medium text-text-secondary">{t("voice.proposals.changed")}</p>
              <ul className="grid gap-1 text-sm">
                {proposals
                  .filter((p) => p.status === "applied" && p.resultId)
                  .map((p) => {
                    const v = p.payload.values;
                    const name =
                      p.kind === "add_note" ? v.body : p.kind.startsWith("update") ? (p.targetId && p.payload.labels?.[p.targetId]) : (v.title ?? v.name ?? [v.firstName, v.lastName].filter(Boolean).join(" "));
                    const path = RECORD_PATH[p.kind];
                    return (
                      <li key={p.id} className="flex min-w-0 items-baseline gap-2">
                        <span className="shrink-0 text-text-secondary">{t(`voice.proposals.kinds.${p.kind}`)}</span>
                        {path ? (
                          <Link href={`${path}${p.resultId}`} className="truncate font-medium text-brand-ink underline-offset-4 hover:underline">
                            {name || t("voice.proposals.open")}
                          </Link>
                        ) : (
                          <span className="truncate">{name}</span>
                        )}
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}
          {children}
        </div>
        <DeleteVoiceNote id={note.id} label={t("voice.deleteFrom", { author, date: whenFull })} />
      </div>
      {/* Below the note at its full width: a phone has room for the fields only there. */}
      {status === "done" && extraction === "proposed" && proposals.length > 0 && (
        <ProposalsPanel
          key={note.extractionVersion}
          noteId={note.id}
          version={note.extractionVersion}
          proposals={proposals}
          options={options ?? { person: [], company: [], deal: [] }}
          customFields={await activeFieldsByEntity()}
          stages={[...(await stageLabels())].map(([id, s]) => ({ id, name: s.name, kind: s.kind, pipelineId: s.pipelineId, pipelineName: s.pipelineName, archived: s.archived }))}
        />
      )}
    </li>
  );
}
