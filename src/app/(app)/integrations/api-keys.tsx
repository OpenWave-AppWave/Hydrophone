"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { Field } from "@/components/field";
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
import { Checkbox, Radio } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import type { KeyInput, KeyRow } from "@/lib/connect/keys";
import { createApiKeyAction, revokeApiKeyAction } from "./actions";

const EXTRA = { api: ["pii:read", "write"], mcp: ["write"] } as const;
type Kind = keyof typeof EXTRA;
const DAYS = ["30", "90", "365", "never"] as const;
const TAP = "max-md:h-11";

/** 017 (FR-026, K20): the working keys, for tools and for AI clients, and a form for a new one. The key itself is shown once. */
export function ApiKeys({ keys }: { keys: KeyRow[] }) {
  const t = useTranslations("integrations.api");
  const tErrors = useTranslations("errors");
  const format = useFormatter();
  const [name, setName] = useState("");
  const [kind, setKind] = useState<Kind>("api");
  const [extra, setExtra] = useState<(typeof EXTRA)["api"][number][]>([]);
  const [days, setDays] = useState<string>("90");
  const [made, setMade] = useState<{ name: string; key: string } | null>(null);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const date = (d: Date) => format.dateTime(d, { dateStyle: "medium" });
  return (
    <div className="grid gap-6">
      {keys.length === 0 ? (
        <p className="text-sm text-text-secondary">{t("empty")}</p>
      ) : (
        <ul aria-label={t("list")} className="grid divide-y divide-border">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0">
              <div className="grid min-w-0 gap-1 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{k.name}</span>
                  <span className="font-mono text-xs text-text-secondary">…{k.last4}</span>
                  {k.expired && <Badge variant="neutral">{t("expired")}</Badge>}
                </div>
                <p className="text-text-secondary">{k.scopes.map((s) => t(`scopes.${s === "write" && k.scopes.includes("mcp") ? "propose" : (s as KeyInput["scopes"][number])}`)).join(" · ")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("created", { name: k.createdBy ?? "—", date: date(k.createdAt) })}
                  {" · "}
                  {k.expiresAt ? t(k.expired ? "expiredOn" : "expiresOn", { date: date(k.expiresAt) }) : t("noExpiry")}
                  {" · "}
                  {k.lastUsedAt ? t("lastUsed", { date: format.dateTime(k.lastUsedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverUsed")}
                </p>
              </div>
              <RevokeKey id={k.id} name={k.name} onRevoked={() => made?.key.endsWith(k.last4) && setMade(null)} />
            </li>
          ))}
        </ul>
      )}

      {made && (
        <div role="status" className="grid gap-2">
          <p className="text-sm font-medium [overflow-wrap:anywhere]">{t("madeTitle", { name: made.name })}</p>
          <CopyField value={made.key} label={t("madeLabel")} />
          <p className="text-sm text-text-secondary">{t("madeOnce")}</p>
        </div>
      )}

      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          startTransition(async () => {
            setError(undefined);
            setMade(null);
            const result = await createApiKeyAction({ name, scopes: [kind === "mcp" ? "mcp" : "read", ...extra], days: days === "never" ? null : (Number(days) as 30 | 90 | 365) });
            if (!result.ok) return setError(tErrors(result.error));
            setMade({ name: name.trim(), key: result.key });
            setName("");
            setExtra([]);
          });
        }}
      >
        <Field id="api-key-name" label={t("name")} help={t("nameHelp")} required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" className={TAP} />
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("kind")}</legend>
          {(["api", "mcp"] as const).map((k) => (
            <div key={k} className="grid">
              <label className="flex min-h-8 items-center gap-2 text-sm max-md:min-h-11">
                <Radio
                  name="api-key-kind"
                  checked={kind === k}
                  aria-describedby={`api-kind-${k}`}
                  onChange={() => {
                    setKind(k);
                    setExtra([]);
                  }}
                />
                {t(`kinds.${k}`)}
              </label>
              <p id={`api-kind-${k}`} className="pl-6 text-xs text-muted-foreground">
                {t(`kindHelp.${k}`)}
              </p>
            </div>
          ))}
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-1 text-sm font-medium">{t("access")}</legend>
          <label className="flex min-h-8 items-center gap-2 text-sm max-md:min-h-11">
            <Checkbox checked disabled readOnly />
            {t("scopes.read")}
          </label>
          {EXTRA[kind].map((scope) => (
            <div key={scope} className="grid">
              <label className="flex min-h-8 items-center gap-2 text-sm max-md:min-h-11">
                <Checkbox checked={extra.includes(scope)} aria-describedby={`api-scope-${scope}`} onChange={(e) => setExtra((now) => (e.target.checked ? [...now, scope] : now.filter((s) => s !== scope)))} />
                {t(`scopes.${kind === "mcp" ? "propose" : scope}`)}
              </label>
              <p id={`api-scope-${scope}`} className="pl-6 text-xs text-muted-foreground">
                {t(`scopeHelp.${kind === "mcp" ? "propose" : scope}`)}
              </p>
            </div>
          ))}
        </fieldset>
        <div className="grid max-w-60 gap-1.5">
          <Label htmlFor="api-key-days">{t("expiry")}</Label>
          <Select id="api-key-days" value={days} onValueChange={setDays} options={DAYS.map((d) => ({ value: d, label: d === "never" ? t("never") : t("days", { days: Number(d) }) }))} className={TAP} />
        </div>
        <Button type="submit" pending={pending} className={`justify-self-start ${TAP}`}>
          {t("create")}
        </Button>
        {error && <FormMessage error={error} />}
      </form>
    </div>
  );
}

function RevokeKey({ id, name, onRevoked }: { id: string; name: string; onRevoked: () => void }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className={`text-destructive ${TAP}`} aria-label={t("integrations.api.revokeNamed", { name })}>
          {t("integrations.api.revoke")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="[overflow-wrap:anywhere]">{t("integrations.api.revokeTitle", { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t("integrations.api.revokeBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const result = await revokeApiKeyAction(id);
                if (result.ok) onRevoked();
                toast(result.ok ? { title: t("integrations.api.revoked") } : { variant: "error", title: t(`errors.${result.error}`) });
              });
            }}
          >
            {t("integrations.api.revokeConfirm")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
