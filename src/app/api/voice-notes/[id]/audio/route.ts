import { Readable } from "node:stream";
import { z } from "zod";
import { playable } from "@/lib/audio";
import { memberForRead, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { openAudio } from "@/lib/recordings";
import { voiceAudio } from "@/lib/voice-notes";

/** One `bytes=start-end` range (Safari asks for `bytes=0-1` first), or null for the whole file; "invalid" when unsatisfiable. */
function byteRange(header: string | null, size: number): { start: number; end: number } | null | "invalid" {
  const match = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end && start < size ? { start, end } : "invalid";
}

/** A voice note's audio, or a recording a connected app sent, for members only, streamed from the recordings volume, never cached (SR-001). */
export async function GET(request: Request, { params }: RouteContext<"/api/voice-notes/[id]/audio">) {
  if (!(await memberForRead(request))) return unauthorized();
  const { id } = await params;
  const audio = z.uuid().safeParse(id).success ? await withoutQueryValues(voiceAudio(id)) : null;
  const file = audio && (await openAudio(audio.path));
  if (!audio || !file) return new Response(null, { status: 404 });
  const headers = new Headers({
    "Content-Type": audio.mime,
    // A type browsers cannot play is only ever saved (017).
    "Content-Disposition": playable(audio.mime) ? "inline" : `attachment; filename="${audio.path}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "bytes",
  });
  const range = byteRange(request.headers.get("range"), file.size);
  if (range === "invalid") {
    await file.handle.close();
    headers.set("Content-Range", `bytes */${file.size}`);
    return new Response(null, { status: 416, headers });
  }
  const { start, end } = range ?? { start: 0, end: file.size - 1 };
  headers.set("Content-Length", String(end - start + 1));
  if (range) headers.set("Content-Range", `bytes ${start}-${end}/${file.size}`);
  // Next.js answers HEAD with this handler and would never read the stream, so the file would stay open.
  if (request.method === "HEAD") {
    await file.handle.close();
    return new Response(null, { status: range ? 206 : 200, headers });
  }
  // The stream closes the file when it ends or the player goes away.
  const stream = Readable.toWeb(file.handle.createReadStream({ start, end })) as ReadableStream<Uint8Array>;
  return new Response(stream, { status: range ? 206 : 200, headers });
}
