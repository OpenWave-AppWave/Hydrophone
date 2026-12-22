"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ORIGIN_KINDS } from "@/db/schema";
import { MAX, noteInput, parseForm } from "@/lib/crm-input";
import { allowAnalysis } from "@/lib/connect/recordings";
import { withoutQueryValues } from "@/lib/db";
import { addNote, deleteNote, type NoteParent, restoreNote } from "@/lib/notes";
import { queueAnalyses, type Subject } from "@/lib/queue";
import { deleteReceived } from "@/lib/received";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { requireMember } from "@/lib/session";

const parent = z.union([z.strictObject({ personId: z.uuid() }), z.strictObject({ companyId: z.uuid() }), z.strictObject({ dealId: z.uuid() })]);
// The deleted row travels to the browser and back for Undo, sealed so it cannot be altered (author, time, parent).
const UNDO_AAD = "note:undo";
// Only as long as the Undo toast offers it (8 s), plus a margin for a slow answer.
const UNDO_MS = 15_000;
// A note of MAX.note 3-byte characters, JSON-escaped at worst, plus the other fields, in base64.
const UNDO_TOKEN_MAX = Math.ceil(((MAX.note * 6 + 3_000) * 4) / 3);
const undoRow = z.object({
  id: z.uuid(),
  body: z.string(),
  personId: z.uuid().nullable(),
  companyId: z.uuid().nullable(),
  dealId: z.uuid().nullable(),
  authorId: z.string().nullable(),
  originKind: z.enum(ORIGIN_KINDS).nullable(),
  originId: z.uuid().nullable(),
  originName: z.string().nullable(),
  createdAt: z.coerce.date(),
  deletedAt: z.number(),
});
const refresh = () => revalidatePath("/(app)", "layout");

export async function addNoteAction(to: NoteParent, form: FormData) {
  const { user } = await requireMember();
  const target = parent.safeParse(to);
  if (!target.success) return { ok: false, error: "not_found" } as const;
  const parsed = parseForm(noteInput, form);
  if (!parsed.ok) return { ok: false, error: parsed.errors.body } as const;
  if (!(await withoutQueryValues(addNote(user.id, target.data, parsed.data.body)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}

export async function deleteNoteAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  const deleted = id.success ? await withoutQueryValues(deleteNote(id.data)) : null;
  if (!deleted) return { ok: false, error: "not_found" } as const;
  // 012 (FR-008): analyses that cited the note were cleared with it and are analysed again without it.
  await queueAnalyses(deleted.purged);
  refresh();
  return { ok: true, undo: encryptSecret(JSON.stringify({ ...deleted.row, deletedAt: Date.now() }), UNDO_AAD) } as const;
}

export async function deleteReceivedAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  const purged: Subject[] = [];
  if (!id.success || !(await withoutQueryValues(deleteReceived(id.data, purged)))) return { ok: false, error: "not_found" } as const;
  await queueAnalyses(purged);
  refresh();
  return { ok: true } as const;
}

/** 017 (FR-048): analyses may read this received recording from now on. */
export async function allowAnalysisAction(noteId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!id.success || !(await withoutQueryValues(allowAnalysis(user, id.data)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}

export async function restoreNoteAction(token: string) {
  await requireMember();
  let row: z.infer<typeof undoRow>;
  try {
    row = undoRow.parse(JSON.parse(decryptSecret(z.string().max(UNDO_TOKEN_MAX).parse(token), UNDO_AAD)));
  } catch {
    return { ok: false, error: "undo_expired" } as const;
  }
  const { deletedAt, ...note } = row;
  if (Date.now() - deletedAt > UNDO_MS) return { ok: false, error: "undo_expired" } as const;
  if (!(await withoutQueryValues(restoreNote(note)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}
