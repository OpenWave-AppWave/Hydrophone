import { createHash } from "node:crypto";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { appConnection, externalRef, note, oceanOutbox, person } from "@/db/schema";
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
/** One file's share of a round: a slow one goes on in the next round, after the others had their turn. */
const SHARE_MS = 3 * 60_000;
/** Far beyond two hours of talk; the page shows all of it. */
export const MAX_TURNS = 10_000;
const MAX_WORDS = 1_000_000;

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
  if (known?.erasedAt || lead?.erasedAt || who?.erasedAt || who?.status?.erasedBy) return refused(409, "erased_here");
  if (!who || !lead) return refused(404, "not_found");
  if (!(await tx.select({ id: person.id }).from(person).where(eq(person.id, who.localId)).for("key share")).length) return refused(409, "erased_here");

  const [before] = known ? await tx.select({ received: note.received, personId: note.personId }).from(note).where(of(known.localId)).for("update") : [];
  if (known && !before) return refused(409, "erased_here");
  const held = before && (before.received as ReceivedRecording);
  // One conversation belongs to one lead.
  if (held && (before.personId !== who.localId || held.dealId !== lead.localId)) return refused(400, "invalid");
  // Here already: said again, for a source that lost the first answer. On its way: nothing to add.
  if (known && held?.state === "ready") await report(tx, from.id, known.localId, recording.id, null);
  if (held && held.state !== "failed") return done;

  // One count at a time, or many sent at once would each find room.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ocean_files:${from.id}`}, 0))`);
  const day = warsawMidnight(warsawToday(new Date())).toISOString();
  const [{ used }] = await tx
    .select({ used: sql<string>`coalesce(sum((${note.received}->>'dayBytes')::bigint), 0)` })
    .from(note)
    .innerJoin(externalRef, and(eq(externalRef.localId, note.id), eq(externalRef.localType, "note"), eq(externalRef.connectionId, from.id)))
    .where(and(eq(note.kind, "recording"), sql`${note.received}->>'askedAt' >= ${day}`));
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
    dayBytes: (held && held.askedAt >= day ? held.dayBytes : 0) + (over ? 0 : recording.sizeBytes),
    state: over ? "failed" : "waiting",
    error: over ? "daily_limit" : null,
  };
  const extra = { ...(data.transcript ? spoken(data.transcript) : { body: "", diarization: null }), durationMs: recording.durationMs, recordedAt: new Date(dateOr(recording.occurredAt, occurredAt)) };
  if (known) {
    await tx.update(note).set({ received, ...extra }).where(of(known.localId));
    if (over) await report(tx, from.id, known.localId, recording.id, received.error);
    return done;
  }
  const id = await saveReceived(tx, actorOf(from), who.localId, received, extra);
  await tx.insert(externalRef).values({ connectionId: from.id, remoteType: "recording", remoteId: recording.id, localType: "note", localId: id });
  if (over) await report(tx, from.id, id, recording.id, received.error);
  return done;
}

