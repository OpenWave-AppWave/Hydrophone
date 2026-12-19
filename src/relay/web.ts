import { MAX_RELAY_ANSWER, type RelayAnswer, type RelayOp, type RelayOpName, relayAnswers } from "@/lib/assistant/realtime";
import { SIGNATURE_HEADER, signRelayRequest } from "@/lib/assistant/relay-auth";

/**
 * 015 (FR-021, SR-001): the relay's signed client of web's internal route, one per realtime conversation. A strictly
 * increasing `seq`, 5 s per call, answers ≤ 64 KiB parsed with zod. Any failure throws `WebError` (→ `internal_error`).
 */
export class WebError extends Error {}
export const WEB_TIMEOUT_MS = 5_000;
export const internalUrl = (env: Record<string, string | undefined> = process.env) => (env.ASSISTANT_INTERNAL_URL || "http://web:3000").replace(/\/$/, "");

type Args<K extends RelayOpName> = Omit<Extract<RelayOp, { op: K }>, "op" | "memberId" | "seq">;
export type RelayWeb = { [K in RelayOpName]: (args: Args<K>) => Promise<RelayAnswer<K>> } & { calls(): { count: number; ms: number } };

export function relayWeb(conversationId: string, memberId: string, { base = internalUrl(), fetcher = fetch }: { base?: string; fetcher?: typeof fetch } = {}): RelayWeb {
  let seq = 0;
  const stats = { count: 0, ms: 0 };
  async function call<K extends RelayOpName>(op: K, args: Args<K>): Promise<RelayAnswer<K>> {
    seq += 1;
    const body = JSON.stringify({ op, memberId, seq, ...args });
    const started = Date.now();
    try {
      const response = await fetcher(`${base}/api/assistant/${conversationId}/relay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [SIGNATURE_HEADER]: signRelayRequest(conversationId, seq, body) },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(WEB_TIMEOUT_MS),
      });
      if (!response.ok) throw new WebError(`status ${response.status}`);
      const text = await response.text();
      if (text.length > MAX_RELAY_ANSWER) throw new WebError("too large");
      const parsed = relayAnswers[op].safeParse(JSON.parse(text));
      if (!parsed.success) throw new WebError("bad answer");
      return parsed.data as RelayAnswer<K>;
    } catch (error) {
      throw error instanceof WebError ? error : new WebError(error instanceof Error ? error.name : "failed");
    } finally {
      stats.count += 1;
      stats.ms += Date.now() - started;
    }
  }
  return {
    start: (args) => call("start", args),
    turn: (args) => call("turn", args),
    tool: (args) => call("tool", args),
    reply: (args) => call("reply", args),
    heard: (args) => call("heard", args),
    fallback: (args) => call("fallback", args),
    calls: () => ({ ...stats }),
  };
}
