import { z } from "zod";
import { markHeard } from "@/lib/assistant/confirm";
import { conversationFor } from "@/lib/assistant/conversations";
import { fail, guard, ok } from "@/lib/assistant/http";

const body = z.strictObject({ pendingId: z.uuid() });

/** 014 (FR-020, FR-026): the read-back finished playing, or its card rendered without speech: the voice window opens. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/heard">) {
  const guarded = await guard(request, body, { id: (await params).id });
  if ("response" in guarded) return guarded.response;
  // 015 (SR-004): in a realtime conversation only the relay's signed `heard`, with its read-back match, opens the window.
  const state = conversationFor(guarded.id, guarded.member.id);
  if (state?.engine === "realtime" && !state.fellBack) return fail("realtime_heard", 403);
  return markHeard(guarded.id, guarded.member.id, guarded.body.pendingId) ? ok() : fail("not_pending", 409);
}
