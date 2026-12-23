import { z } from "zod";
import { readLimited } from "@/lib/read-limited";
import type { AiProvider } from "@/lib/ai/models";

/**
 * The only way Hydrophone talks to the speech and AI providers: fixed hosts, the key in a header, 20 s per request.
 * Errors leave this module as short codes; provider error bodies are read only to tell a missing model or voice apart
 * and are never returned or logged.
 */
const DEFAULT_BASES = {
  openrouter: "https://openrouter.ai/api/v1",
  elevenlabs: "https://api.elevenlabs.io",
  elevenlabsEu: "https://api.eu.residency.elevenlabs.io",
  // 011: the browser's own realtime socket on path (a) (SR-007).
  elevenlabsRealtime: "wss://api.elevenlabs.io",
  elevenlabsRealtimeEu: "wss://api.eu.residency.elevenlabs.io",
};
type Base = keyof typeof DEFAULT_BASES;
const LOOPBACK = ["localhost", "127.0.0.1"];

const TIMEOUT_MS = 20_000;
const MAX_ANSWER = 2 * 1024 * 1024;
const MAX_ERROR = 64 * 1024;

export type AiErrorCode = "invalid_key" | "quota_exceeded" | "no_zdr_endpoint" | "unreachable" | "timeout" | "model_not_found" | "voice_not_found" | "rate_limited" | "bad_response" | "invalid_output" | `http_${number}`;
export class AiError extends Error {
  /** `cost`: what a chat request cost before it failed (USD credits), for the log. */
  constructor(
    readonly code: AiErrorCode,
    readonly cost = 0,
  ) {
    super(code);
  }
}

/**
 * Test hook (local compose only, like ADTsunami's ADS_TEST_HOST): OPENROUTER_API_URL and ELEVENLABS_API_URL replace the
 * hosts only when both are set and their host is exactly AI_TEST_HOST. Anything else is a configuration error, so keys
 * never go elsewhere. ELEVENLABS_REALTIME_URL (011) is where the browser opens the ElevenLabs realtime socket in tests:
 * only next to AI_TEST_HOST and only on the loopback (the browser runs on the host, not in compose).
 */
export function resolveBases(env: Record<string, string | undefined>): Record<Base, string> {
  const { AI_TEST_HOST: host, OPENROUTER_API_URL: openrouter, ELEVENLABS_API_URL: elevenlabs, ELEVENLABS_REALTIME_URL: realtime } = env;
  if (realtime && (!host || !LOOPBACK.includes(new URL(realtime).hostname))) throw new Error("ELEVENLABS_REALTIME_URL needs AI_TEST_HOST and a localhost or 127.0.0.1 host");
  if (!host && !openrouter && !elevenlabs) return { ...DEFAULT_BASES };
  if (!host || !openrouter || !elevenlabs) throw new Error("AI_TEST_HOST, OPENROUTER_API_URL and ELEVENLABS_API_URL must be set together");
  // A compose service name only: a public host name or address in AI_TEST_HOST could send keys out of the machine.
  if (/[.:]/.test(host)) throw new Error("AI_TEST_HOST must be a compose service name");
  for (const url of [openrouter, elevenlabs]) {
    if (new URL(url).hostname !== host) throw new Error("OPENROUTER_API_URL and ELEVENLABS_API_URL must point at AI_TEST_HOST");
  }
  const eleven = elevenlabs.replace(/\/$/, "");
  const socket = (realtime ?? eleven).replace(/\/$/, "").replace(/^http/, "ws");
  return { openrouter: openrouter.replace(/\/$/, ""), elevenlabs: eleven, elevenlabsEu: eleven, elevenlabsRealtime: socket, elevenlabsRealtimeEu: socket };
}

let bases: Record<Base, string> | undefined;
function base(name: Base) {
  if (!bases) {
    bases = resolveBases(process.env);
    if (bases.openrouter !== DEFAULT_BASES.openrouter) console.warn(`AI_TEST_HOST is set (${process.env.AI_TEST_HOST}): AI calls go to a test server; never use this in production`);
  }
  return bases[name];
}

/**
 * 011: the realtime speech-to-text socket. ElevenLabs: the browser's endpoint (EU residency host for an EU key);
 * OpenRouter: the relay's upstream, derived from the HTTP base (`…/api/v1` → `…/api/alpha/realtime`).
 */
export function realtimeUrl(provider: "elevenlabs" | "openrouter", eu = false) {
  if (provider === "openrouter") return `${base("openrouter").replace(/^http/, "ws").replace(/\/v1$/, "")}/alpha/realtime`;
  return `${base(eu ? "elevenlabsRealtimeEu" : "elevenlabsRealtime")}/v1/speech-to-text/realtime`;
}

