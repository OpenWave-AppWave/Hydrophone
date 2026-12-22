"use client";

import { useTranslations } from "next-intl";
import { useActionState } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Button } from "@/components/ui/button";
import { type NewPasswordState, setNewPasswordAction } from "./actions";

/** `resume`: the assistant's sign-in that led here, which goes on after the change. */
export function NewPasswordForm({ resume }: { resume: string | null }) {
  const t = useTranslations();
  const [state, action, pending] = useActionState(async (before: NewPasswordState, form: FormData) => {
    const result = await setNewPasswordAction(before, form);
    if (result.ok) window.location.assign(resume ?? "/");
    return result;
  }, {});
  return (
    <form action={action} className="grid gap-4">
      <Field id="password" name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={128} label={t("account.newPassword")} help={t("invite.passwordHelp")} />
      <Field id="repeat" name="repeat" type="password" autoComplete="new-password" required maxLength={128} label={t("account.repeatPassword")} />
      {state.error && <FormMessage error={t(`errors.${state.error}`)} />}
      <Button pending={pending || state.ok} type="submit">
        {pending || state.ok ? t("common.saving") : t("newPassword.submit")}
      </Button>
    </form>
  );
}
