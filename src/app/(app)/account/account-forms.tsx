"use client";

import { useTranslations } from "next-intl";
import { useActionState, useEffect, useOptimistic, useState, useSyncExternalStore, useTransition } from "react";
import { useToast } from "@/components/toast";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { current, pushSupport, resetPushSync, subscribe, syncPush } from "@/components/push-device";
import { Button } from "@/components/ui/button";
import { runLong } from "@/lib/run-long";
import { changePasswordAction, removePushAction, setPreferenceAction, subscribePushAction, updateProfileAction } from "./actions";
import { Select } from "@/components/ui/select";

export function ProfileForm({ name, email }: { name: string; email: string }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(updateProfileAction, {});
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="account-email" type="email" value={email} readOnly label={t("common.email")} />
      <Field id="account-name" name="name" defaultValue={name} required maxLength={100} autoComplete="name" label={t("common.name")} error={state.error && t(`errors.${state.error}`)} />
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("common.save")}
        </Button>
        <FormMessage success={state.ok ? t("account.saved") : null} />
      </div>
    </form>
  );
}

export function PasswordForm({ publicKey }: { publicKey: string | null }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(changePasswordAction, {});
  // The change ended the session this browser's push reminders were tied to: tie them to the new one.
  useEffect(() => {
    if (!state.ok || !publicKey) return;
    resetPushSync();
    void syncPush(publicKey);
  }, [state, publicKey]);
  return (
    <form action={action} className="grid max-w-md gap-4">
      <Field id="current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={128} label={t("account.currentPassword")} />
      <Field id="new-password" name="newPassword" type="password" autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("account.passwordHelp")} />
      <Field id="repeat-password" name="repeatPassword" type="password" autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <div className="flex items-center gap-3">
        <Button pending={pending} type="submit">
          {pending ? t("common.saving") : t("account.changePassword")}
        </Button>
        <FormMessage success={state.ok ? t("account.passwordChanged") : null} />
      </div>
    </form>
  );
}

type Preference = "taskEmail" | "taskPush" | "pushTitles";
// The whole label row is the target: 44 px high below md (FR-017); the help lines up with the label text.
const CHECKBOX = "size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] disabled:cursor-default max-md:size-5";
const CHECKBOX_HELP = "pl-7 text-xs text-muted-foreground max-md:pl-8";

/** One member preference tickbox, saved at once. */
export function PreferenceToggle({ name, on, label, help }: { name: Preference; on: boolean; label: string; help: string }) {
  const t = useTranslations();
  const toast = useToast();
  const [checked, setChecked] = useOptimistic(on);
  const [, startTransition] = useTransition();
  return (
    <div className="grid gap-0.5">
      <label className="flex cursor-pointer items-center gap-3 text-sm font-medium max-md:min-h-11">
        <input
          type="checkbox"
          checked={checked}
          aria-describedby={`pref-${name}-help`}
          onChange={(e) => {
            const next = e.target.checked;
            startTransition(async () => {
              setChecked(next);
              const result = await setPreferenceAction({ name, on: next });
              toast(result.ok ? { title: t("account.saved") } : { variant: "error", title: t(`errors.${result.error}`) });
            });
          }}
          className={CHECKBOX}
        />
        {label}
      </label>
      <p id={`pref-${name}-help`} className={CHECKBOX_HELP}>
        {help}
      </p>
    </div>
  );
}

const LEADS = [0, 15, 60] as const;
const noChanges = () => () => {};

