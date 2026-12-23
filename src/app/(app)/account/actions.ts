"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { z } from "zod";
import { withoutQueryValues } from "@/lib/db";
import type { Locale } from "@/lib/locale";
import { validateNewPassword } from "@/lib/passwords";
import { publicPushKey, pushEndpoint, pushToMember, removeDevice, subscribeDevice, subscriptionInput, syncDevice, testMessage } from "@/lib/push/send";
import { allow } from "@/lib/rate-limit";
import { requireMember, signInAgain } from "@/lib/session";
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
  if (!result.ok) return { error: result.error };
  await signInAgain(user.email, next);
  return { ok: true };
}

const preference = z.discriminatedUnion("name", [
  z.object({ name: z.enum(["taskEmail", "taskPush", "pushTitles"]), on: z.boolean() }),
  z.object({ name: z.literal("pushLeadMinutes"), value: z.union([z.literal(0), z.literal(15), z.literal(60)]) }),
]);

/** Account page: the morning summary channels, the timed-push lead time and task titles on the lock screen. */
export async function setPreferenceAction(input: z.input<typeof preference>) {
  const { user: member } = await requireMember();
  const parsed = preference.safeParse(input);
  if (!parsed.success) return { ok: false, error: "generic" } as const;
  const p = parsed.data;
  await withoutQueryValues(updateProfile(member.id, p.name === "pushLeadMinutes" ? { pushLeadMinutes: p.value } : { [p.name]: p.on }));
  revalidatePath("/account");
  return { ok: true } as const;
}

/** This browser's subscription for the member and this session (FR-001). */
export async function subscribePushAction(json: unknown) {
  const { user, session } = await requireMember();
  if (!allow(`push-sub:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const input = subscriptionInput.safeParse(json);
  if (!input.success) return { ok: false, error: "invalid_subscription" } as const;
  if (!(await publicPushKey())) return { ok: false, error: "push_unavailable" } as const;
  await withoutQueryValues(subscribeDevice(user.id, session.id, input.data));
  return { ok: true } as const;
}

const syncInput = z.object({ subscription: subscriptionInput, previous: pushEndpoint.optional() });

/**
 * On app load (PushSync): re-attach this browser to the session, or "off" when it is not the member's (FR-013).
 * `previous` is the endpoint this browser had before re-subscribing under a replaced key.
 */
export async function syncPushAction(input: unknown) {
  const { user, session } = await requireMember();
  if (!allow(`push-sub:${user.id}`, 10, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const parsed = syncInput.safeParse(input);
  if (!parsed.success) return { ok: false, error: "invalid_subscription" } as const;
  if (!(await publicPushKey())) return { ok: false, error: "push_unavailable" } as const;
  return { ok: true, state: await withoutQueryValues(syncDevice(user.id, session.id, parsed.data.subscription, parsed.data.previous)) } as const;
}

export async function removePushAction(endpoint: unknown) {
  const { user } = await requireMember();
  if (typeof endpoint !== "string" || endpoint.length > 1024) return { ok: false, error: "invalid_subscription" } as const;
  await withoutQueryValues(removeDevice(user.id, endpoint));
  return { ok: true } as const;
}

/** A fixed test message to this device only (FR-011); another member's endpoint matches no row (AC-9). */
export async function sendTestPushAction(input: { endpoint: string }) {
  const { user } = await requireMember();
  if (!allow(`push-test:${user.id}`, 3, 60_000)) return { ok: false, error: "rate_limited" } as const;
  const endpoint = pushEndpoint.safeParse(input?.endpoint);
  if (!endpoint.success) return { ok: false, error: "invalid_subscription" } as const;
  if (!(await publicPushKey())) return { ok: false, error: "push_unavailable" } as const;
  const message = testMessage((await getLocale()) as Locale, process.env.BETTER_AUTH_URL ?? "");
  const { delivered } = await withoutQueryValues(pushToMember(user.id, message, { ttl: 600, urgency: "normal", topic: "test" }, endpoint.data));
  return delivered ? ({ ok: true } as const) : ({ ok: false, error: "push_failed" } as const);
}
