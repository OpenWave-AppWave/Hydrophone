import { z } from "zod";
import { sessionForRequest } from "@/lib/api-auth";
import { allow, secondsLeft } from "@/lib/rate-limit";

/**
 * 014 (SR-001): what every `/api/assistant/**` route does first: same-origin active member, the per-member rate limit,
 * a size-capped zod-checked JSON body and a uuid id. Answers `{ ok: false, error }` with `Cache-Control: no-store`.
 */
export const NO_STORE = { "Cache-Control": "no-store" };
export const fail = (error: string, status: number, headers: Record<string, string> = {}) => Response.json({ ok: false, error }, { status, headers: { ...NO_STORE, ...headers } });
export const ok = (body: Record<string, unknown> = {}, status = 200) => Response.json({ ok: true, ...body }, { status, headers: NO_STORE });

type Guarded<T> = { member: NonNullable<Awaited<ReturnType<typeof sessionForRequest>>>["user"]; sessionId: string; body: T; id: string } | { response: Response };

export async function guard<T>(request: Request, schema: z.ZodType<T>, { limit, id, maxBytes = 4 * 1024 }: { limit?: [string, number]; id?: string; maxBytes?: number } = {}): Promise<Guarded<T>> {
  const signedIn = await sessionForRequest(request);
  if (!signedIn) return { response: fail("unauthorized", 401) };
  const member = signedIn.user;
  if (limit) {
    const key = `${limit[0]}:${member.id}`;
    if (!allow(key, limit[1], 600_000)) return { response: fail("rate_limited", 429, { "Retry-After": String(secondsLeft(key)) }) };
  }
  // No Content-Length (a chunked body) counts as too large: request.json() would buffer any size.
  if (Number(request.headers.get("content-length") ?? maxBytes + 1) > maxBytes) return { response: fail("too_large", 413) };
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || (id !== undefined && !z.uuid().safeParse(id).success)) return { response: fail("invalid", 400) };
  // As the store holds it: a uuid in capitals is the same conversation.
  return { member, sessionId: signedIn.session.id, body: parsed.data, id: id?.toLowerCase() ?? "" };
}
