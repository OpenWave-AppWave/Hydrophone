import { z } from "zod";
import { assistantEvent } from "@/lib/assistant/events";
import { FALLBACK_REASONS } from "@/lib/assistant/realtime";

/**
 * 011 "Live protocol v1" (FR-026): the frames between the browser and the relay, shared by both ends (imports only
 * zod). Text frames are JSON checked with these schemas; audio goes up as binary PCM16LE mono 16 kHz after `ready`.
 * On path (a) the browser maps ElevenLabs' frames onto the same server events.
 */
export const LIVE_PROTOCOL = 1;

export const ERROR_CODES = [
  "auth_failed",
  "bad_frame",
  "rate_exceeded",
  "idle",
  "upstream_unavailable",
  "upstream_refused",
  "quota_exceeded",
  "rate_limited",
  "access_denied",
  "server_restart",
] as const;
export type RelayError = (typeof ERROR_CODES)[number];

/** SR-012 limits, one source for the relay and the browser's pacing. */
export const LIMITS = {
  maxPayload: 8192,
  maxText: 512,
  maxAudioBytes: 6400,
  bytesPerSecond: 65_536,
  framesPerSecond: 50,
  // Rates are averaged over this window (token buckets of two seconds).
  windowSeconds: 2,
  authMs: 5_000,
  idleMs: 15_000,
  // Audio a browser may hold before `ready`, and a little more: it comes on top of the reserved time.
  backlogSeconds: 15,
  maxUnauthenticated: 20,
  // Sockets of one visitor that have not shown a ticket yet; a ticket follows the upgrade at once.
  maxUnauthenticatedPerAddress: 4,
  maxSockets: 50,
  perMember: 2,
  maxBuffered: 256 * 1024,
  maxTranscript: 10_000,
  // Client `commit` frames per session by the consumed row's purpose (SR-014): a conversation commits every turn.
  commits: { note: 5, assistant: 100 },
  // 015 (FR-024, SR-008): realtime conversations at once, upstream connects per minute, downstream audio queued.
  maxRealtime: 8,
  connectBudget: 16,
  maxQueuedDown: 4 * 1024 * 1024,
  maxDownFrame: 6400,
  // Function calls held with one response, and the member's turns waiting for web.
  maxCalls: 16,
  maxTurnsWaiting: 5,
} as const;

export const ticketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

// 015: an upstream response id (SR-007).
export const responseId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const playedMs = z.number().int().min(0).max(600_000);

export const clientFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("auth"), v: z.literal(LIVE_PROTOCOL), ticket: ticketSchema }),
  z.strictObject({ type: z.literal("commit") }),
  z.strictObject({ type: z.literal("stop") }),
  // 015 (FR-016, FR-017): the browser played a response to the end, or the member tapped to interrupt it.
  z.strictObject({ type: z.literal("played"), responseId, playedMs }),
  z.strictObject({ type: z.literal("interrupt"), responseId, playedMs }),
]);
export type ClientFrame = z.infer<typeof clientFrame>;

const text = z.string().max(LIMITS.maxTranscript);
export const serverFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), sessionId: z.uuid(), maxSeconds: z.number().int().min(1).max(600), engine: z.enum(["realtime", "cascaded"]).optional() }),
  z.strictObject({ type: z.literal("partial"), text, turn: z.number().min(0).max(1).optional() }),
  z.strictObject({ type: z.literal("committed"), text }),
  z.strictObject({ type: z.literal("limit") }),
  z.strictObject({ type: z.literal("error"), code: z.enum(ERROR_CODES) }),
  // 015 (FR-007, FR-018): 014's events built by web; a response's audio between `speak` and `spoken` (binary frames);
  // the switch to the cascaded engine.
  z.strictObject({ type: z.literal("assistant"), event: assistantEvent }),
  z.strictObject({ type: z.literal("speak"), responseId }),
  z.strictObject({ type: z.literal("spoken"), responseId, ms: playedMs }),
  z.strictObject({ type: z.literal("engine"), engine: z.literal("cascaded"), reason: z.enum(FALLBACK_REASONS), retryText: z.string().max(2_000).optional() }),
]);
export type ServerFrame = z.infer<typeof serverFrame>;
