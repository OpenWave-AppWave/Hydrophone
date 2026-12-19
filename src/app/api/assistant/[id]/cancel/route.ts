import { z } from "zod";
import { cancelPending } from "@/lib/assistant/confirm";
import { fail, guard, ok } from "@/lib/assistant/http";

const body = z.strictObject({ pendingId: z.uuid() });

/** 014 (FR-018): drops the pending change unwritten. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/cancel">) {
  const guarded = await guard(request, body, { id: (await params).id });
  if ("response" in guarded) return guarded.response;
  return cancelPending(guarded.id, guarded.member.id, guarded.body.pendingId) ? ok() : fail("not_pending", 409);
}
