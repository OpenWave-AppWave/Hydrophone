"use server";

import { sameSession } from "@/lib/team";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { confirmProposals, dismissProposals, rerunExtraction, type UndoData, undoConfirm } from "@/lib/extraction/apply";
import { type RecordHit, SEARCH_MAX, SEARCH_MIN, searchRecords } from "@/lib/extraction/read";
import { mayStartPaid } from "@/lib/paid";
import { queueAnalyses, queueExtraction, type Subject } from "@/lib/queue";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { requireMember } from "@/lib/session";

const refresh = () => revalidatePath("/(app)", "layout");
// What a confirm wrote travels to the browser and back for Undo, sealed so it cannot be altered.
const UNDO_AAD = "voice:undo";
// Only as long as the Undo toast offers it (8 s), plus a margin for a slow answer.
const UNDO_MS = 15_000;

const items = z
  .array(
    z.strictObject({
      id: z.uuid(),
      include: z.boolean(),
      // Custom fields: `cf:<uuid>:currency` is 48 characters.
      values: z.record(z.string().max(60), z.string().max(10_000)),
      choices: z.record(z.string().max(40), z.string().max(100)),
    }),
  )
  .max(50);
const undoToken = z.object({
  noteId: z.uuid(),
  version: z.number().int(),
  changes: z.array(z.uuid()).max(500),
  stamps: z.array(z.object({ type: z.enum(["person", "company", "deal", "task", "note"]), id: z.uuid(), at: z.iso.datetime() })).max(200),
  attached: z.boolean(),
  confirmedAt: z.number(),
});

/** Writes the ticked proposals as edited; the answer carries a sealed token for Undo, or the errors per proposal. */
export async function confirmProposalsAction(noteId: string, version: number, input: unknown) {
  const { user, session } = await requireMember();
  const id = z.uuid().safeParse(noteId);
  const v = z.number().int().safeParse(version);
  const list = items.safeParse(input);
  if (!id.success || !v.success || !list.success) return { ok: false, error: "not_found" } as const;
  const result = await withoutQueryValues(confirmProposals(id.data, v.data, list.data, user.id, sameSession(user, session)));
  refresh();
  if (!result.ok) return result;
  return { ok: true, applied: result.applied, undo: encryptSecret(JSON.stringify({ ...result.undo, confirmedAt: Date.now() }), UNDO_AAD) } as const;
}

export async function undoProposalsAction(token: string) {
  const { user, session } = await requireMember();
  let undo: UndoData & { confirmedAt: number };
  try {
    undo = undoToken.parse(JSON.parse(decryptSecret(z.string().max(100_000).parse(token), UNDO_AAD)));
  } catch {
    return { ok: false, error: "undo_expired" } as const;
  }
  if (Date.now() - undo.confirmedAt > UNDO_MS) return { ok: false, error: "undo_expired" } as const;
  const purged: Subject[] = [];
  const result = await withoutQueryValues(undoConfirm(undo, user.id, purged, sameSession(user, session)));
  await queueAnalyses(purged);
  refresh();
  return result;
}

export async function dismissProposalsAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!id.success || !(await withoutQueryValues(dismissProposals(id.data)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}

/** Asks the LLM again with the same transcript. */
export async function rerunExtractionAction(noteId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!mayStartPaid(user.id)) return { ok: false, error: "paid_used_up" } as const;
  if (!id.success || !(await withoutQueryValues(rerunExtraction(id.data)))) return { ok: false, error: "not_found" } as const;
  await queueExtraction(id.data);
  refresh();
  return { ok: true } as const;
}

const search = z.object({ types: z.array(z.enum(["person", "company", "deal"])).min(1).max(3), q: z.string().trim().min(SEARCH_MIN).max(SEARCH_MAX) });

/** The record pickers' search (proposals, assigning a note): at most 20 records whose name contains `q`. */
export async function searchRecordsAction(types: unknown, q: unknown): Promise<RecordHit[]> {
  await requireMember();
  const input = search.safeParse({ types, q });
  if (!input.success) return [];
  return searchRecords([...new Set(input.data.types)], input.data.q);
}
