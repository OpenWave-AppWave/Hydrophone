import { createHash } from "node:crypto";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { externalRef, note, oceanOutbox, person } from "@/db/schema";
import { sniffMedia } from "@/lib/audio";
import { MAX } from "@/lib/crm-input";
import { db } from "@/lib/db";
import type { Diarization } from "@/lib/insights/schema";
import { fetchFilePart } from "@/lib/ocean/client";
import { type EventData, FILE_PART_BYTES, MAX_TRANSCRIPT_BYTES, transcript } from "@/lib/ocean/contract";
import { type ReceivedRecording, saveReceived } from "@/lib/received";
import { adoptPart, audioSize, deleteAudio, freeBytes, openPart, partDigest } from "@/lib/recordings";
import type { Tx } from "@/lib/team";
import { warsawMidnight, warsawToday } from "@/lib/warsaw";
import { peerOf } from "./connections";
import { type Reply, refused } from "./inbox";
import { client } from "./peer";
import { actorOf, dateOr, lockRef, oneLine, type Sender, SENDS } from "./receive";

// 017 (US9): recordings of a lead another app sent. The event says what there is; the worker fetches the file in parts,
// checks it and tells the source how it ended (K36). Limits of their own (FR-045); one file is at most 1 GB (contract).
const DAILY_BYTES = 5 * 1024 ** 3;
/** Never less than this stays free on the volume. */
export const FLOOR_BYTES = 1024 ** 3;
const GIVE_UP_MS = 24 * 3_600_000;
const ROUND_MS = 10 * 60_000;

const spoken = ({ text, segments }: { text: string; segments: { speaker: number | null; start: number; end: number; text: string }[] | null }): { body: string; diarization: Diarization | null } => ({
  body: text,
  diarization: segments?.length ? { turns: segments.map((s) => ({ ...s, speaker: s.speaker === null ? "unknown" : `speaker_${s.speaker - 1}` })), labels: {} } : null,
});
const patch = (facts: Partial<ReceivedRecording>) => ({ received: sql`${note.received} || ${JSON.stringify(facts)}::jsonb` });
const of = (id: string) => and(eq(note.id, id), eq(note.kind, "recording"));

/** Tells the source that its recording is here, or why not. */
const report = (tx: Tx, connectionId: string, noteId: string, recordingId: string, code: string | null) =>
  tx.insert(oceanOutbox).values({ connectionId, type: "recording.status", subjectType: "recording", subjectId: noteId, params: { recordingId, code }, occurredAt: new Date(), nextAttemptAt: new Date() });

