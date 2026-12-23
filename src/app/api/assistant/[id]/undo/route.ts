import { sameSession } from "@/lib/team";
import { z } from "zod";
import { undoAssistantChange } from "@/lib/assistant/confirm";
import { conversationFor, noteForModel } from "@/lib/assistant/conversations";
import { fail, guard, ok } from "@/lib/assistant/http";
import { TAP_NOTES } from "@/lib/assistant/relay-ops";

const body = z.strictObject({ token: z.string().min(1).max(4_000) });

/** 014 (FR-022, SR-015): Undo from the sealed token alone (also after the conversation ended); the member's own, 30 s, once. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/undo">) {
  const guarded = await guard(request, body, { limit: ["assistant-undo", 30], id: (await params).id, maxBytes: 8 * 1024 });
  if ("response" in guarded) return guarded.response;
  const result = await undoAssistantChange(guarded.body.token, guarded.member.id, Date.now(), sameSession(guarded.member, { id: guarded.sessionId }));
  if (!result.ok) return fail(result.error, 409);
  const state = conversationFor(guarded.id, guarded.member.id);
  if (state) noteForModel(state, TAP_NOTES.undone);
  return ok();
}
