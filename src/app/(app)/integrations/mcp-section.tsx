"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { GrantRow } from "@/lib/oauth-grants";
import { decodeTokensAction, disconnectAssistantAction } from "./actions";
import { ConfirmEnd } from "./api-keys";

/** `signIn`: false at a plain http address, where assistants can only use a key. 017 (FR-036, FR-037): how to connect an AI assistant, which ones are signed in, what they see of people, and what the tokens in its texts stand for. */
export function McpSection({ address, assistants, signIn }: { address: string; assistants: GrantRow[]; signIn: boolean }) {
  const t = useTranslations("integrations.api");
  const tErrors = useTranslations("errors");
  const format = useFormatter();
  const toast = useToast();
  const [text, setText] = useState("");
  const [decoded, setDecoded] = useState<{ text: string; unknown: number; same: boolean } | null>(null);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <>
      <section aria-labelledby="mcp-title" className="grid gap-4 border-t border-border pt-5">
        <h3 id="mcp-title" className="text-sm font-medium">
          {t("mcp.title")}
        </h3>
        <div className="grid max-w-prose gap-2 text-sm text-text-secondary">
          <p>{t("mcp.body")}</p>
          {signIn && <p>{t("mcp.signIn")}</p>}
          <p>{t("mcp.warning")}</p>
        </div>
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("mcp.address")}</p>
          <CopyField value={address} label={t("mcp.address")} />
        </div>
        {signIn && (
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">{t("mcp.command")}</p>
            <CopyField value={`claude mcp add --transport http hydrophone ${address}`} label={t("mcp.command")} />
          </div>
        )}
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("mcp.commandKey")}</p>
          <CopyField value={`claude mcp add --transport http hydrophone ${address} --header "Authorization: Bearer ${t("mcp.keyPlaceholder")}"`} label={t("mcp.commandKey")} />
        </div>
      </section>
      <section aria-labelledby="assistants-title" className="grid gap-4 border-t border-border pt-5">
        <h3 id="assistants-title" className="text-sm font-medium">
          {t("assistants.title")}
        </h3>
        {assistants.length === 0 ? (
          <p className="text-sm text-text-secondary">{t("assistants.empty")}</p>
        ) : (
          <ul aria-labelledby="assistants-title" className="grid divide-y divide-border">
            {assistants.map((a) => {
              const who = { client: a.name, name: a.member };
              return (
                <li key={a.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0">
                  <div className="grid min-w-0 gap-1 text-sm">
                    <span className="font-medium [overflow-wrap:anywhere]">{t("assistants.named", who)}</span>
                    <p className="text-text-secondary">{[t("scopes.read"), ...(a.write ? [t("scopes.propose")] : [])].join(" · ")}</p>
                    <p className="text-xs text-muted-foreground">
                      {t("assistants.since", { date: format.dateTime(a.createdAt, { dateStyle: "medium" }) })}
                      {" · "}
                      {a.lastUsedAt ? t("lastUsed", { date: format.dateTime(a.lastUsedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverUsed")}
                    </p>
                  </div>
                  <ConfirmEnd
                    label={t("assistants.disconnect")}
                    ariaLabel={t("assistants.disconnectNamed", who)}
                    title={t("assistants.disconnectTitle", who)}
                    body={t("assistants.disconnectBody")}
                    confirm={t("assistants.disconnect")}
                    onConfirm={async () => {
                      const result = await disconnectAssistantAction(a.id);
                      toast(result.ok ? { title: t("assistants.disconnected") } : { variant: "error", title: tErrors(result.error) });
                    }}
                  />
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <form
        method="post"
        aria-labelledby="decode-title"
        className="grid gap-4 border-t border-border pt-5"
        onSubmit={(event) => {
          event.preventDefault();
          startTransition(async () => {
            setError(undefined);
            setDecoded(null);
            const result = await decodeTokensAction(text);
            if (!result.ok) return setError(tErrors(result.error));
            setDecoded({ text: result.text, unknown: result.unknown, same: result.text === text });
          });
        }}
      >
        <h3 id="decode-title" className="text-sm font-medium">
          {t("decode.title")}
        </h3>
        <Textarea id="decode-text" label={t("decode.label")} help={t("decode.help")} rows={4} required maxLength={20_000} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <Button type="submit" variant="secondary" pending={pending} className="justify-self-start max-md:h-11">
          {t("decode.submit")}
        </Button>
        {error && <FormMessage error={error} />}
        <div role="status" className="grid gap-2 text-sm empty:hidden">
          {decoded && decoded.same && decoded.unknown === 0 && <p className="text-text-secondary">{t("decode.none")}</p>}
          {decoded && !decoded.same && (
            <>
              <p className="font-medium">{t("decode.result")}</p>
              <p className="surface-panel p-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{decoded.text}</p>
            </>
          )}
          {decoded && decoded.unknown > 0 && <p className="text-text-secondary">{t("decode.unknown", { count: decoded.unknown })}</p>}
        </div>
      </form>
    </>
  );
}
