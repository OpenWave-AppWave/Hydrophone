import { z } from "zod";
import { endConversation } from "@/lib/assistant/conversations";
import { END_REASONS } from "@/lib/assistant/events";
import { guard, ok } from "@/lib/assistant/http";

const body = z.strictObject({ reason: z.enum(END_REASONS), audioSeconds: z.number().min(0).max(700).optional() });

/** 014 (FR-008, FR-031): ends the member's conversation once: the row's end, the live session charged, the memory dropped. */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/end">) {
  const guarded = await guard(request, body, { id: (await params).id });
  if ("response" in guarded) return guarded.response;
  const ended = await endConversation(guarded.id, guarded.member.id, guarded.body.reason, guarded.body.audioSeconds ?? 0);
  if (ended) console.info(`assistant ${guarded.id} end ${guarded.body.reason}`);
  return ok({ ended });
}
