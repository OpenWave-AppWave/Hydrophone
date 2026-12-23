import { z } from "zod";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { AiError } from "@/lib/ai/providers";
import { withoutQueryValues } from "@/lib/db";
import { checkRun, MAX_TEXT, runLive, sessionFor } from "@/lib/live/sessions";
import { proposalViews } from "@/lib/live/views";
import { allow } from "@/lib/rate-limit";

const MAX_BODY = 64 * 1024;
const body = z.strictObject({ text: z.string().max(MAX_TEXT) });
const refuse = (status: number, error: string) => Response.json({ ok: false, error }, { status });

/**
 * 011 (FR-007, FR-010, SR-005): one incremental extraction of the committed transcript so far. The bounds are the
 * server's: one run in flight, ≥ 10 s between starts, ≤ 20 runs; 60 per member per 10 minutes; ≤ 64 KB. Never logs text.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/voice/live/[id]/extract">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const { id } = await params;
  if (Number(request.headers.get("content-length") ?? MAX_BODY + 1) > MAX_BODY) return refuse(413, "too_large");
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return refuse(400, "invalid");
  const s = sessionFor(id, member.id);
  if (!s) return refuse(404, "live_lost");
  if (s.final || s.finishing) return refuse(409, "finished");
  const bound = checkRun(s);
  if (bound) return refuse(429, bound);
  if (!allow(`live-extract:${member.id}`, 60, 600_000)) return refuse(429, "rate_limited");
  try {
    const result = await withoutQueryValues(runLive(s, parsed.data.text));
    // The model took its time: whoever was signed out meanwhile gets nothing from the CRM.
    if (!(await memberForRequest(request))) return unauthorized();
    if (!result.llm) return Response.json({ ok: true, llm: false, proposals: [] });
    return Response.json({ ok: true, llm: true, intent: s.answer?.intent ?? "note", proposals: proposalViews(result.proposals) });
  } catch (error) {
    if (error instanceof AiError) return refuse(502, error.code);
    throw error;
  }
}
