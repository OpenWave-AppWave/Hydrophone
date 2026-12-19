import { z } from "zod";
import { confirmPending } from "@/lib/assistant/confirm";
import { conversationFor, noteForModel } from "@/lib/assistant/conversations";
import { fail, guard, ok } from "@/lib/assistant/http";
import { TAP_NOTES } from "@/lib/assistant/relay-ops";

// Tap only: a voice confirmation never comes from the browser (SR-006, sharp edges).
const body = z.strictObject({ pendingId: z.uuid() });

/** 014 (FR-021): the member tapped Confirm on the pending change. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/confirm">) {
  const guarded = await guard(request, body, { id: (await params).id });
  if ("response" in guarded) return guarded.response;
  const { member, body: input, id } = guarded;
  const result = await confirmPending(id, member.id, "tap", undefined, input.pendingId);
  if (!result.ok) return fail(result.error, result.error === "not_found" ? 404 : 409);
  console.info(`assistant ${id} confirmed tap`);
  const state = conversationFor(id, member.id);
  if (state) noteForModel(state, TAP_NOTES.confirmed);
  return ok({ card: result.card, undo: result.undo });
}
