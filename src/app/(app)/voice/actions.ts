"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { mayStartPaid } from "@/lib/paid";
import { queueAnalyses, queueTranscription } from "@/lib/queue";
import { requireMember } from "@/lib/session";
import { assignVoiceNote, deleteVoiceNote, retryTranscription } from "@/lib/voice-notes";

const parent = z.union([z.strictObject({ personId: z.uuid() }), z.strictObject({ companyId: z.uuid() }), z.strictObject({ dealId: z.uuid() })]);
const refresh = () => revalidatePath("/(app)", "layout");

export async function deleteVoiceNoteAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  const deleted = id.success ? await withoutQueryValues(deleteVoiceNote(id.data)) : null;
  if (!deleted) return { ok: false, error: "not_found" } as const;
  // 012 (FR-008): analyses that cited the recording were cleared with it and are analysed again without it.
  await queueAnalyses(deleted.purged);
  refresh();
  return { ok: true } as const;
}

export async function retryTranscriptionAction(noteId: string) {
  const { user } = await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!mayStartPaid(user.id)) return { ok: false, error: "paid_used_up" } as const;
  const retried = id.success ? await withoutQueryValues(retryTranscription(id.data)) : null;
  if (!retried) return { ok: false, error: "not_found" } as const;
  await queueTranscription([retried]);
  refresh();
  return { ok: true } as const;
}

export async function assignVoiceNoteAction(noteId: string, to: unknown) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  const target = parent.safeParse(to);
  if (!id.success || !target.success || !(await withoutQueryValues(assignVoiceNote(id.data, target.data)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}
