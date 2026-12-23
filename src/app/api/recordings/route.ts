import { sameSession } from "@/lib/team";
import { z } from "zod";
import { sessionForRequest, unauthorized } from "@/lib/api-auth";
import { MAX_RECORDING_BYTES, MAX_RECORDING_MS, sniffAudio } from "@/lib/audio";
import { withoutQueryValues } from "@/lib/db";
import { RECORDING_NOTICE_VERSION } from "@/lib/insights/schema";
import { queueTranscription } from "@/lib/queue";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { dropTemp, receiveAudio, TooLarge } from "@/lib/recordings";
import { reserveRoom } from "@/lib/upload-room";
import { createVoiceNote, ParentGone, SignedOut, voiceNoteByClientId } from "@/lib/voice-notes";

const PER_HOUR = 20;

const query = z.object({
  clientId: z.uuid(),
  // A recording belongs to a deal or a person, never the Voice inbox (spec: no company analyses).
  parentType: z.enum(["deal", "person"]),
  parentId: z.uuid(),
  durationMs: z.coerce.number().int().min(0).max(MAX_RECORDING_MS + 15_000),
  recordedAt: z.coerce.number().int().min(0).optional(),
  notice: z.coerce.number().int(),
});

const refuse = (status: number, error: string, headers?: HeadersInit) => Response.json({ ok: false, error }, { status, headers });

/**
 * 012: upload of one recording of a whole conversation (FR-009, FR-010, SR-006, SR-007). The audio is the raw body
 * (`Content-Type: audio/*`), the fields are in the query. Every check that needs no body (member, hourly limit, notice,
 * length, duplicate, free space, daily quota) runs before a byte is read; the body then streams to a temporary file
 * with a hard cap. Idempotent by `clientId` like voice notes. The proxy skips this path (src/proxy.ts).
 */
export async function POST(request: Request) {
  const signedIn = await sessionForRequest(request);
  if (!signedIn) return unauthorized();
  const member = signedIn.user;
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return refuse(400, "invalid");
  const { clientId, parentType, parentId, durationMs, recordedAt, notice } = parsed.data;
  // SR-006: only after the member confirmed the current notice.
  if (notice !== RECORDING_NOTICE_VERSION) return refuse(400, "notice_required");
  const length = Number(request.headers.get("content-length") ?? NaN);
  if (!Number.isInteger(length) || length <= 0) return refuse(411, "invalid");
  if (length > MAX_RECORDING_BYTES) return refuse(413, "recording_too_large");
  // A repeat (a lost answer) costs no hourly slot.
  const existing = await withoutQueryValues(voiceNoteByClientId(clientId));
  if (existing) return Response.json({ ok: true, id: existing.id }, { status: 200 });
  const key = `recording-upload:${member.id}`;
  if (!allow(key, PER_HOUR, 3_600_000)) return refuse(429, "rate_limited", { "Retry-After": String(secondsLeft(key)) });
  if (!request.body) return refuse(400, "invalid");
  const room = reserveRoom(member.id, "conversation", length);
  try {
    const refused = await room.refused();
    if (refused) return refuse(refused === "storage_full" ? 507 : 429, refused);
    let received;
    try {
      received = await receiveAudio(request.body, length);
    } catch (error) {
      if (error instanceof TooLarge) return refuse(413, "recording_too_large");
      if ((error as NodeJS.ErrnoException).code === "ENOSPC") return refuse(507, "storage_full");
      // The client went away mid-upload (the temporary file is already removed); anything else is the server's fault.
      if (aborted(error, request)) return refuse(400, "invalid");
      throw error;
    }
    const audio = sniffAudio(received.head, request.headers.get("content-type") ?? "");
    if (!audio || received.size === 0) {
      await dropTemp(received.temp);
      return refuse(415, "audio_unsupported");
    }
    const allowed = sameSession(member, signedIn.session);
    const parent = parentType === "deal" ? { dealId: parentId } : { personId: parentId };
    let note;
    try {
      note = await withoutQueryValues(
        createVoiceNote({ clientId, parent, authorId: member.id, audio: { temp: received.temp, ...audio }, durationMs, recordedAt: recordedAt === undefined ? undefined : new Date(recordedAt), notice, allowed }),
      );
    } catch (error) {
      if (error instanceof ParentGone) return refuse(404, "not_found");
      if (error instanceof SignedOut) return unauthorized();
      await dropTemp(received.temp);
      throw error;
    }
    if (note.created) {
      room.keep();
      await queueTranscription([{ id: note.id, conversation: true }]).catch((error) => console.error(`recording queued later (${error instanceof Error ? error.name : "unknown"})`));
    }
    return Response.json({ ok: true, id: note.id }, { status: note.created ? 201 : 200 });
  } finally {
    room.release();
  }
}

const aborted = (error: unknown, request: Request) =>
  request.signal.aborted || (error instanceof Error && (error.name === "AbortError" || ["ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"].includes((error as NodeJS.ErrnoException).code ?? "") || error.message === "terminated"));
