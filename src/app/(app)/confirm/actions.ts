"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { decideErasure } from "@/lib/connect/erased";
import { type ConfirmOutcome, confirmProposal, dismissProposal, personToErase } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
import { deletePerson } from "@/lib/people";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { requireMember } from "@/lib/session";

const refresh = () => revalidatePath("/(app)", "layout");
const confirmInput = z.strictObject({ id: z.uuid(), version: z.string().max(40).nullable(), values: z.record(z.string().max(40), z.string().max(10_000)), target: z.string().max(40) });

/** 017 (FR-039): writes an AI client's proposal as the member edited it. */
export async function confirmProposalAction(input: unknown): Promise<ConfirmOutcome> {
  const { user } = await requireMember();
  const parsed = confirmInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "proposal_gone" };
  const result = await withoutQueryValues(confirmProposal(user.id, parsed.data));
  if (result.ok || result.error !== "invalid") refresh();
  return result;
}

export async function dismissProposalAction(id: unknown) {
  const { user } = await requireMember();
  const parsed = z.uuid().safeParse(id);
  const done = parsed.success && (await withoutQueryValues(dismissProposal(user.id, parsed.data)));
  refresh();
  return done ? ({ ok: true } as const) : ({ ok: false, error: "proposal_gone" } as const);
}

/** 017 (FR-025): "Delete here too": the person goes as if a member deleted them on their page. */
export async function eraseHereAction(id: unknown) {
  const { user } = await requireMember();
  const parsed = z.uuid().safeParse(id);
  const personId = parsed.success ? await withoutQueryValues(personToErase(parsed.data)) : null;
  const purged: Subject[] = [];
  const done = parsed.success && personId && (await withoutQueryValues(deletePerson(personId, purged, (tx) => decideErasure(tx, user.id, parsed.data))));
  if (done) await queueAnalyses(purged);
  refresh();
  return done ? ({ ok: true } as const) : ({ ok: false, error: "proposal_gone" } as const);
}
