import { randomUUID } from "node:crypto";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { accountEvent, appSetting, company, deal, liveSession, note, oceanInbox, person, transcribedTime, user, voiceProposal } from "@/db/schema";
import { aiConfig } from "@/lib/ai/settings";
import { AiError } from "@/lib/ai/providers";
import { forgetTranscript, keyterms, MAX_TERMS, OPENROUTER_MAX_AUDIO, openRouterDiarizes, transcribe } from "@/lib/ai/transcribe";
import type { AudioMime } from "@/lib/audio";
import { db } from "@/lib/db";
import { recordsRemain } from "@/lib/extraction/context";
import type { StoredProposal } from "@/lib/extraction/schema";
import { forgetSources } from "@/lib/insights/sources";
import { type NoteParent, voiceColumns } from "@/lib/notes";
import type { Subject } from "@/lib/queue";
import { adoptAudio, audioBlob, audioSize, deleteAudio, dropTemp, readAudio, saveAudio, strayRecordings } from "@/lib/recordings";
import { actorIsActive, type Allowed, isForeignKeyViolation } from "@/lib/team";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";

/**
 * Voice notes (005): the audio on the recordings volume, the row at once (status `pending`), the transcript later from
 * the worker. A voice note without a parent waits in the Voice inbox until a member assigns it.
 */
export const MAX_ATTEMPTS = 3;
/** Seconds of audio transcribed for one member in a Warsaw day. */
export const TRANSCRIBED_PER_DAY = 10 * 3600;
const transcribedOn = async (memberId: string, day: string) => (await db.select({ seconds: transcribedTime.seconds }).from(transcribedTime).where(and(eq(transcribedTime.memberId, memberId), eq(transcribedTime.day, day))))[0]?.seconds ?? 0;
// Worth another automatic try; anything else (a refused key, an unknown model, a 4xx) needs a person first.
export const RETRYABLE = /^(?:unreachable|timeout|rate_limited|http_408|http_5\d\d)$/;

/**
 * 011: a live note's transcript and final proposals, saved with the note in one step (FR-004); `proposals: null` when
 * the final live run failed, so the note waits for the 006 extraction instead.
 */
export type LiveNote = { sessionId: string; transcript: string; proposals: StoredProposal[] | null };
export type VoiceUpload = {
  clientId: string;
  parent: NoteParent | null;
  authorId: string;
  // 012: a recording arrives as a temporary file already on the volume (`receiveAudio`), a voice note as bytes.
  audio: ({ bytes: Uint8Array<ArrayBuffer> } | { temp: string }) & { mime: AudioMime; ext: string };
  durationMs: number;
  recordedAt?: Date;
  live?: LiveNote;
  // 012: the version of the recording notice the member confirmed: a recording of a whole conversation.
  notice?: number;
  /** Asked when the note is saved: an upload may take over an hour. */
  allowed?: Allowed;
};

export const voiceNoteByClientId = async (clientId: string) => (await db.select({ id: note.id }).from(note).where(eq(note.clientId, clientId)))[0];

/**
 * Stores the file and the note. Idempotent by the browser's `clientId`: a repeated upload (a lost answer, a second tab)
 * returns the first note and `created: false`. A company or deal deleted meanwhile puts the note into the Voice inbox; a
 * note of a deleted person and a recording (012) never go there: ParentGone, and its file is removed. A live note (011) is stored transcribed, with
 * its proposals and the link from its live session, in the same transaction.
 */