/** `recording.send`: an entry with the person at once, its file later. The same recording again never makes a second one. */
export async function receiveRecording(tx: Tx, from: Sender, data: EventData<"recording.send">, sentBy: string | null, occurredAt: string): Promise<Reply<Record<string, never>>> {
  const { ref, recording } = data;
  if (ref.type !== SENDS[from.app]) return refused(400, "invalid");
  const done = { ok: true, value: {} } as const;
  await lockRef(tx, from.id, ref);
  await lockRef(tx, from.id, { type: "recording", id: recording.id });
  const links = await tx
    .select({ type: externalRef.remoteType, localId: externalRef.localId, erasedAt: externalRef.erasedAt, status: sql<{ erasedBy?: string } | null>`${externalRef.status}` })
    .from(externalRef)
    .where(and(eq(externalRef.connectionId, from.id), sql`(${externalRef.remoteType}, ${externalRef.remoteId}) in ((${ref.type}, ${ref.id}), ('person', ${ref.id}), ('recording', ${recording.id}))`));
  const [lead, who, known] = [ref.type, "person", "recording"].map((type) => links.find((l) => l.type === type));
  if (known?.erasedAt || who?.erasedAt || who?.status?.erasedBy) return refused(409, "erased_here");
  if (!who || !lead) return refused(404, "not_found");
  if (!(await tx.select({ id: person.id }).from(person).where(eq(person.id, who.localId)).for("key share")).length) return refused(409, "erased_here");

  const day = warsawMidnight(warsawToday(new Date())).toISOString();
  const [{ used }] = await tx
    .select({ used: sql<string>`coalesce(sum((${note.received}->>'sizeBytes')::bigint), 0)` })
    .from(note)
    .innerJoin(externalRef, and(eq(externalRef.localId, note.id), eq(externalRef.localType, "note"), eq(externalRef.connectionId, from.id)))
    .where(and(eq(note.kind, "recording"), sql`${note.received}->>'askedAt' >= ${day}`, sql`${note.received}->>'state' <> 'failed'`));
  const over = Number(used) + recording.sizeBytes > DAILY_BYTES;
  const received: ReceivedRecording = {
    type: "recording",
    dealId: lead.localId,
    sentBy: oneLine(sentBy) || null,
    fileName: oneLine(recording.fileName, MAX.title) || "recording",
    declared: oneLine(recording.mime, 100),
    sizeBytes: recording.sizeBytes,
    sha256: recording.sha256,
    transcriptFile: data.transcriptFile,
    summary: data.summary,
    askedAt: new Date().toISOString(),
    state: over ? "failed" : "waiting",
    error: over ? "daily_limit" : null,
  };
  const extra = { ...(data.transcript ? spoken(data.transcript) : { body: "", diarization: null }), durationMs: recording.durationMs, recordedAt: new Date(dateOr(recording.occurredAt, occurredAt)) };
  if (known) {
    const [row] = await tx.select({ received: note.received }).from(note).where(of(known.localId)).for("update");
    if (!row) return refused(409, "erased_here");
    const { state } = row.received as ReceivedRecording;
    // Here already: said again, for a source that lost the first answer. On its way: nothing to add.
    if (state === "ready") await report(tx, from.id, known.localId, recording.id, null);
    if (state !== "failed") return done;
    await tx.update(note).set({ received, ...extra }).where(of(known.localId));
    if (over) await report(tx, from.id, known.localId, recording.id, received.error);
    return done;
  }
  const id = await saveReceived(tx, actorOf(from), who.localId, received, extra);
  await tx.insert(externalRef).values({ connectionId: from.id, remoteType: "recording", remoteId: recording.id, localType: "note", localId: id });
  if (over) await report(tx, from.id, id, recording.id, received.error);
  return done;
}

/** Every minute (worker, one run at a time): fetches what waits, oldest first. Continues where it stopped. */
export async function downloadRecordings(): Promise<{ ready: number; failed: number }> {
  const until = Date.now() + ROUND_MS;
  const count = { ready: 0, failed: 0 };
  const waiting = await db.select({ id: note.id }).from(note).where(and(eq(note.kind, "recording"), sql`${note.received}->>'state' in ('waiting', 'loading')`)).orderBy(asc(sql`${note.received}->>'askedAt'`));
  for (const { id } of waiting) {
    if (Date.now() >= until) break;
    try {
      const outcome = await fetchOne(id, until);
      if (outcome) count[outcome]++;
    } catch (error) {
      // Never the message: it could carry a name. The next round tries again.
      console.error(`ocean-files: failed (${error instanceof Error ? error.name : "unknown"})`);
    }
  }
  return count;
}

