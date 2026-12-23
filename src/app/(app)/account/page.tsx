import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { PageHeader } from "@/components/page-header";
import { activeKeys } from "@/lib/connect/keys";
import { withoutQueryValues } from "@/lib/db";
import { workingGrants } from "@/lib/oauth-grants";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { publicPushKey } from "@/lib/push/send";
import { LeadTimeSelect, PasswordForm, PreferenceToggle, ProfileForm, PushDevice } from "./account-forms";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("title") };
}

export default async function AccountPage() {
  const [{ user }, t] = await Promise.all([requireMember(), getTranslations()]);
  const [mail, publicKey, keys, assistants] = await Promise.all([smtpStatus(), publicPushKey(), withoutQueryValues(activeKeys(user.id)), withoutQueryValues(workingGrants(user.id))]);
  return (
    <div className="grid w-full max-w-work gap-6">
      <PageHeader title={t("account.title")} />
      <section aria-labelledby="profile-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <h2 id="profile-title" className="text-base font-medium">
          {t("account.profile")}
        </h2>
        <ProfileForm name={user.name} email={user.email} />
      </section>
      <section aria-labelledby="password-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <h2 id="password-title" className="text-base font-medium">
          {t("account.passwordTitle")}
        </h2>
        <PasswordForm publicKey={publicKey} />
        {/* The mail server this member answered for stopped with the old password. */}
        {mail && !mail.trusted && mail.updatedById === user.id && (
          <p role="status" className="text-sm">
            {t.rich("account.mailWaits", { link: (chunks) => <Link href="/integrations#mail" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link> })}
          </p>
        )}
        {keys + assistants > 0 && (
          <p className="text-sm text-text-secondary">
            {t.rich("account.workingKeys", { keys, assistants, link: (chunks) => <Link href="/integrations#api-title" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</Link> })}
          </p>
        )}
      </section>
      <section aria-labelledby="reminders-title" className="surface-panel grid gap-5 rounded-lg p-5">
        <h2 id="reminders-title" className="text-base font-medium">
          {t("account.reminders")}
        </h2>
        <div className="grid gap-4">
          <h3 className="text-sm font-medium">{t("account.push.title")}</h3>
          <PushDevice publicKey={publicKey} />
          <LeadTimeSelect value={user.pushLeadMinutes as 0 | 15 | 60} />
          <PreferenceToggle name="pushTitles" on={user.pushTitles} label={t("account.push.titles")} help={t("account.push.titlesHelp")} />
        </div>
        <fieldset className="grid gap-3">
          <legend className="mb-3 text-sm font-medium">{t("account.morning.legend")}</legend>
          <PreferenceToggle name="taskEmail" on={user.taskEmail} label={t("account.morning.email")} help={t("account.morning.emailHelp")} />
          <PreferenceToggle name="taskPush" on={user.taskPush} label={t("account.morning.push")} help={t("account.morning.pushHelp")} />
        </fieldset>
      </section>
      <section aria-labelledby="language-title" className="surface-panel grid gap-3 rounded-lg p-5">
        <h2 id="language-title" className="text-base font-medium">
          {t("language.label")}
        </h2>
        <p className="text-sm text-text-secondary">{t("account.languageHelp")}</p>
        <LocaleSwitcher withLabel />
      </section>
    </div>
  );
}
