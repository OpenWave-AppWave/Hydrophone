import { and, eq } from "drizzle-orm";
import { liveSession } from "@/db/schema";
import { memberForRequest, unauthorized } from "@/lib/api-auth";
import { db, withoutQueryValues } from "@/lib/db";
import { sessionFor } from "@/lib/live/sessions";

/**
 * 011 (FR-016): "Save as note instead" on a navigation, search, answer or help result. The upload that follows stores
 * the live transcript without proposals; the 006 extraction then runs on the saved note. Once.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/voice/live/[id]/as-note">) {
  const member = await memberForRequest(request);
  if (!member) return unauthorized();
  const { id } = await params;
  const s = sessionFor(id, member.id);
  if (!s?.final) return Response.json({ ok: false, error: "live_lost" }, { status: 404 });
  s.final = { text: s.final.text, proposals: null };
  await withoutQueryValues(db.update(liveSession).set({ outcome: "note" }).where(and(eq(liveSession.id, id), eq(liveSession.memberId, member.id))));
  return Response.json({ ok: true });
}