export async function createVoiceNote({ clientId, parent, authorId, audio, durationMs, recordedAt, live, notice, allowed }: VoiceUpload): Promise<{ id: string; created: boolean; live: boolean }> {
  const existing = await voiceNoteByClientId(clientId);
  if (existing) {
    if ("temp" in audio) await dropTemp(audio.temp);
    return { id: existing.id, created: false, live: false };
  }
  // Deleted here while the device still held it (migration 0040): taken, so that the device lets go of it, and not saved.
  if (await db.$count(oceanInbox, and(eq(oceanInbox.sourceId, clientId), eq(oceanInbox.eventId, "note_deleted")))) {
    if ("temp" in audio) await dropTemp(audio.temp);
    return { id: clientId, created: false, live: false };
  }
  // The device's clock is trusted only within reason: not in the future, not before the retention window.
  const now = Date.now();
  const earliest = now - ((await recordingRetention()).days ?? 3650) * 86_400_000;
  const recorded = recordedAt && !Number.isNaN(recordedAt.getTime()) ? new Date(Math.min(now, Math.max(earliest, recordedAt.getTime()))) : null;
  const id = randomUUID();
  const audioPath = `${id}.${audio.ext}`;
  if ("temp" in audio) await adoptAudio(audio.temp, audioPath);
  else await saveAudio(audioPath, audio.bytes);
  const proposals = live?.proposals;
  const transcript = (attach: LiveNote | undefined) =>
    attach
      ? {
          body: attach.transcript,
          transcriptStatus: "done" as const,
          extractionStatus: proposals === null ? (attach.transcript.trim() ? ("pending" as const) : ("none" as const)) : proposals?.length ? ("proposed" as const) : ("none" as const),
          extractionVersion: proposals?.length ? 1 : 0,
        }
      : { transcriptStatus: "pending" as const };
  const row = { id, clientId, authorId, kind: "voice" as const, audioPath, audioMime: audio.mime, durationMs, recordedAt: recorded, noticeVersion: notice ?? null };
  const insert = (withParent: boolean, attach: LiveNote | undefined) =>
    db.transaction(async (tx) => {
      if (allowed && !(await allowed(tx))) throw new SignedOut();
      const rows = await tx
        .insert(note)
        .values({ ...row, ...(withParent && parent), ...transcript(attach) })
        .onConflictDoNothing({ target: note.clientId })
        .returning({ id: note.id });
      if (rows.length && attach) {
        // One live session, one note: a second upload naming the same session gets no transcript from it.
        const [linked] = await tx
          .update(liveSession)
          .set({ noteId: id })
          .where(and(eq(liveSession.id, attach.sessionId), eq(liveSession.memberId, authorId), isNull(liveSession.noteId)))
          .returning({ id: liveSession.id });
        if (!linked) throw new LiveTaken();
        // One of its records was deleted meanwhile: the note is transcribed and read anew, like one without a live session.
        if (proposals?.length && !(await recordsRemain(tx, proposals))) throw new LiveTaken();
        if (proposals?.length) await tx.insert(voiceProposal).values(proposals.map((p) => ({ noteId: id, position: p.position, kind: p.kind, targetId: p.targetId, payload: p.payload, candidates: p.candidates })));
      }
      return { rows, live: Boolean(rows.length && attach) };
    });
  const attempt = async (attach: LiveNote | undefined) => {
    try {
      return await insert(Boolean(parent), attach);
    } catch (error) {
      if (!parent || !isForeignKeyViolation(error)) throw error;
      // A deleted person does not come back by a note that still waited on a device.
      if (notice !== undefined || "personId" in parent) throw new ParentGone();
      return insert(false, attach);
    }
  };
  try {
    let inserted;
    try {
      inserted = await attempt(live);
    } catch (error) {
      if (!(error instanceof LiveTaken)) throw error;
      inserted = await attempt(undefined);
    }
    if (inserted.rows.length) return { id, created: true, live: inserted.live };
  } catch (error) {
    await deleteAudio(audioPath);
    throw error;
  }
  // The same note arrived twice at once: the other request stored it.
  await deleteAudio(audioPath);
  return { id: (await voiceNoteByClientId(clientId)).id, created: false, live: false };
}

/**
 * 012: bytes of recordings (or voice notes) this member stored since Warsaw midnight whose audio is still kept, for the daily quota
 * (SR-007). shortcut: sizes from the files (a member stores a few a day); add a column if that ever grows.
 */
export async function recordingBytesToday(memberId: string, kind: "voice" | "conversation" = "conversation", now = new Date()) {
  const rows = await db
    .select({ audioPath: note.audioPath })
    .from(note)
    .where(and(eq(note.authorId, memberId), eq(note.kind, "voice"), (kind === "voice" ? isNull : isNotNull)(note.noticeVersion), isNull(note.audioDeletedAt), gte(note.createdAt, warsawMidnight(warsawToday(now)))));
  let total = 0;
  for (const r of rows) if (r.audioPath) total += await audioSize(r.audioPath);
  return total;
}

class LiveTaken extends Error {}
export class ParentGone extends Error {}
export class SignedOut extends Error {}

/** The file of a voice note, or of a recording a connected app sent (017): its stored name and type, or null (no such note, or the audio is gone). */
export async function voiceAudio(id: string) {
  const [row] = await db
    .select({ audioPath: note.audioPath, audioMime: note.audioMime })
    .from(note)
    .where(and(eq(note.id, id), inArray(note.kind, ["voice", "recording"]), isNull(note.audioDeletedAt)));
  return row?.audioPath && row.audioMime ? { path: row.audioPath, mime: row.audioMime } : null;
}

