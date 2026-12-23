"use server";

import { refresh } from "next/cache";
import { withoutQueryValues } from "@/lib/db";
import { fieldText } from "@/lib/field-text";
import { parseFieldInput, saveField, undoField } from "@/lib/inline-edit";
import { queueLogos } from "@/lib/queue";
import { allow } from "@/lib/rate-limit";
import { requireMember } from "@/lib/session";

/** SR-009: saves and Undos share one bucket per member. */
const limited = (memberId: string) => !allow(`inline:${memberId}`, 60, 60_000);

export type SaveFieldAnswer =
  | { ok: true; values: Record<string, string>; undo: string | null }
  | { ok: false; error: "stale"; current: { values: Record<string, string>; text: string } }
  | { ok: false; error: string; key?: string; existing?: { id: string; name: string } };

/** 016: one field unit of a record, saved at once (plan "Action contracts"). */
export async function saveFieldAction(input: unknown): Promise<SaveFieldAnswer> {
  const { user } = await requireMember();
  if (limited(user.id)) return { ok: false, error: "rate_limited" };
  const parsed = parseFieldInput(input);
  if (!parsed.ok) return parsed;
  const result = await withoutQueryValues(saveField(user.id, parsed.data));
  // Only the current page re-renders (FR-026, SE-8): with the saved value, or with the colleague's on a conflict.
  if (result.ok) {
    if (parsed.data.type === "company" && parsed.data.field === "website") await queueLogos();
    refresh();
    return result;
  }
  if (result.error !== "stale" || !("current" in result)) return result;
  refresh();
  const text = await fieldText(parsed.data.type, result.current.columns, result.current.raw);
  return { ok: false, error: "stale", current: { values: result.current.values, text } };
}

export async function undoFieldAction(token: unknown) {
  const { user } = await requireMember();
  if (limited(user.id)) return { ok: false, error: "rate_limited" } as const;
  const result = await withoutQueryValues(undoField(user.id, token));
  if (result.ok) refresh();
  return result;
}
