"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { type ConfirmOutcome, confirmProposal, dismissProposal } from "@/lib/connect/proposals";
import { withoutQueryValues } from "@/lib/db";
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
