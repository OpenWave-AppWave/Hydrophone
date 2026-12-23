"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
import { OwnPasswordField } from "@/components/own-password-field";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ConnectedApp } from "@/db/schema";
import type { ConnectionRow } from "@/lib/connect/connections";
import { runLong } from "@/lib/run-long";
import { createConnectionCodeAction, sendAgainAction } from "./actions";

const NAMES: Record<ConnectedApp, string> = { mailocean: "MailOcean", adtsunami: "ADTsunami" };
const TAP = "max-md:h-11";

/** What a code means: said for this card, or a common one. */
function useOceanError() {
  const t = useTranslations("integrations.ocean.errors");
  const tErrors = useTranslations("errors");
  return (code: string) => (t.has(code as Parameters<typeof t>[0]) ? t(code as Parameters<typeof t>[0]) : tErrors.has(code as Parameters<typeof tErrors>[0]) ? tErrors(code as Parameters<typeof tErrors>[0]) : tErrors("generic"));
}

/** 017 (US1): the other Ocean apps: each connected, with its state, or with the two ways to connect it. */
export function OceanSection({ apps, connections }: { apps: readonly ConnectedApp[]; connections: ConnectionRow[] }) {
  const t = useTranslations("integrations.ocean");
  return (
    <ul className="grid divide-y divide-border">
      {apps.map((app) => {
        const connection = connections.find((c) => c.app === app);
        return (
          <li key={app} className="py-5 first:pt-0">
            <section aria-labelledby={`ocean-${app}`} className="grid gap-4">
              <div className="grid gap-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h3 id={`ocean-${app}`} className="text-sm font-medium">
                    {NAMES[app]}
                  </h3>
                  {connection ? <Badge variant={connection.lastError || connection.undelivered ? "warning" : "success"}>{t(connection.lastError ? "trouble" : "connected")}</Badge> : <Badge variant="neutral">{t("off")}</Badge>}
                </div>
                <p className="max-w-prose text-sm text-text-secondary">{t(`about.${app}`)}</p>
              </div>
              {connection ? <Connected name={NAMES[app]} connection={connection} /> : <Connect app={app} name={NAMES[app]} />}
            </section>
          </li>
        );
      })}
    </ul>
  );
}

function Connected({ name, connection }: { name: string; connection: ConnectionRow }) {
  const t = useTranslations("integrations.ocean");
  const format = useFormatter();
  const errorText = useOceanError();
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const when = (date: Date) => format.dateTime(date, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div className="grid gap-3">
      <div className="grid gap-1 text-sm">
        <span className="font-medium break-all">{connection.baseUrl}</span>
        <p className="text-xs text-muted-foreground">
          {t("since", { name: connection.connectedBy ?? "—", date: connection.activatedAt ? when(connection.activatedAt) : "—" })}
          {connection.lastSuccessAt && ` · ${t("lastSuccess", { date: when(connection.lastSuccessAt) })}`}
        </p>
        {connection.lastError && connection.lastErrorAt && <p className="text-text-secondary">{t("lastError", { date: when(connection.lastErrorAt), error: errorText(connection.lastError) })}</p>}
      </div>
      {connection.undelivered > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
          <p className="text-warning">{t("undelivered", { count: connection.undelivered, name })}</p>
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            className={TAP}
            aria-label={t("sendAgainNamed", { name })}
            onClick={() =>
              start(async () => {
                const result = await sendAgainAction(connection.id);
                toast(result.ok ? { title: t("sentAgain") } : { title: errorText(result.error), variant: "error" });
              })
            }
          >
            {t("sendAgain")}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          pending={pending}
          className={TAP}
          aria-label={t("testNamed", { name })}
          onClick={() =>
            start(async () => {
              const result = await runLong("testAppConnection", connection.id);
              toast(result.ok ? { title: t("tested", { name }) } : { title: errorText(result.error), variant: "error" });
              router.refresh();
            })
          }
        >
          {t("test")}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button type="button" variant="destructive-ghost" disabled={pending} aria-label={t("disconnectNamed", { name })} className={TAP}>
              {t("disconnect")}
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("disconnectTitle", { name })}</AlertDialogTitle>
              <AlertDialogDescription>{t("disconnectBody", { name })}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel />
              <AlertDialogAction
                onClick={() =>
                  start(async () => {
                    const result = await runLong("disconnectApp", connection.id);
                    toast(result.ok ? { title: t(result.told ? "disconnected" : "disconnectedAlone", { name }) } : { title: errorText(result.error), variant: "error" });
                    router.refresh();
                  })
                }
              >
                {t("disconnect")}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </div>
  );
}