async function fetchOne(id: string, until: number): Promise<"ready" | "failed" | null> {
  const load = async () => {
    const [row] = await db
      .select({ received: note.received, connectionId: externalRef.connectionId, recordingId: externalRef.remoteId })
      .from(note)
      .innerJoin(externalRef, and(eq(externalRef.localId, note.id), eq(externalRef.remoteType, "recording")))
      .where(and(of(id), sql`${note.received}->>'state' in ('waiting', 'loading')`));
    return row ? { ...row, facts: row.received as ReceivedRecording } : null;
  };
  const first = await load();
  if (!first) return null;
  const { facts, connectionId, recordingId } = first;
  const part = `${id}.part`;
  /** Only while it is still wanted: deleted meanwhile, its file goes too. */
  const settle = async (change: Partial<typeof note.$inferInsert>, now: Partial<ReceivedRecording>, code: string | null) => {
    const kept = await db.transaction(async (tx) => {
      const rows = await tx.update(note).set({ ...change, ...patch(now) }).where(of(id)).returning({ id: note.id });
      if (rows.length) await report(tx, connectionId, id, recordingId, code);
      return rows.length > 0;
    });
    if (!kept && change.audioPath) await deleteAudio(change.audioPath);
    return kept;
  };
  const fail = async (code: string) => {
    await deleteAudio(part);
    return (await settle({}, { state: "failed", error: code }, code)) ? ("failed" as const) : null;
  };
  /** Not now: the source is away, or there is no room. After a day it is given up. */
  const later = async (code: string) => {
    if (Date.now() - Date.parse(facts.askedAt) > GIVE_UP_MS) return fail(code === "no_space" ? code : "failed");
    await db.update(note).set(patch({ state: "waiting", error: code === "no_space" ? code : "source_away" })).where(of(id));
    return null;
  };
  const peer = await peerOf(connectionId);
  if (!peer) return later("closed");

  await db.update(note).set(patch({ state: "loading", error: null })).where(of(id));
  let offset = await audioSize(part);
  if (offset > facts.sizeBytes) offset = 0;
  while (offset < facts.sizeBytes) {
    if (Date.now() >= until) return null;
    if (!(await load())) {
      await deleteAudio(part);
      return null;
    }
    if ((await freeBytes()) - (facts.sizeBytes - offset) < FLOOR_BYTES) return later("no_space");
    // Cut to what is known to be whole: an interrupted part may have left more.
    const file = await openPart(id, offset);
    const room = Math.min(FILE_PART_BYTES, facts.sizeBytes - offset);
    let size = 0;
    let failure: "too_large" | "no_space" | null = null;
    const got = await fetchFilePart(client, peer, { recordingId, file: "recording", offset }, async (chunk) => {
      size += chunk.length;
      if (size > room) {
        failure = "too_large";
        throw new Error("too large");
      }
      await file.appendFile(chunk).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOSPC") failure = "no_space";
        throw error;
      });
    }).finally(() => file.close());
    if (failure === "too_large") return fail(failure);
    if (!got.ok) {
      // The next round starts from the last whole part.
      await openPart(id, offset).then((h) => h.close());
      if (got.error === "refused" && got.code === "not_found") return fail("source_missing");
      return later(failure ?? got.error);
    }
    // The file there ends sooner than it was announced.
    if (got.size === 0) return fail("checksum_mismatch");
    offset += got.size;
  }
  const { sha256, head } = await partDigest(id);
  if (sha256 !== facts.sha256) return fail("checksum_mismatch");
  const media = sniffMedia(head, facts.declared);
  if (!media) return fail("unsupported_type");
  let words = {};
  if (facts.transcriptFile) {
    const text = await fetchTranscript(peer, recordingId, facts.transcriptFile);
    if (typeof text === "string") return text === "later" ? later("source_away") : fail(text);
    words = spoken(text);
  }
  await adoptPart(id, media.ext);
  const saved = await settle({ ...words, audioPath: `${id}.${media.ext}`, audioMime: media.mime }, { state: "ready", error: null, transcriptFile: null }, null);
  return saved ? "ready" : null;
}

/** The transcript as a second file (at most 10 MB, so it fits in memory). */
async function fetchTranscript(peer: Parameters<typeof fetchFilePart>[1], recordingId: string, { sizeBytes, sha256 }: { sizeBytes: number; sha256: string }) {
  if (sizeBytes > MAX_TRANSCRIPT_BYTES) return "too_large";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < sizeBytes) {
    const before = { size, chunks: chunks.length };
    const got = await fetchFilePart(client, peer, { recordingId, file: "transcript", offset: size }, async (chunk) => {
      size += chunk.length;
      if (size > sizeBytes) throw new Error("too large");
      chunks.push(chunk);
    });
    if (size > sizeBytes) return "too_large";
    if (!got.ok) return got.error === "refused" && got.code === "not_found" ? "source_missing" : "later";
    if (size === before.size) return "checksum_mismatch";
  }
  const bytes = Buffer.concat(chunks);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) return "checksum_mismatch";
  try {
    return transcript.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    return "unsupported_type";
  }
}

/** A member lets analyses read what was said in this recording (FR-048); who and when is kept with it. */
export async function allowAnalysis(member: { id: string; name: string }, noteId: string): Promise<boolean> {
  const rows = await db
    .update(note)
    .set(patch({ aiAllowedAt: new Date().toISOString(), aiAllowedById: member.id, aiAllowedBy: member.name }))
    .where(and(of(noteId), ne(note.body, ""), sql`${note.received}->>'aiAllowedAt' is null`))
    .returning({ id: note.id });
  return rows.length > 0;
}
