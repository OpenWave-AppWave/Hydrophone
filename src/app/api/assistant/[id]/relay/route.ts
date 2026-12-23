import { z } from "zod";
import { conversationFor } from "@/lib/assistant/conversations";
import { NO_STORE } from "@/lib/assistant/http";
import { MAX_RELAY_BODY, relayOp } from "@/lib/assistant/realtime";
import { verifyRelayRequest } from "@/lib/assistant/relay-auth";
import { fallback, heard, reply, start, tool, turn } from "@/lib/assistant/relay-ops";
import { db, withoutQueryValues } from "@/lib/db";
import { allow } from "@/lib/rate-limit";
import { stillSignedIn } from "@/lib/team";

const publicHost = (() => {
  try {
    return process.env.BETTER_AUTH_URL ? new URL(process.env.BETTER_AUTH_URL).host : null;
  } catch {
    return null;
  }
})();
// Every refusal looks the same (SR-001): no detail, nothing logged about the body.
const refused = () => new Response(null, { status: 404, headers: NO_STORE });

/**
 * 015 (FR-021, SR-001): the relay's internal route for a realtime conversation. Signed (HMAC, ±60 s, increasing `seq`),
 * never through the proxy, bound to a live realtime conversation of the member named in the signed body, 300 calls per
 * minute per conversation, ≤ 32 KiB. The proxy lets it through without a session cookie (src/proxy.ts).
 */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/relay">) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return refused();
  if (Number(request.headers.get("content-length") ?? MAX_RELAY_BODY + 1) > MAX_RELAY_BODY) return refused();
  const raw = await request.text().catch(() => "");
  if (!raw || raw.length > MAX_RELAY_BODY) return refused();
  const verified = verifyRelayRequest(request.headers, id, raw, publicHost);
  if (!verified) return refused();
  let parsed;
  try {
    parsed = relayOp.safeParse(JSON.parse(raw));
  } catch {
    return refused();
  }
  if (!parsed.success || parsed.data.seq !== verified.seq) return refused();
  const op = parsed.data;
  const state = conversationFor(id, op.memberId);
  if (!state || state.engine !== "realtime" || state.fellBack || op.seq <= state.relaySeq) return refused();
  if (!allow(`assistant-relay:${id}`, 300, 60_000)) return refused();
  state.relaySeq = op.seq;
  // A conversation must not outlive the access: no cookie comes this way, so the sign-in behind it is asked for each time.
  const { sessionId } = state;
  if (!sessionId || !(await withoutQueryValues(db.transaction((tx) => stillSignedIn(tx, op.memberId, sessionId))))) return refused();
  const answer = await withoutQueryValues(
    (async () => {
      switch (op.op) {
        case "start":
          return start(state);
        case "turn":
          return turn(state, op.memberId, op.text);
        case "tool":
          return tool(state, op.memberId, op);
        case "reply":
          return reply(state, op.memberId, op);
        case "heard":
          return heard(state, op.memberId, op);
        case "fallback":
          return fallback(state, op.reason);
      }
    })(),
  );
  if (!answer) return refused();
  return Response.json(answer, { headers: NO_STORE });
}
