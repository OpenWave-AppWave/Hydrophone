import { z } from "zod";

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
  maxUnauthenticated: 20,
  maxSockets: 50,
  perMember: 2,
  maxBuffered: 256 * 1024,
  maxTranscript: 10_000,
  // Client `commit` frames per session by the consumed row's purpose (SR-014): a conversation commits every turn.
  commits: { note: 5, assistant: 100 },
} as const;

export const ticketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const clientFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("auth"), v: z.literal(LIVE_PROTOCOL), ticket: ticketSchema }),
  z.strictObject({ type: z.literal("commit") }),
  z.strictObject({ type: z.literal("stop") }),
]);
export type ClientFrame = z.infer<typeof clientFrame>;

const text = z.string().max(LIMITS.maxTranscript);
export const serverFrame = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), sessionId: z.uuid(), maxSeconds: z.number().int().min(1).max(600) }),
  z.strictObject({ type: z.literal("partial"), text, turn: z.number().min(0).max(1).optional() }),
  z.strictObject({ type: z.literal("committed"), text }),
  z.strictObject({ type: z.literal("limit") }),
  z.strictObject({ type: z.literal("error"), code: z.enum(ERROR_CODES) }),
]);
export type ServerFrame = z.infer<typeof serverFrame>;
