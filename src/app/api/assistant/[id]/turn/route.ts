import { z } from "zod";
import { conversationFor } from "@/lib/assistant/conversations";
import type { AssistantEvent } from "@/lib/assistant/events";
import { fail, guard, NO_STORE } from "@/lib/assistant/http";
import { runTurn, setPage } from "@/lib/assistant/loop";
import { withoutQueryValues } from "@/lib/db";

const MAX_VOICE = 2_000;
const MAX_TYPED = 500;
const body = z
  .strictObject({
    text: z.string().min(1).max(MAX_VOICE),
    via: z.enum(["voice", "typed"]),
    page: z.strictObject({ type: z.enum(["person", "company", "deal"]), id: z.uuid() }).nullish(),
  })
  .refine((b) => b.via === "voice" || b.text.length <= MAX_TYPED);

/**
 * 014 (plan Flow 3, SR-001, SR-002): one turn of the member's own conversation, one at a time (`busy`), answered as
 * NDJSON events while it runs. 60 turns per member per 10 minutes.
 */
export async function POST(request: Request, { params }: RouteContext<"/api/assistant/[id]/turn">) {
  const guarded = await guard(request, body, { limit: ["assistant-turn", 60], id: (await params).id, maxBytes: 16 * 1024 });
  if ("response" in guarded) return guarded.response;
  const { member, body: input, id } = guarded;
  const state = conversationFor(id, member.id);
  if (!state) return fail("not_found", 404);
  if (state.inFlight) return fail("busy", 409);
  state.inFlight = true;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (event: AssistantEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // The browser went away; the turn still finishes and is counted.
        }
      };
      try {
        await withoutQueryValues(setPage(state, input.page));
        await withoutQueryValues(runTurn(id, member.id, input.text, input.via, emit, { signal: request.signal }));
      } catch (error) {
        console.error(`assistant ${id} turn failed (${error instanceof Error ? error.name : "unknown"})`);
        emit({ type: "error", code: "bad_response" });
        emit({ type: "done", turnsLeft: state.turnsLeft });
      } finally {
        state.inFlight = false;
        try {
          controller.close();
        } catch {
          // Already closed by a cancelled request.
        }
      }
    },
  });
  return new Response(stream, { headers: { ...NO_STORE, "Content-Type": "application/x-ndjson; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
}
