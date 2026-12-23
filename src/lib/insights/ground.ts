import { addDays } from "@/lib/warsaw";
import { type Answer, type Cite, type Claim, LIMITS, SIGNALS, type Signal, type SignalKey } from "@/lib/insights/schema";

/** What one run sent: N1 = sources[0]; `turns`: how many turns a recording has (null for other notes). */
export type SentSource = { id: string; turns: number | null };
export type Grounded = {
  summary: Claim[];
  signals: Record<SignalKey, Signal>;
  risks: Claim[];
  nextSteps: { title: string; why: string; dueDate: string | null; cites: Cite[] }[];
  dropped: number;
};

const ALIAS = /^N(\d{1,4})(?::(\d{1,5})(?:\s*-\s*\d{1,5})?)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// The cut may split a surrogate pair, which Postgres does not store.
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).toWellFormed().trimEnd()}…` : text).trim();

/**
 * Maps the model's aliases back to this run's notes (SR-002): `N3` a note, `N3:12` turn 12 of a recording (a range
 * `N3:12-14` cites its first turn). Anything else, a note not sent or a turn the recording does not have, is no cite.
 */
export function resolveCites(raw: string[], sources: SentSource[]): Cite[] {
  const out = new Map<string, Cite>();
  for (const value of raw) {
    const match = ALIAS.exec(value.trim().toUpperCase());
    if (!match) continue;
    const source = sources[Number(match[1]) - 1];
    if (!source) continue;
    const turn = match[2] === undefined ? undefined : Number(match[2]);
    if (turn !== undefined && (source.turns === null || turn < 1 || turn > source.turns)) continue;
    out.set(`${source.id}:${turn ?? ""}`, turn === undefined ? { note: source.id } : { note: source.id, turn });
  }
  return [...out.values()];
}

/** A due date the model gave: a real calendar day from today on (Europe/Warsaw), otherwise none (FR-005). */
function dueDate(value: string | null, today: string) {
  // A day that does not exist (2026-02-30) rolls over in Date; month 13 is no date at all.
  if (!value || !DAY.test(value) || Number.isNaN(Date.parse(value)) || addDays(value, 0) !== value) return null;
  return value >= today ? value : null;
}

/**
 * Keeps only what cites a note this run sent (FR-004): items left without a valid cite are dropped and counted; a
 * known or risk signal without one becomes unknown (counted too). Then the limits: 6 summary points, 8 risks, 5 next
 * steps, text lengths.
 */
export function ground(answer: Answer, sources: SentSource[], today: string): Grounded {
  let dropped = 0;
  const claims = (items: Answer["summary"], max: number) => {
    const kept: Claim[] = [];
    for (const item of items) {
      const cites = resolveCites(item.cites, sources);
      const text = cut(item.text, LIMITS.text);
      if (!cites.length || !text) dropped += 1;
      else kept.push({ text, cites });
    }
    return kept.slice(0, max);
  };
  const summary = claims(answer.summary, LIMITS.summary);
  const risks = claims(answer.risks, LIMITS.risks);
  const signals = Object.fromEntries(
    SIGNALS.map((key) => {
      const s = answer.signals[key];
      const cites = resolveCites(s.cites, sources);
      if (s.status === "unknown") return [key, { status: "unknown", text: null, cites: [] }];
      if (!cites.length) {
        dropped += 1;
        return [key, { status: "unknown", text: null, cites: [] }];
      }
      return [key, { status: s.status, text: s.text ? cut(s.text, LIMITS.text) : null, cites }];
    }),
  ) as Record<SignalKey, Signal>;
  const nextSteps: Grounded["nextSteps"] = [];
  for (const step of answer.nextSteps) {
    const cites = resolveCites(step.cites, sources);
    const title = cut(step.title, LIMITS.title);
    if (!cites.length || !title) dropped += 1;
    else nextSteps.push({ title, why: cut(step.why, LIMITS.text), dueDate: dueDate(step.dueDate, today), cites });
  }
  return { summary, signals, risks, nextSteps: nextSteps.slice(0, LIMITS.nextSteps), dropped };
}