const noParent = and(isNull(note.personId), isNull(note.companyId), isNull(note.dealId));

/** Voice notes without a record and those whose transcription failed, newest first, with their record's name. */
export function voiceInbox() {
  return db
    .select({
      id: note.id,
      body: note.body,
      createdAt: note.createdAt,
      authorId: note.authorId,
      authorName: user.name,
      ...voiceColumns,
      personId: note.personId,
      personName: sql<string | null>`concat_ws(' ', ${person.firstName}, ${person.lastName})`,
      companyId: note.companyId,
      companyName: company.name,
      dealId: note.dealId,
      dealTitle: deal.title,
    })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .leftJoin(person, eq(person.id, note.personId))
    .leftJoin(company, eq(company.id, note.companyId))
    .leftJoin(deal, eq(deal.id, note.dealId))
    .where(and(eq(note.kind, "voice"), or(noParent, eq(note.transcriptStatus, "failed"))))
    .orderBy(desc(note.createdAt), desc(note.id))
    // shortcut: the newest 100 only; page the inbox if a team ever leaves more unsorted.
    .limit(100);
}

/** Gives an unassigned voice note its person, company or deal; false when the note or the record is gone. */
export async function assignVoiceNote(id: string, parent: NoteParent) {
  try {
    const rows = await db
      .update(note)
      .set(parent)
      .where(and(eq(note.id, id), eq(note.kind, "voice"), noParent))
      .returning({ id: note.id });
    return rows.length > 0;
  } catch (error) {
    if (isForeignKeyViolation(error)) return false;
    throw error;
  }
}

/**
 * Deletes the note and its file at once (no Undo: the audio cannot come back); null when it was gone. Analyses that
 * cited it are cleared in the same transaction (FR-008): the caller queues them again.
 */
export async function deleteVoiceNote(id: string): Promise<{ purged: Subject[] } | null> {
  const deleted = await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(note)
      .where(and(eq(note.id, id), eq(note.kind, "voice")))
      .returning({ audioPath: note.audioPath });
    return row ? { row, purged: await forgetSources(tx, [id]) } : null;
  });
  if (deleted?.row.audioPath) await deleteAudio(deleted.row.audioPath);
  return deleted && { purged: deleted.purged };
}

/** A failed note goes back to `pending` with fresh attempts; the caller queues it (a recording on its own queue). */
export async function retryTranscription(id: string) {
  const [row] = await db
    .update(note)
    .set({ transcriptStatus: "pending", transcriptError: null, attempts: 0 })
    .where(and(eq(note.id, id), eq(note.kind, "voice"), eq(note.transcriptStatus, "failed"), isNull(note.audioDeletedAt)))
    .returning({ id: note.id, noticeVersion: note.noticeVersion });
  return row ? { id: row.id, conversation: row.noticeVersion !== null } : null;
}

/**
 * Notes still to transcribe, for queueing again when a provider is configured, at worker start and daily. Waiting
 * notes show "Transcribing…" again at once; the job puts them back to waiting if there is still no provider.
 */
export async function resumeTranscriptions() {
  await db.update(note).set({ transcriptStatus: "pending" }).where(and(eq(note.kind, "voice"), eq(note.transcriptStatus, "waiting_provider")));
  const rows = await db
    .select({ id: note.id, noticeVersion: note.noticeVersion })
    .from(note)
    .where(and(eq(note.kind, "voice"), eq(note.transcriptStatus, "pending")));
  return rows.map((r) => ({ id: r.id, conversation: r.noticeVersion !== null }));
}

/** Notes whose extraction was queued but never finished (a worker stopped meanwhile), for queueing again. */
export async function resumeExtractions() {
  const rows = await db
    .select({ id: note.id })
    .from(note)
    .where(and(eq(note.kind, "voice"), eq(note.extractionStatus, "pending")));
  return rows.map((r) => r.id);
}

/** Names of the most recently changed people and companies, to bias recognition towards them (`keyterms` caps them). */
export async function recentNames() {
  const [people, companies] = await Promise.all([
    db.select({ first: person.firstName, last: person.lastName, at: person.updatedAt }).from(person).orderBy(desc(person.updatedAt)).limit(MAX_TERMS),
    db.select({ name: company.name, at: company.updatedAt }).from(company).orderBy(desc(company.updatedAt)).limit(MAX_TERMS),
  ]);
  return [...people.map((p) => ({ name: [p.first, p.last].filter(Boolean).join(" "), at: p.at })), ...companies]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .map((n) => n.name);
}

