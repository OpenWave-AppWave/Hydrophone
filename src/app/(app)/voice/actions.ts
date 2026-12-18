"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import { queueTranscription } from "@/lib/queue";
import { requireMember } from "@/lib/session";
import { assignVoiceNote, deleteVoiceNote, retryTranscription } from "@/lib/voice-notes";

const parent = z.union([z.strictObject({ personId: z.uuid() }), z.strictObject({ companyId: z.uuid() }), z.strictObject({ dealId: z.uuid() })]);
const refresh = () => revalidatePath("/(app)", "layout");

export async function deleteVoiceNoteAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!id.success || !(await withoutQueryValues(deleteVoiceNote(id.data)))) return { ok: false, error: "not_found" } as const;
  refresh();
  return { ok: true } as const;
}

export async function retryTranscriptionAction(noteId: string) {
  await requireMember();
  const id = z.uuid().safeParse(noteId);
  if (!id.success || !(await withoutQueryValues(retryTranscription(id.data)))) return { ok: false, error: "not_found" } as const;
  await queueTranscription([id.data]);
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