/** Every minute (worker): fetches what waits, the longest untried first. Continues where it stopped. */
export const downloadRecordings = () =>
  // Held for the whole round: another worker (a deploy) must not write to the same files.
  db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ mine: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended('ocean_files', 0)) as mine`);
    return rows[0].mine ? round() : { ready: 0, failed: 0 };
  });

async function round(): Promise<{ ready: number; failed: number }> {
  const until = Date.now() + ROUND_MS;
  const count = { ready: 0, failed: 0 };
  const waiting = await db.select({ id: note.id, from: externalRef.connectionId }).from(note).innerJoin(externalRef, and(eq(externalRef.localId, note.id), eq(externalRef.remoteType, "recording"))).where(and(eq(note.kind, "recording"), sql`${note.received}->>'state' in ('waiting', 'loading')`)).orderBy(asc(sql`coalesce(${note.received}->>'triedAt', ${note.received}->>'askedAt')`));
  // Each app has a line of its own: what one sent does not hold up the other.
  await Promise.all(
    Map.groupBy(waiting, (w) => w.from).values().map(async (line) => {
      for (const { id } of line) {
        if (Date.now() >= until) break;
        try {
          const outcome = await fetchOne(id, Math.min(until, Date.now() + SHARE_MS));
          if (outcome) count[outcome]++;
        } catch (error) {
          // Never the message: it could carry a name. The next round tries again.
          console.error(`ocean-files: failed (${error instanceof Error ? error.name : "unknown"})`);
        }
      }
    }),
  );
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
  // As it was asked for: not one that ended, or was sent again, meanwhile.
  const current = and(of(id), sql`${note.received}->>'state' in ('waiting', 'loading') and ${note.received}->>'askedAt' = ${facts.askedAt}`);
  /** Only while it is still wanted: deleted meanwhile, its file goes too. */
  const settle = async (change: Partial<typeof note.$inferInsert>, now: Partial<ReceivedRecording>, code: string | null) => {
    const kept = await db.transaction(async (tx) => {
      // What an app that was disconnected meanwhile sent is not taken in any more.
      if (now.state === "ready" && !(await tx.select({ id: appConnection.id }).from(appConnection).where(and(eq(appConnection.id, connectionId), eq(appConnection.state, "active"))).for("share")).length) return false;
      const rows = await tx.update(note).set({ ...change, ...patch(now) }).where(current).returning({ id: note.id });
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
    await db.update(note).set(patch({ state: "waiting", error: code === "no_space" ? code : "source_away" })).where(current);
    return null;
  };
  // Also one that trickles in without ever failing.
  if (Date.now() - Date.parse(facts.askedAt) > GIVE_UP_MS) return later(facts.error ?? "failed");
  const peer = await peerOf(connectionId);
  if (!peer) return later("closed");

  await db.update(note).set(patch({ state: "loading", error: null, triedAt: new Date().toISOString() })).where(current);
  // The words first: the file is read whole to check it, which is worth doing once.
  if (facts.transcriptFile) {
    const text = await fetchTranscript(peer, recordingId, facts.transcriptFile, until);
    if (typeof text === "string") return text === "later" ? later("source_away") : fail(text);
    await db.update(note).set({ ...spoken(text), ...patch({ transcriptFile: null }) }).where(current);
  }
  let offset = await audioSize(part);
  if (offset > facts.sizeBytes) offset = 0;
  while (offset < facts.sizeBytes) {
    if (Date.now() >= until) return null;
    if (!(await load())) {
      await deleteAudio(part);
      return null;
    }
    if (!(await peerOf(connectionId))) return later("closed");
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
  await adoptPart(id, media.ext);
  const saved = await settle({ audioPath: `${id}.${media.ext}`, audioMime: media.mime }, { state: "ready", error: null }, null);
  return saved ? "ready" : null;
}

/** The transcript as a second file (at most 10 MB, so it fits in memory). */
async function fetchTranscript(peer: Parameters<typeof fetchFilePart>[1], recordingId: string, { sizeBytes, sha256 }: { sizeBytes: number; sha256: string }, until: number) {
  if (sizeBytes > MAX_TRANSCRIPT_BYTES) return "too_large";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < sizeBytes) {
    if (Date.now() >= until) return "later";
    const before = size;
    const got = await fetchFilePart(client, peer, { recordingId, file: "transcript", offset: size }, async (chunk) => {
      size += chunk.length;
      if (size > sizeBytes) throw new Error("too large");
      chunks.push(chunk);
    });
    if (size > sizeBytes) return "too_large";
    if (!got.ok) return got.error === "refused" && got.code === "not_found" ? "source_missing" : "later";
    if (size === before) return "checksum_mismatch";
  }
  const bytes = Buffer.concat(chunks);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) return "checksum_mismatch";
  try {
    const read: unknown = JSON.parse(bytes.toString("utf8"));
    // Counted before each one is checked: 10 MB can hold millions of them.
    if (Array.isArray((read as { segments?: unknown } | null)?.segments) && (read as { segments: unknown[] }).segments.length > MAX_TURNS) return "too_large";
    const words = transcript.parse(read);
    const said = (words.segments ?? []).reduce((n, s) => n + s.text.length, 0);
    return Math.max(words.text.length, said) > MAX_WORDS ? "too_large" : words;
  } catch {
    return "unsupported_type";
  }
}

/** A member lets analyses read what was said in this recording (FR-048); who and when is kept with it. */
export async function allowAnalysis(member: { id: string; name: string }, noteId: string): Promise<boolean> {
  const rows = await db
    .update(note)
    .set(patch({ aiAllowedAt: new Date().toISOString(), aiAllowedById: member.id, aiAllowedBy: member.name }))
    .where(and(of(noteId), ne(note.body, ""), sql`${note.received}->>'state' = 'ready' and ${note.received}->>'aiAllowedAt' is null`))
    .returning({ id: note.id });
  return rows.length > 0;
}
