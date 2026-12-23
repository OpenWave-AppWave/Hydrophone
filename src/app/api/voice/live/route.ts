import { z } from "zod";
import { sessionForRequest, unauthorized } from "@/lib/api-auth";
import { withoutQueryValues } from "@/lib/db";
import { mintLive } from "@/lib/live/mint";
import { allow, secondsLeft } from "@/lib/rate-limit";

const body = z.strictObject({ parentType: z.enum(["person", "company", "deal"]).optional(), parentId: z.uuid().optional() });
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * 011 (SR-001): opens a live session: an ElevenLabs single-use token (path a) or a relay ticket (path b), never logged,
 * never cached. 30 per member per 10 minutes. `parent`: the record whose page is open (the note's context).
 */
export async function POST(request: Request) {
  const signedIn = await sessionForRequest(request);
  if (!signedIn) return unauthorized();
  const member = { ...signedIn.user, sessionId: signedIn.session.id };
  const key = `live-token:${member.id}`;
  if (!allow(key, 30, 600_000)) return Response.json({ ok: false, error: "rate_limited" }, { status: 429, headers: { ...NO_STORE, "Retry-After": String(secondsLeft(key)) } });
  if (Number(request.headers.get("content-length") ?? 0) > 1024) return Response.json({ ok: false, error: "invalid" }, { status: 413, headers: NO_STORE });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: "invalid" }, { status: 400, headers: NO_STORE });
  const { parentType, parentId } = parsed.data;
  const parent = { personId: parentType === "person" && parentId ? parentId : null, companyId: parentType === "company" && parentId ? parentId : null, dealId: parentType === "deal" && parentId ? parentId : null };
  const mint = await withoutQueryValues(mintLive(member, parent));
  return Response.json(mint, { status: mint.ok ? 201 : 409, headers: NO_STORE });
}