const fail = (id: string, code: string) =>
  db.update(note).set({ transcriptStatus: "failed", transcriptError: code }).where(eq(note.id, id));

/**
 * The worker's `transcribe` job. Safe to run twice: only `pending` or `waiting_provider` notes are worked on, each run
 * claims one of at most 3 attempts. Throws (so pg-boss retries) only for a failure worth retrying with attempts left.
 */
export async function transcribeVoiceNote(id: string): Promise<"done" | "waiting_provider" | "failed" | "skipped"> {
  const [row] = await db
    .select({
      status: note.transcriptStatus,
      attempts: note.attempts,
      audioPath: note.audioPath,
      audioMime: note.audioMime,
      audioDeletedAt: note.audioDeletedAt,
      noticeVersion: note.noticeVersion,
      authorId: note.authorId,
      durationMs: note.durationMs,
      locale: user.locale,
    })
    .from(note)
    .leftJoin(user, eq(user.id, note.authorId))
    .where(and(eq(note.id, id), eq(note.kind, "voice")));
  if (!row || (row.status !== "pending" && row.status !== "waiting_provider")) return "skipped";
  if (!row.audioPath || !row.audioMime || row.audioDeletedAt) {
    await fail(id, "audio_missing");
    return "failed";
  }
  // The provider bills time, and how long a file is shows only in its answer: at most one goes over the limit.
  const day = warsawToday(new Date());
  if (row.authorId && (await transcribedOn(row.authorId, day)) >= TRANSCRIBED_PER_DAY) {
    await fail(id, "minutes_used_up");
    return "failed";
  }
  const { stt } = await aiConfig();
  const wait = async (error: string | null) => {
    await db.update(note).set({ transcriptStatus: "waiting_provider", transcriptError: error }).where(and(eq(note.id, id), eq(note.transcriptStatus, row.status!)));
    return "waiting_provider" as const;
  };
  if (!stt.key) return wait(null);
  const target = { provider: stt.provider, key: stt.key, eu: stt.eu };
  // 012: a recording of a whole conversation goes only to the transcription function the team chose, and only if it
  // separates speakers: ElevenLabs, or an OpenRouter model that lists `diarize`, within OpenRouter's 25 MB (FR-010).
  const conversation = row.noticeVersion !== null;
  if (conversation && stt.provider === "openrouter") {
    let fits: boolean;
    try {
      fits = (await audioSize(row.audioPath)) <= OPENROUTER_MAX_AUDIO && (await openRouterDiarizes(target, stt.model));
    } catch (error) {
      if (!(error instanceof AiError)) throw error;
      if (RETRYABLE.test(error.code)) throw error;
      fits = false;
    }
    if (!fits) return wait("needs_elevenlabs");
  }
  const [claimed] = await db
    .update(note)
    .set({ transcriptStatus: "pending", attempts: sql`${note.attempts} + 1` })
    .where(and(eq(note.id, id), inArray(note.transcriptStatus, ["pending", "waiting_provider"]), lt(note.attempts, MAX_ATTEMPTS)))
    .returning({ attempts: note.attempts });
  if (!claimed) {
    // Attempts used up by runs that died without recording a result (a crash, a database error).
    await db.update(note).set({ transcriptStatus: "failed", transcriptError: sql`coalesce(${note.transcriptError}, 'unknown')` }).where(and(eq(note.id, id), eq(note.transcriptStatus, "pending")));
    return "failed";
  }

  const spent = async (durationMs: number) => {
    if (!row.authorId) return;
    const seconds = Math.ceil(durationMs / 1000);
    await db
      .insert(transcribedTime)
      .values({ memberId: row.authorId, day, seconds })
      .onConflictDoUpdate({ target: [transcribedTime.memberId, transcribedTime.day], set: { seconds: sql`transcribed_time.seconds + ${seconds}` } });
  };
  let transcript;
  try {
    const [audio, names] = await Promise.all([conversation ? audioBlob(row.audioPath, row.audioMime) : readAudio(row.audioPath), recentNames()]);
    transcript = await transcribe(target, stt.model, { audio, mime: row.audioMime as AudioMime, language: row.locale === "en" ? "en" : "pl", keyterms: keyterms(names) }, { diarize: conversation });
  } catch (error) {
    const code = error instanceof AiError ? error.code : (error as NodeJS.ErrnoException).code === "ENOENT" ? "audio_missing" : null;
    if (!code) throw error;
    // Given up on here, but perhaps worked on and billed there.
    if (code === "timeout" || code === "bad_response") await spent(row.durationMs ?? 0);
    const final = claimed.attempts >= MAX_ATTEMPTS || !RETRYABLE.test(code);
    await db.update(note).set({ transcriptStatus: final ? "failed" : "pending", transcriptError: code }).where(eq(note.id, id));
    if (!final) throw error;
    return "failed";
  }
  // Without the provider's own count: the last word, or what the browser measured, whichever is longer.
  await spent(transcript.durationMs ?? Math.max((transcript.turns?.at(-1)?.end ?? 0) * 1000, row.durationMs ?? 0));
  await db
    .update(note)
    .set({
      body: transcript.text,
      transcriptStatus: "done",
      transcriptError: null,
      // The worker then queues the extraction of proposed CRM changes (006); never by itself for a recording (FR-012).
      extractionStatus: transcript.text && !conversation ? "pending" : "none",
      ...(conversation && { diarization: { turns: transcript.turns ?? [], labels: {} } }),
      ...(transcript.durationMs !== null && { durationMs: transcript.durationMs }),
    })
    .where(and(eq(note.id, id), eq(note.transcriptStatus, "pending")));
  // Only once the transcript is safe here.
  if (transcript.transcriptionId) await forgetTranscript(target, transcript.transcriptionId);
  return "done";
}

