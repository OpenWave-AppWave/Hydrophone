"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { Button } from "@/components/ui/button";
import { decodeTokensAction } from "./actions";

/** 017 (FR-036, FR-037): how to connect an AI assistant, what it sees of people, and what the tokens in its texts stand for. */
export function McpSection({ address }: { address: string }) {
  const t = useTranslations("integrations.api");
  const tErrors = useTranslations("errors");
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
          <p>{t("mcp.warning")}</p>
        </div>
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("mcp.address")}</p>
          <CopyField value={address} label={t("mcp.address")} />
        </div>
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("mcp.command")}</p>
          <CopyField value={`claude mcp add --transport http hydrophone ${address} --header "Authorization: Bearer ${t("mcp.keyPlaceholder")}"`} label={t("mcp.command")} />
        </div>
      </section>
      <form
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
