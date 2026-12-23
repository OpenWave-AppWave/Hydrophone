"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { dealInput, MAX, parseForm } from "@/lib/crm-input";
import { activeFields, currentCustom, parseCustom } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { createDeal, deleteDeal, moveDeal, type MoveUndo, updateDeal } from "@/lib/deals";
import { SEARCH_MAX, SEARCH_MIN } from "@/lib/extraction/read";
import { searchPeople } from "@/lib/people";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { saveForm } from "@/lib/inline-edit";
import { requireMember } from "@/lib/session";

export type DealFormState = { ok?: boolean; id?: string; name?: string; error?: string; errors?: Record<string, string> };

// Errors that belong to one field of the form.
const FIELD_OF: Record<string, string> = { company_missing: "companyId", person_missing: "personId", person_not_in_company: "personId", owner_inactive: "ownerId", stage_missing: "stageId" };
const refresh = () => revalidatePath("/(app)", "layout");

const peopleSearch = z.object({ companyId: z.uuid().nullable(), q: z.string().trim().min(SEARCH_MIN).max(SEARCH_MAX) });

/** The deal form's contact picker: people whose name contains `q`, only the picked company's when one is picked. */
export async function searchDealPeopleAction(companyId: unknown, q: unknown) {
  await requireMember();
  const input = peopleSearch.safeParse({ companyId, q });
  if (!input.success) return [];
  return withoutQueryValues(searchPeople(input.data.q, input.data.companyId));
}

/** Creates a deal (`dealId` null) or saves its changes. */
export async function saveDealAction(dealId: string | null, form: FormData): Promise<DealFormState> {
  const { user } = await requireMember();
  const id = z.uuid().nullable().safeParse(dealId);
  if (!id.success) return { error: "not_found" };
  const parsed = parseForm(dealInput, form);
  const custom = parseCustom(await activeFields("deal"), form, id.data ? await currentCustom("deal", id.data) : {});
  if (!parsed.ok || !custom.ok) return { errors: { ...(parsed.ok ? {} : parsed.errors), ...(custom.ok ? {} : custom.errors) } };
  const loaded = z.uuid().safeParse(form.get("loadedStageId"));
  if (id.data && !loaded.success) return { error: "changed" };
  const result = await withoutQueryValues(
    id.data && loaded.success ? saveForm(user.id, "deal", id.data, form.get("version"), (tx) => updateDeal(id.data!, user.id, parsed.data, loaded.data, tx, custom.values), parsed.data.stageId) : createDeal(user.id, parsed.data, undefined, custom.values),
  );
  if (!result.ok) return FIELD_OF[result.error] ? { errors: { [FIELD_OF[result.error]]: result.error } } : { error: result.error };
  refresh();
  return { ok: true, id: result.id, name: parsed.data.title };
}

// What a move replaced travels to the browser and back for Undo, sealed so it cannot be altered (closed date, reason).
const UNDO_AAD = "deal:undo";
// Only as long as the Undo toast offers it (8 s), plus a margin for a slow answer.
const UNDO_MS = 15_000;
const undoToken = z.object({
  dealId: z.uuid(),
  from: z.uuid(),
  to: z.uuid(),
  closedAt: z.iso.datetime().nullable(),
  lostReason: z.string().max(MAX.lostReason).nullable(),
  movedAt: z.number(),
});

/** Board and deal page, within the deal's pipeline; the answer carries a sealed token for Undo. */
export async function moveDealAction(dealId: string, stageId: string, lostReason?: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(dealId);
  const to = z.uuid().safeParse(stageId);
  const reason = z.string().trim().max(MAX.lostReason).optional().safeParse(lostReason);
  if (!id.success || !to.success || !reason.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(moveDeal(id.data, to.data, user.id, { lostReason: reason.data || null }));
  refresh();
  if (!result.ok) return result;
  const moved = result.undo.from !== result.undo.to;
  return { ok: true, moved, undo: moved ? encryptSecret(JSON.stringify({ ...result.undo, dealId: id.data, movedAt: Date.now() }), UNDO_AAD) : undefined } as const;
}

/** Puts the deal back where the move found it, unless it has moved on since. */
export async function undoMoveDealAction(token: string) {
  const { user } = await requireMember();
  let undo: MoveUndo & { dealId: string; movedAt: number };
  try {
    undo = undoToken.parse(JSON.parse(decryptSecret(z.string().max(4_000).parse(token), UNDO_AAD)));
  } catch {
    return { ok: false, error: "changed" } as const;
  }
  if (Date.now() - undo.movedAt > UNDO_MS) return { ok: false, error: "changed" } as const;
  const result = await withoutQueryValues(moveDeal(undo.dealId, undo.from, user.id, { undo }));
  refresh();
  return result.ok ? ({ ok: true } as const) : result;
}

export async function deleteDealAction(dealId: string) {
  await requireMember();
  const id = z.uuid().safeParse(dealId);
  // No revalidatePath: it would re-render this (now missing) deal's page before the client leaves it.
  const purged: Subject[] = [];
  if (!id.success || !(await withoutQueryValues(deleteDeal(id.data, purged)))) return { ok: false, error: "not_found" };
  await queueAnalyses(purged);
  return { ok: true };
}
