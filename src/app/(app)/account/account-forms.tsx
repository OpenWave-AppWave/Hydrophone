"use client";

import { useTranslations } from "next-intl";
import { useActionState, useOptimistic, useTransition } from "react";
import { useToast } from "@/components/toast";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { changePasswordAction, setTaskEmailAction, updateProfileAction } from "./actions";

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

export function PasswordForm() {
  const t = useTranslations();
  const [state, action, pending] = useActionState(changePasswordAction, {});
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

/** The morning task email, on or off at once. */
export function TaskEmailToggle({ on }: { on: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const [checked, setChecked] = useOptimistic(on);
  const [, startTransition] = useTransition();
  return (
    <div className="flex items-start gap-3">
      <input
        id="task-email"
        type="checkbox"
        checked={checked}
        aria-describedby="task-email-help"
        onChange={(e) => {
          const next = e.target.checked;
          startTransition(async () => {
            setChecked(next);
            const result = await setTaskEmailAction(next);
            toast(result.ok ? { title: t("account.taskEmailSaved") } : { variant: "error", title: t(`errors.${result.error}`) });
          });
        }}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5"
      />
      <div className="grid gap-0.5">
        <label htmlFor="task-email" className="cursor-pointer text-sm font-medium max-md:py-2">
          {t("account.taskEmail")}
        </label>
        <p id="task-email-help" className="text-xs text-muted-foreground">
          {t("account.taskEmailHelp")}
        </p>
      </div>
    </div>
  );
}