/** How long before a task's due time the timed push comes, for all the member's devices. */
export function LeadTimeSelect({ value }: { value: 0 | 15 | 60 }) {
  const t = useTranslations();
  const toast = useToast();
  const [selected, setSelected] = useOptimistic(value);
  const [, startTransition] = useTransition();
  return (
    <div className="grid max-w-xs gap-1.5">
      <label htmlFor="push-lead" className="text-sm font-medium">
        {t("account.push.lead")}
      </label>
      <Select
        id="push-lead"
        value={String(selected)}
        aria-describedby="push-lead-help"
        className="max-md:h-11"
        options={LEADS.map((minutes) => ({ value: String(minutes), label: t(`account.push.lead${minutes}`) }))}
        onValueChange={(v) => {
          const next = Number(v) as 0 | 15 | 60;
          startTransition(async () => {
            setSelected(next);
            const result = await setPreferenceAction({ name: "pushLeadMinutes", value: next });
            toast(result.ok ? { title: t("account.saved") } : { variant: "error", title: t(`errors.${result.error}`) });
          });
        }}
      />
      <p id="push-lead-help" className="text-xs text-muted-foreground">
        {t("account.push.leadHelp")}
      </p>
    </div>
  );
}

/**
 * "Notifications on this device" (FR-001, FR-002): the tickbox once the load-time sync has said whether this browser
 * is on, or why this browser cannot have notifications. `publicKey` is null when the server key cannot be read.
 */
export function PushDevice({ publicKey }: { publicKey: string | null }) {
  const t = useTranslations();
  const toast = useToast();
  // Read on every render: a permission the member just refused shows as blocked at once.
  const support = useSyncExternalStore(noChanges, pushSupport, () => null);
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (support === "ok" && publicKey) void syncPush(publicKey).then(setOn);
  }, [support, publicKey]);

  if (!publicKey) return <p className="text-sm text-text-secondary">{t("errors.push_unavailable")}</p>;
  if (support === "ios-install") return <p className="rounded-md border border-info/30 bg-info/10 px-3 py-2 text-sm text-foreground">{t("account.push.ios")}</p>;
  if (support === "blocked") return <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-foreground">{t("account.push.blocked")}</p>;
  if (support === "unsupported") return <p className="text-sm text-text-secondary">{t("account.push.unsupported")}</p>;

  const toggle = async (next: boolean) => {
    setBusy(true);
    setOn(next);
    try {
      if (next) {
        const subscription = await subscribe(publicKey);
        if (!subscription) {
          setOn(false);
          toast({ variant: "error", title: t("account.push.notAllowed") });
          return;
        }
        const result = await subscribePushAction(subscription.toJSON());
        if (!result.ok) {
          await subscription.unsubscribe();
          setOn(false);
          toast({ variant: "error", title: t(`errors.${result.error}`) });
          return;
        }
      } else {
        const subscription = await current();
        if (subscription) {
          await removePushAction(subscription.endpoint);
          await subscription.unsubscribe();
        }
      }
      toast({ title: t(next ? "account.push.on" : "account.push.off") });
    } catch {
      setOn(!next);
      toast({ variant: "error", title: t("errors.generic") });
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setTesting(true);
    const subscription = await current();
    const result = subscription ? await runLong("sendTestPush", { endpoint: subscription.endpoint }) : ({ ok: false, error: "push_failed" } as const);
    setTesting(false);
    toast(result.ok ? { title: t("account.push.testSent") } : { variant: "error", title: t(`errors.${result.error}`) });
  };

  return (
    <div className="grid gap-3">
      <div className="grid gap-0.5">
        <label className="flex cursor-pointer items-center gap-3 text-sm font-medium max-md:min-h-11">
          <input
            type="checkbox"
            checked={Boolean(on)}
            disabled={on === null || busy}
            aria-describedby="push-device-help"
            onChange={(e) => void toggle(e.target.checked)}
            className={CHECKBOX}
          />
          {t("account.push.device")}
        </label>
        <p id="push-device-help" className={CHECKBOX_HELP}>
          {t("account.push.deviceHelp")}
        </p>
      </div>
      {on && !busy && (
        <div>
          <Button type="button" variant="secondary" pending={testing} onClick={test} className="max-md:h-11">
            {t("account.push.test")}
          </Button>
        </div>
      )}
    </div>
  );
}
