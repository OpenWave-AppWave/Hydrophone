import { z } from "zod";

/**
 * 012: what the LLM may answer for a deal or person brief (`answerSchema`, sent as the strict JSON schema), the stored
 * output (`note.insight`) and a recording's diarization (`note.diarization`). No field may describe emotions,
 * sentiment or a member (SR-004, SR-005, SC-007). Dependency-free apart from zod, so the UI can import the types.
 */
export const SOURCE_BUDGET = 200_000;
export const QUIET_MS = 180_000;
export const SWEEP_LIMIT = 20;
export const MANUAL_PER_HOUR = 10;
/** Analyses nobody asked for by hand (new notes, a deleted source), all together; the rest wait for the next hour. */
export const AUTO_PER_HOUR = 100;
// Bump when the meaning of the recording notice (messages `recordings.notice.*`) changes (SR-006).
export const RECORDING_NOTICE_VERSION = 1;
export const LIMITS = { summary: 6, risks: 8, nextSteps: 5, text: 600, title: 300 } as const;

export const SIGNALS = ["budget", "authority", "need", "timeline", "decisionProcess", "champion", "competition"] as const;
export type SignalKey = (typeof SIGNALS)[number];
export const SIGNAL_STATUSES = ["known", "unknown", "risk"] as const;

// Strict-mode rules (006 research): every property required, nullable for "none", no length limits in the request
// (zod enforces generous ones; `ground` trims to the real ones).
const text = z.string().max(5_000);
const cites = z.array(z.string().max(20)).max(20).describe('Sources: "N3" for a note, "N3:12" for turn 12 of a recording. Only aliases from the notes.');
const claim = z.strictObject({ text, cites });
const signal = z.strictObject({
  status: z.enum(SIGNAL_STATUSES).describe("known: the notes say it; risk: the notes show a problem; unknown: the notes do not say."),
  text: text.nullable().describe("A short reason; null when unknown."),
  cites,
});

export const answerSchema = z.strictObject({
  summary: z.array(claim).max(20).describe("1–6 points about where the sale stands."),
  signals: z.strictObject(Object.fromEntries(SIGNALS.map((k) => [k, signal])) as Record<SignalKey, typeof signal>),
  risks: z.array(claim).max(20).describe("Up to 8 risks to the sale."),
  nextSteps: z
    .array(
      z.strictObject({
        title: text.describe("A task for the team, starting with a verb."),
        why: text.describe("Why, in one sentence."),
        dueDate: z.string().max(20).nullable().describe("YYYY-MM-DD from the calendar, or null."),
        cites,
      }),
    )
    .max(20)
    .describe("Up to 5 next steps the open tasks do not already cover."),
});
export type Answer = z.infer<typeof answerSchema>;

/** A citation resolved on the server: a note id of this run, and the 1-based turn of a recording. */
const cite = z.strictObject({ note: z.uuid(), turn: z.number().int().min(1).optional() });
export type Cite = z.infer<typeof cite>;
const storedClaim = z.strictObject({ text: z.string(), cites: z.array(cite) });
export type Claim = z.infer<typeof storedClaim>;
const storedSignal = z.strictObject({ status: z.enum(SIGNAL_STATUSES), text: z.string().nullable(), cites: z.array(cite) });
export type Signal = z.infer<typeof storedSignal>;

export const insightSchema = z.strictObject({
  summary: z.array(storedClaim),
  signals: z.strictObject(Object.fromEntries(SIGNALS.map((k) => [k, storedSignal])) as Record<SignalKey, typeof storedSignal>),
  risks: z.array(storedClaim),
  nextSteps: z.array(z.strictObject({ title: z.string(), why: z.string(), dueDate: z.string().nullable(), cites: z.array(cite), proposal: z.uuid() })),
  // Note ids sent, N1 = sources[0]; `omitted`: eligible older notes left out (budget); `dropped`: uncited statements.
  sources: z.array(z.uuid()),
  // People and companies whose names were sent: the contact, their company and the labelled speakers.
  named: z.array(z.uuid()).optional(),
  omitted: z.number().int().min(0),
  dropped: z.number().int().min(0),
  trigger: z.enum(["manual", "auto"]),
  model: z.string(),
  at: z.iso.datetime(),
});
export type Insight = z.infer<typeof insightSchema>;

/** Every signal unknown: no notes, or nothing said about them. */
export const unknownSignals = () => Object.fromEntries(SIGNALS.map((k) => [k, { status: "unknown", text: null, cites: [] }])) as unknown as Record<SignalKey, Signal>;

export const SPEAKER_ROLES = ["member", "client", "other"] as const;
export type SpeakerRole = (typeof SPEAKER_ROLES)[number];
const turn = z.strictObject({ speaker: z.string().max(40), start: z.number(), end: z.number(), text: z.string() });
export type Turn = z.infer<typeof turn>;
export const labelSchema = z.strictObject({ role: z.enum(SPEAKER_ROLES), personId: z.uuid().optional() });
export type SpeakerLabel = z.infer<typeof labelSchema>;
export const diarizationSchema = z.strictObject({ turns: z.array(turn), labels: z.record(z.string().max(40), labelSchema) });
export type Diarization = z.infer<typeof diarizationSchema>;

/** The stored output, or null when it is missing or does not parse (never trusted blindly: SR-011). */
export const readInsight = (value: unknown) => {
  const parsed = insightSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
export const readDiarization = (value: unknown) => {
  const parsed = diarizationSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
