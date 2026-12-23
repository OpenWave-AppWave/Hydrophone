import { type Allowed, sameSession } from "@/lib/team";
import { z } from "zod";
import { sessionForRequest, unauthorized } from "@/lib/api-auth";
import { MAX_AUDIO_BYTES, MAX_AUDIO_MS, sniffAudio } from "@/lib/audio";
import { withoutQueryValues } from "@/lib/db";
import { takeFinal } from "@/lib/live/sessions";
import { queueExtraction, queueTranscription } from "@/lib/queue";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { reserveRoom } from "@/lib/upload-room";
import { createVoiceNote, ParentGone, SignedOut } from "@/lib/voice-notes";

// The file plus the form fields and multipart framing.
const MAX_BODY = MAX_AUDIO_BYTES + 64 * 1024;
const PER_HOUR = 60;

const fields = z.object({
  clientId: z.uuid(),
  // A note recorded on a record's page; none for the Voice inbox.
  parentType: z.enum(["person", "company", "deal"]).optional(),
  parentId: z.uuid().optional(),
  // The recorder stops at 10 minutes; a little slack for the last chunk.
  durationMs: z.coerce.number().int().min(0).max(MAX_AUDIO_MS + 5_000),
  // When it was recorded (ms since epoch, the device's clock); createVoiceNote keeps it within the retention window.
  recordedAt: z.coerce.number().int().min(0).optional(),
  // 011: the live session whose transcript and proposals belong to this recording (only the uploader's own).
  liveSessionId: z.uuid().optional(),
});

const refuse = (status: number, error: string, headers?: HeadersInit) => Response.json({ ok: false, error }, { status, headers });

/**
 * Upload of one recorded voice note (multipart: `file`, `clientId`, `durationMs`, optional `recordedAt`, `parentType` +
 * `parentId`).
 * Idempotent by `clientId`: the offline queue may send the same note again after a lost answer. The proxy skips this
 * path (src/proxy.ts), so nothing buffers the body before the member and size checks here.
 */
export async function POST(request: Request) {
  const signedIn = await sessionForRequest(request);
  if (!signedIn) return unauthorized();
  const member = signedIn.user;
  const key = `voice-upload:${member.id}`;
  if (!allow(key, PER_HOUR, 3_600_000)) return refuse(429, "rate_limited", { "Retry-After": String(secondsLeft(key)) });
  // Browsers always send the length of a FormData body; Node's server reads no more than it announces.
  const length = request.headers.get("content-length");
  if (!length) return refuse(411, "invalid");
  if (Number(length) > MAX_BODY) return refuse(413, "audio_too_large");
  const room = reserveRoom(member.id, "voice", Number(length));
  try {
    const refused = await room.refused();
    if (refused) return refuse(refused === "storage_full" ? 507 : 429, refused);
    return await store(request, member.id, room.keep, sameSession(member, signedIn.session));
  } finally {
    room.release();
  }
}

/** `stored`: called once the note is there. */
async function store(request: Request, memberId: string, stored: () => void, allowed: Allowed) {
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return refuse(400, "invalid");
  }
  const parsed = fields.safeParse(Object.fromEntries([...form].filter(([, value]) => typeof value === "string")));
  const file = form.get("file");
  if (!parsed.success || !(file instanceof Blob) || file.size === 0) return refuse(400, "invalid");
  if (file.size > MAX_AUDIO_BYTES) return refuse(413, "audio_too_large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const audio = sniffAudio(bytes, file.type);
  if (!audio) return refuse(415, "audio_unsupported");

  const { clientId, parentType, parentId, durationMs, recordedAt, liveSessionId } = parsed.data;
  const parent = parentType && parentId ? (parentType === "person" ? { personId: parentId } : parentType === "company" ? { companyId: parentId } : { dealId: parentId }) : null;
  // The live transcript when this server still holds it (FR-004); otherwise the note is transcribed as in 005.
  const final = liveSessionId ? await takeFinal(liveSessionId, memberId) : null;
  const live = final && liveSessionId ? { sessionId: liveSessionId, transcript: final.text, proposals: final.proposals } : undefined;
  let note;
  try {
    note = await withoutQueryValues(createVoiceNote({ clientId, parent, authorId: memberId, audio: { bytes, ...audio }, durationMs, recordedAt: recordedAt === undefined ? undefined : new Date(recordedAt), live, allowed }));
  } catch (error) {
    if (error instanceof ParentGone) return refuse(404, "not_found");
    if (error instanceof SignedOut) return unauthorized();
    throw error;
  }
  if (note.created) {
    stored();
    // The note is saved either way; the worker queues notes left untranscribed or unextracted at start and daily.
    const queued = !note.live ? queueTranscription([{ id: note.id, conversation: false }]) : live?.proposals === null && live.transcript.trim() ? queueExtraction(note.id) : null;
    await queued?.catch((error) => console.error(`voice note queued later (${error instanceof Error ? error.name : "unknown"})`));
  }
  return Response.json({ ok: true, id: note.id }, { status: note.created ? 201 : 200 });
}