export const DEFAULT_RETENTION_DAYS = 30;
export const retentionSchema = z.object({ days: z.number().int().min(1).max(3650).nullable() });

/** How long recordings are kept: days, or null for forever; 30 days until a member changes it. */
export async function recordingRetention() {
  const [row] = await db
    .select({ value: appSetting.value, updatedAt: appSetting.updatedAt, updatedBy: user.name })
    .from(appSetting)
    .leftJoin(user, eq(user.id, appSetting.updatedById))
    .where(eq(appSetting.name, "recording_retention"));
  const parsed = row ? retentionSchema.safeParse(JSON.parse(row.value)) : undefined;
  return { days: parsed?.success ? parsed.data.days : DEFAULT_RETENTION_DAYS, updatedAt: row?.updatedAt, updatedBy: row?.updatedBy };
}

export async function saveRecordingRetention(days: number | null, memberId: string, allowed: Allowed = (tx) => actorIsActive(tx, memberId)) {
  return db.transaction(async (tx) => {
    if (!(await allowed(tx))) return false;
    const row = { value: JSON.stringify({ days }), updatedById: memberId, updatedAt: new Date() };
    await tx.insert(appSetting).values({ name: "recording_retention", ...row }).onConflictDoUpdate({ target: appSetting.name, set: row });
    await tx.insert(accountEvent).values({ type: "recording_retention_saved", actorId: memberId, detail: days === null ? "forever" : `${days} days` });
    return true;
  });
}

/**
 * The daily cleanup: deletes audio older than the retention (transcripts stay) and files without a note (their note or
 * its record was deleted). The retention holds for every note: one not transcribed by then fails as `audio_missing`.
 */
export async function cleanupRecordings(now = new Date()) {
  const { days } = await recordingRetention();
  let expired = 0;
  if (days !== null) {
    const rows = await db
      .select({ id: note.id, audioPath: note.audioPath })
      .from(note)
      .where(
        and(
          // A received one (017) once it is here: before that it is given up after a day.
          or(eq(note.kind, "voice"), and(eq(note.kind, "recording"), isNotNull(note.audioPath))),
          isNull(note.audioDeletedAt),
          lt(note.createdAt, new Date(now.getTime() - days * 86_400_000)),
        ),
      );
    for (const row of rows) {
      if (row.audioPath) await deleteAudio(row.audioPath);
      await db
        .update(note)
        .set({
          audioDeletedAt: now,
          transcriptStatus: sql`case when ${note.transcriptStatus} = 'done' then 'done' when ${note.kind} = 'voice' then 'failed' end`,
          transcriptError: sql`case when ${note.transcriptStatus} = 'done' then ${note.transcriptError} when ${note.kind} = 'voice' then 'audio_missing' end`,
        })
        .where(eq(note.id, row.id));
      expired += 1;
    }
  }
  const stray = await strayRecordings(async (ids) => {
    const kept = ids.length ? await db.select({ id: note.id }).from(note).where(and(inArray(note.id, ids), isNull(note.audioDeletedAt))) : [];
    return new Set(kept.map((r) => r.id));
  }, new Date(now.getTime() - 3_600_000));
  return { expired, stray };
}