/** 011: the relay's browser endpoint: LIVE_RELAY_URL, else `/live` on the app's own host (wss for https). */
export function relayUrl(env: Record<string, string | undefined> = process.env) {
  if (env.LIVE_RELAY_URL) return env.LIVE_RELAY_URL;
  const app = new URL(env.BETTER_AUTH_URL ?? "http://localhost:3003");
  return `${app.protocol === "https:" ? "wss" : "ws"}://${app.host}/live`;
}

/** The code for a refused request; `body` is only searched, never kept. */
export function errorCode(status: number, body: string): AiErrorCode {
  if (/quota_exceeded/.test(body)) return "quota_exceeded";
  if (status === 401 || status === 403) return "invalid_key";
  if (status === 429) return "rate_limited";
  // OpenRouter has no zero-data-retention endpoint for the model (every request asks for one).
  if (/data policy|no endpoints/i.test(body)) return "no_zdr_endpoint";
  if (/voice_not_found|voice[^"]{0,40}not (?:be )?found|voice[^"]{0,40}does not exist/i.test(body)) return "voice_not_found";
  if (status === 404 || /model_not_found|(?:not a valid|unknown|invalid) model|model[^"]{0,120}(?:not found|does not exist|is invalid)/i.test(body)) return "model_not_found";
  return `http_${status}`;
}

export type AiTarget = { provider: AiProvider; key: string; eu?: boolean };

/** Sent with every OpenRouter request: route only to zero-data-retention endpoints (constitution V). */
export const ZDR = { provider: { zdr: true } };

/** One request to a provider (20 s unless `timeoutMs`); resolves only to a 2xx answer, otherwise throws an AiError. */
export async function aiRequest(
  target: AiTarget,
  path: string,
  { json, form, method, timeoutMs = TIMEOUT_MS, signal }: { json?: unknown; form?: FormData; method?: "DELETE"; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<Response> {
  const url = base(target.provider === "elevenlabs" ? (target.eu ? "elevenlabsEu" : "elevenlabs") : "openrouter") + path;
  const headers: Record<string, string> = target.provider === "openrouter" ? { Authorization: `Bearer ${target.key}` } : { "xi-api-key": target.key };
  if (json !== undefined) headers["Content-Type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(url, {
      method: method ?? (json === undefined && !form ? "GET" : "POST"),
      headers,
      body: json === undefined ? form : JSON.stringify(json),
      redirect: "error",
      signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AiError(failure(error));
  }
  if (!response.ok) throw new AiError(errorCode(response.status, String((await readLimited(response, MAX_ERROR).catch(() => null)) ?? "")));
  return response;
}

const failure = (error: unknown) => (error instanceof Error && error.name === "TimeoutError" ? "timeout" : "unreachable");

/** The answer's bytes, at most 2 MB unless `max` (a diarized 2-hour transcript is larger). */
export async function readBytes(response: Response, max = MAX_ANSWER) {
  let bytes: Buffer | null;
  try {
    bytes = await readLimited(response, max);
  } catch (error) {
    throw new AiError(failure(error));
  }
  if (!bytes?.length) throw new AiError("bad_response");
  return bytes;
}

/** JSON a provider wrote, with only text that Postgres can store: no NUL and no half of a surrogate pair. */
export const parseText = (json: string): unknown => JSON.parse(json, (_, value) => (typeof value === "string" ? value.replaceAll("\0", "").toWellFormed() : value));

/** The answer parsed and checked against `schema`. */
export async function readJson<T>(response: Response, schema: z.ZodType<T>, max?: number): Promise<T> {
  let value: unknown;
  try {
    value = parseText((await readBytes(response, max)).toString("utf8"));
  } catch (error) {
    throw error instanceof AiError ? error : new AiError("bad_response");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AiError("bad_response");
  return parsed.data;
}

const keyInfo = z.object({ data: z.object({ limit: z.number().nullable(), usage: z.number() }) });

/** Read-only key check: OpenRouter's key info (credit limit and usage in USD), ElevenLabs' model list. */
export type KeyInfo = { limit?: number | null; usage?: number };
export async function checkKey(target: AiTarget): Promise<KeyInfo> {
  if (target.provider === "openrouter") {
    const { data } = await readJson(await aiRequest(target, "/key"), keyInfo);
    return { limit: data.limit, usage: data.usage };
  }
  await readJson(await aiRequest(target, "/v1/models"), z.array(z.object({ model_id: z.string() })));
  return {};
}
