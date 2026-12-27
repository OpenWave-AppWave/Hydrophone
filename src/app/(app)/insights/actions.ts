"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { aiConfig } from "@/lib/ai/settings";
import { withoutQueryValues } from "@/lib/db";
import { saveSpeakerLabels } from "@/lib/insights/labels";
import { requestAnalysis } from "@/lib/insights/run";
import { MANUAL_PER_HOUR, SPEAKER_ROLES } from "@/lib/insights/schema";
import { analysisQueued, queueAnalysis } from "@/lib/queue";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

const subject = z.strictObject({ type: z.enum(["deal", "person"]), id: z.uuid() });
const refresh = () => revalidatePath("/(app)", "layout");

/** Analyse, Update or Retry on a deal or person (FR-001): one at a time per record, at most 10 per member per hour (SR-008). */
export async function analyseAction(input: unknown) {
  const { user } = await requireMember();
  const parsed = subject.safeParse(input);
  if (!parsed.success) return { ok: false, error: "not_found" } as const;
  if (!(await aiConfig()).llm.key) return { ok: false, error: "llm_missing" } as const;
  if (!allow(`insight:${user.id}`, MANUAL_PER_HOUR, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const outcome = await withoutQueryValues(requestAnalysis(parsed.data, user.id, await analysisQueued(parsed.data)));
  if (outcome === "gone") return { ok: false, error: "not_found" } as const;
  if (outcome === "running") {
    // The page may be older than the run: it starts to show it and waits for the result.
    refresh();
    return { ok: false, error: "analysis_running" } as const;
  }
  await queueAnalysis(parsed.data);
  refresh();
  return { ok: true } as const;
}

const labels = z.record(z.string().max(40), z.strictObject({ role: z.enum(SPEAKER_ROLES), personId: z.uuid().optional() })).refine((l) => Object.keys(l).length <= 32);

/** Who is who in a recording (FR-011, SR-012); the record's analysis is queued again with the labels. */
export async function saveSpeakerLabelsAction(noteId: string, input: unknown) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(noteId);
  const parsed = labels.safeParse(input);
  if (!id.success || !parsed.success) return { ok: false, error: "invalid" } as const;
  // Each save queues an analysis: bounded like any other way to start one (AC-6), generous for clicking through.
  if (!allow(`speaker-labels:${user.id}`, 60, 3_600_000)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(saveSpeakerLabels(id.data, parsed.data));
  if (!result.ok) return result;
  // No rate-limit charge: the labels change what the analysis can tell apart (FR-011).
  if (result.subject && (await aiConfig()).llm.key && (await withoutQueryValues(requestAnalysis(result.subject, user.id))) === "requested") {
    await queueAnalysis(result.subject).catch((error) => console.error(`analysis queued later (${error instanceof Error ? error.name : "unknown"})`));
  }
  refresh();
  return { ok: true } as const;
}
