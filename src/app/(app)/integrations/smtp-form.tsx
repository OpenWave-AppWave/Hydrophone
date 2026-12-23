"use client";

import { runLong } from "@/lib/run-long";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, type ReactNode, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { Replaceable } from "@/components/replaceable";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { confirmSmtpAction, type SmtpInput } from "./actions";
import { ConfirmEnd } from "./api-keys";

type Saved = { host: string; port: number; username: string; fromEmail: string; fromName: string } | null;

/** Shown while nobody answers for the server: the one who did lost access or changed their password. */
export function SmtpConfirm({ host, seen }: { host: string; seen: string }) {
  const t = useTranslations("integrations.smtp");
  const tErrors = useTranslations("errors");
  const router = useRouter();
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      setError(undefined);
      const result = await confirmSmtpAction(own, seen);
      setOwn("");
      if (!result.ok) setError(tErrors(result.error));
      // Nothing changed after a wrong password: the button is free again at once.
      if (result.ok || result.error !== "wrong_password") router.refresh();
    });
  };
  return (
    <form method="post" onSubmit={submit} className="grid gap-4">
      <p className="max-w-prose text-sm [overflow-wrap:anywhere]">{t("confirm.why", { host })}</p>
      <div className="grid items-end gap-4 sm:grid-cols-2">
        <Field id="smtp-confirm-password" type="password" label={t("ownPassword")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
        <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
          {t("confirm.submit")}
        </Button>
      </div>
      <FormMessage error={error} />
    </form>
  );
}

/** The SMTP server Hydrophone sends its own mail through (password reset links, invites); `children` says which one is saved. */
export function Smtp({ saved, readable, trusted, children }: { saved: Saved; readable: boolean; trusted: boolean; children?: ReactNode }) {
  const t = useTranslations("integrations.smtp");
  const tErrors = useTranslations("errors");
  const toast = useToast();
  const router = useRouter();
  return (
    <Replaceable
      name={t("title")}
      saved={saved !== null}
      attention={!readable}
      summary={children}
      actions={
        <>
          {readable && trusted && <SendTest />}
          <ConfirmEnd
            label={t("remove")}
            ariaLabel={t("removeNamed")}
            title={t("removeTitle")}
            body={t("removeBody")}
            confirm={t("removeConfirm")}
            onConfirm={async () => {
              const result = await runLong("clearSmtp");
              toast(result.ok ? { title: t("removed") } : { variant: "error", title: tErrors(result.error) });
              router.refresh();
            }}
          />
        </>
      }
    >
      {({ done, cancel }) => <SmtpForm saved={saved} keep={saved !== null && readable} done={done} cancel={cancel} />}
    </Replaceable>
  );
}

function SendTest() {
  const t = useTranslations();
  const [message, setMessage] = useState<{ error?: string; success?: string }>({});
  const [pending, startTransition] = useTransition();
  const send = () =>
    startTransition(async () => {
      setMessage({});
      const result = await runLong("sendSmtpTest");
      if (result.ok) return setMessage({ success: t("integrations.smtp.test.sent", { email: result.to }) });
      const error = result.error as typeof result.error | "generic"; // "generic": runLong got no answer
      setMessage({ error: error === "rate_limited" || error === "generic" ? t(`errors.${error}`) : t("integrations.smtp.test.failed", { reason: t(`connection.${error}`) }) });
    });
  return (
    <>
      <Button type="button" variant="secondary" pending={pending} onClick={send}>
        {t("integrations.smtp.test.send")}
      </Button>
      <FormMessage error={message.error} success={message.success} className="order-last w-full" />
    </>
  );
}

function SmtpForm({ saved, keep, done, cancel }: { saved: Saved; keep: boolean; done: () => void; cancel: (disabled?: boolean) => ReactNode }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [values, setValues] = useState<SmtpInput>({
    host: saved?.host ?? "",
    port: String(saved?.port ?? 587),
    username: saved?.username ?? "",
    password: "",
    fromEmail: saved?.fromEmail ?? "",
    fromName: saved?.fromName ?? "Hydrophone",
  });
  const [own, setOwn] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const set = (key: keyof SmtpInput) => (e: { target: { value: string } }) => setValues({ ...values, [key]: e.target.value });

  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = await runLong("saveSmtp", values, own);
          setOwn("");
          if (result.ok) {
            toast({ title: t("integrations.smtp.saved") });
            done();
            return router.refresh();
          }
          if ("detail" in result) return setError(t("integrations.smtp.connection", { reason: t(`connection.${result.detail}`) }));
          if ("field" in result) return setError(t("integrations.smtp.invalid", { field: t(`integrations.smtp.fields.${result.field || "host"}`) }));
          setError(t(`errors.${result.error}`));
        });
      }}
    >
      <div className="grid items-start gap-4 sm:grid-cols-[1fr_12rem]">
        <Field id="smtp-host" label={t("integrations.smtp.fields.host")} placeholder="smtp.postmarkapp.com" required maxLength={253} value={values.host} onChange={set("host")} autoComplete="off" />
        <Field id="smtp-port" type="number" inputMode="numeric" min={1} max={65535} label={t("integrations.smtp.fields.port")} help={t("integrations.smtp.portHelp")} required value={String(values.port)} onChange={set("port")} />
      </div>
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <Field id="smtp-username" label={t("integrations.smtp.fields.username")} required maxLength={254} value={values.username} onChange={set("username")} autoComplete="off" />
        <Field
          id="smtp-password"
          type="password"
          label={t("integrations.smtp.fields.password")}
          help={keep ? t("integrations.smtp.passwordKeep") : undefined}
          required={!keep}
          maxLength={500}
          value={values.password}
          onChange={set("password")}
          autoComplete="new-password"
        />
        <Field id="smtp-from-email" type="email" label={t("integrations.smtp.fields.fromEmail")} help={t("integrations.smtp.fromHelp")} required maxLength={254} value={values.fromEmail} onChange={set("fromEmail")} />
        <Field id="smtp-from-name" label={t("integrations.smtp.fields.fromName")} required maxLength={100} value={values.fromName} onChange={set("fromName")} />
        <Field id="smtp-own-password" type="password" label={t("integrations.smtp.ownPassword")} help={t("integrations.smtp.ownPasswordHelp")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" pending={pending}>
          {t("integrations.smtp.save")}
        </Button>
        {cancel(pending)}
      </div>
      <FormMessage error={error} />
    </form>
  );
}
