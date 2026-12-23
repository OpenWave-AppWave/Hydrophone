import { z } from "zod";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { resolveIntent } from "@/lib/live/intent";
import { runQuestion } from "@/lib/live/queries";
import { endSession, finalRun, forget, MAX_TEXT, sessionFor } from "@/lib/live/sessions";
import { proposalViews } from "@/lib/live/views";

const MAX_BODY = 64 * 1024;
const body = z.strictObject({
  text: z.string().max(MAX_TEXT),
  // Seconds of audio the browser streamed; clamped on the server (FR-019).
  audioSeconds: z.number().min(0).max(700),
  // The live preview ended early (FR-005/FR-006) or the recording was discarded: only the charge is recorded.
  end: z.enum(["fallback", "discarded"]).optional(),
});
const EXAMPLES = ["open", "tasks", "question"] as const;

/**
 * 011: Stop (FR-004, FR-013–FR-016): charges the session, runs the final extraction if the transcript changed and says
 * what the utterance was: a note (its proposals; the upload stores them), a page to open, a search, an answer or help.
 * Once per session.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/voice/live/[id]/finish">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const { id } = await params;
  if (Number(request.headers.get("content-length") ?? MAX_BODY + 1) > MAX_BODY) return Response.json({ ok: false, error: "too_large" }, { status: 413 });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success || !z.uuid().safeParse(id).success) return Response.json({ ok: false, error: "invalid" }, { status: 400 });
  const { text, audioSeconds, end } = parsed.data;
  const s = sessionFor(id, member.id);
  if (end) {
    await withoutQueryValues(endSession(id, member.id, end));
    forget(id);
    return Response.json({ ok: true });
  }
  if (!s || s.final || s.finishing) {
    // The server lost the session (a restart) or it already ended: the recording goes through 005/006.
    await withoutQueryValues(endSession(id, member.id, "note"));
    return Response.json({ ok: true, intent: "note", lost: true, proposals: [] });
  }
  s.finishing = finalRun(s, text);
  await s.finishing;
  const final = s.final!;
  const proposals = final.proposals ?? [];
  const resolved = resolveIntent(s.answer, s.context, text, audioSeconds, proposals.map((p) => p.kind));
  await withoutQueryValues(endSession(id, member.id, resolved.intent));
  // The model took its time: whoever was signed out meanwhile gets nothing from the CRM.
  if (!(await memberForRequest(request))) return unauthorized();
  switch (resolved.intent) {
    case "note":
      return Response.json({ ok: true, intent: "note", proposals: proposalViews(proposals), failed: final.proposals === null });
    case "question":
      return Response.json({ ok: true, intent: "question", answer: await withoutQueryValues(runQuestion(resolved.question, member.id)) });
    case "unsupported":
      return Response.json({ ok: true, intent: "unsupported", examples: EXAMPLES });
    default:
      return Response.json({ ok: true, ...resolved });
  }
}
