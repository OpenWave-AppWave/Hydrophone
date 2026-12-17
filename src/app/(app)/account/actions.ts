"use server";

import { revalidatePath } from "next/cache";
import { withoutQueryValues } from "@/lib/db";
import { validateNewPassword } from "@/lib/passwords";
import { requireMember } from "@/lib/session";
import { changeOwnPassword, memberName, updateProfile } from "@/lib/team";

export type FormState = { ok?: boolean; error?: string };

export async function updateProfileAction(_state: FormState, form: FormData): Promise<FormState> {
  const { user } = await requireMember();
  const name = memberName.safeParse(form.get("name"));
  if (!name.success) return { error: "invalid_name" };
  await withoutQueryValues(updateProfile(user.id, { name: name.data }));
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function changePasswordAction(_state: FormState, form: FormData): Promise<FormState> {
  const { user, session } = await requireMember();
  const current = String(form.get("currentPassword") ?? "");
  const next = String(form.get("newPassword") ?? "");
  if (next !== String(form.get("repeatPassword") ?? "")) return { error: "password_mismatch" };
  if (current.length > 1024) return { error: "wrong_password" };
  const passwordError = await validateNewPassword(next);
  if (passwordError) return { error: passwordError };
  const result = await withoutQueryValues(changeOwnPassword(user.id, session.token, current, next));
  return result.ok ? { ok: true } : { error: result.error };
}

/** Account page: the morning task email on or off. */
export async function setTaskEmailAction(on: boolean) {
  const { user: member } = await requireMember();
  if (typeof on !== "boolean") return { ok: false, error: "generic" } as const;
  await withoutQueryValues(updateProfile(member.id, { taskEmail: on }));
  revalidatePath("/account");
  return { ok: true } as const;
}