function Connect({ app, name }: { app: ConnectedApp; name: string }) {
  const t = useTranslations("integrations.ocean");
  const format = useFormatter();
  const errorText = useOceanError();
  const toast = useToast();
  const router = useRouter();
  const [made, setMade] = useState<{ code: string; address: string; worksFor: string; expiresAt: Date } | null>(null);
  const [making, startMaking] = useTransition();
  const [own, setOwn] = useState("");
  const [codeError, setCodeError] = useState<string>();
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [connecting, startConnecting] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <div className="grid gap-5">
      {/* Both ways need these: a code works only for the app at this address, and a session alone connects nothing. */}
      <Field id={`ocean-${app}-address`} label={t("theirAddress", { name })} type="url" inputMode="url" placeholder="https://" autoComplete="off" value={address} onChange={(e) => setAddress(e.target.value)} help={t("theirAddressHelp", { name })} className={TAP} />
      <OwnPasswordField id={`ocean-${app}-own-password`} value={own} onChange={setOwn} required={false} />
      <div className="grid gap-3">
        <p className="max-w-prose text-sm text-text-secondary">{t("give", { name })}</p>
        <div>
          <Button
            type="button"
            variant="secondary"
            pending={making}
            className={TAP}
            aria-label={`${t(made ? "makeAgain" : "make")}: ${name}`}
            onClick={() =>
              startMaking(async () => {
                setCodeError(undefined);
                const result = await createConnectionCodeAction(app, address, own);
                setOwn("");
                if (result.ok) setMade(result);
                else setCodeError(errorText(result.error));
              })
            }
          >
            {t(made ? "makeAgain" : "make")}
          </Button>
        </div>
        {made && (
          <div role="status" className="grid gap-3">
            <div className="grid gap-1.5">
              <span className="text-sm">{t("address")}</span>
              <CopyField value={made.address} label={t("addressNamed", { name })} />
            </div>
            <div className="grid gap-1.5">
              <span className="text-sm">{t("code")}</span>
              <CopyField value={made.code} label={t("codeNamed", { name })} />
            </div>
            <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{t("codeUntil", { name, address: made.worksFor, time: format.dateTime(made.expiresAt, { timeStyle: "short" }) })}</p>
          </div>
        )}
        <FormMessage error={codeError} />
      </div>
      <form
        method="post"
        noValidate
        aria-label={t("haveCode", { name })}
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          startConnecting(async () => {
            setError(undefined);
            const result = await runLong("connectApp", app, address, code, own);
            setOwn("");
            if (!result.ok) return setError(errorText(result.error));
            toast({ title: t("connectedNow", { name }) });
            router.refresh();
          });
        }}
      >
        <p className="text-sm font-medium">{t("haveCode", { name })}</p>
        <Field id={`ocean-${app}-code`} label={t("theirCode")} autoComplete="off" spellCheck={false} className={TAP} value={code} onChange={(e) => setCode(e.target.value)} />
        <div>
          <Button type="submit" pending={connecting} className={TAP} aria-label={t("connectNamed", { name })}>
            {t("connect")}
          </Button>
        </div>
        <FormMessage error={error} />
      </form>
    </div>
  );
}
