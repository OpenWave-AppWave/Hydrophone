import { z } from "zod";
import { cancelPending } from "@/lib/assistant/confirm";
import { conversationFor, noteForModel } from "@/lib/assistant/conversations";
import { fail, guard, ok } from "@/lib/assistant/http";
import { TAP_NOTES } from "@/lib/assistant/relay-ops";

const body = z.strictObject({ pendingId: z.uuid() });

/** 014 (FR-018): drops the pending change unwritten. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/cancel">) {
  const guarded = await guard(request, body, { id: (await params).id });
  if ("response" in guarded) return guarded.response;
  if (!cancelPending(guarded.id, guarded.member.id, guarded.body.pendingId)) return fail("not_pending", 409);
  const state = conversationFor(guarded.id, guarded.member.id);
  if (state) noteForModel(state, TAP_NOTES.cancelled);
  return ok();
}
