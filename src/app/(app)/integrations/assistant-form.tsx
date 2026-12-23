"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { Engine } from "@/lib/assistant/realtime";
import type { GateReason } from "@/lib/assistant/realtime-gate";
import { saveAssistantAction } from "./actions";

// Where each unavailable reason is fixed on this page.
const FIX: Record<GateReason, string> = { no_key: "#ai-title", not_listed: "#ai-title", not_zdr: "#ai-title", relay_gate: "#live-title", live_off: "#live-title" };

/**
 * 014 (FR-030): the assistant's turns per member and day; 0 turns it off. 015 (FR-001, FR-026): the engine as a native
 * radio group; Fast is disabled with its reason (associated text) while the gate fails.
 */
export function AssistantForm({ turns, engine: saved, unavailable }: { turns: number; engine: Engine; unavailable: GateReason | null }) {
  const t = useTranslations();
  const toast = useToast();
  const [value, setValue] = useState(String(turns));
  const [engine, setEngine] = useState<Engine>(saved);
  const [error, setError] = useState<string>();
  const [engineError, setEngineError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      method="post"
      noValidate
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = Number(value);
        if (!(value.trim() && Number.isInteger(parsed) && parsed >= 0 && parsed <= 1_000)) return setError(t("errors.assistant_turns_invalid"));
        startTransition(async () => {
          const result = await saveAssistantAction({ turnsPerDay: parsed, engine });
          if (!result.ok) {
            if (result.error === "assistant_engine_unavailable") return setEngineError(t(`errors.${result.error}`));
            return setError(t(`errors.${result.error}`));
          }
          setError(undefined);
          setEngineError(undefined);
          toast({ title: t("integrations.assistant.saved", { turns: parsed }) });
        });
      }}
    >
      <div className="max-w-64">
        <Field
          id="assistant-turns"
          type="number"
          inputMode="numeric"
          min={0}
          max={1_000}
          label={t("integrations.assistant.turns")}
          help={t("integrations.assistant.turnsHelp")}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          error={error}
          className="max-md:h-11"
        />
      </div>
      <fieldset className="grid min-w-0 gap-2" aria-describedby={engineError ? "assistant-engine-error" : undefined}>
        <legend className="mb-2 text-sm font-medium">{t("integrations.assistant.engine.legend")}</legend>
        <div className="grid gap-2 @xl/main:grid-cols-2">
          {(["cascaded", "realtime"] as const).map((option) => {
            const disabled = option === "realtime" && unavailable !== null;
            const described = [`assistant-engine-${option}-help`, disabled && "assistant-engine-reason"].filter(Boolean).join(" ");
            return (
              <label key={option} className="flex min-w-0 cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm has-[:disabled]:cursor-not-allowed has-[:checked]:border-brand-ink max-md:min-h-11">
                <input
                  type="radio"
                  name="assistant-engine"
                  value={option}
                  checked={engine === option}
                  disabled={disabled}
                  aria-describedby={described}
                  onChange={() => setEngine(option)}
                  className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] disabled:cursor-not-allowed max-md:size-5"
                />
                <span className="grid min-w-0 gap-0.5">
                  <span className="font-medium">{t(`integrations.assistant.engine.${option}`)}</span>
                  <span id={`assistant-engine-${option}-help`} className="text-xs text-text-secondary">
                    {t(`integrations.assistant.engine.${option}Help`)}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {unavailable && (
          <p id="assistant-engine-reason" className="text-xs text-warning">
            {t("integrations.assistant.engine.unavailable", { reason: t(`integrations.assistant.engine.reasons.${unavailable}`) })}{" "}
            <a href={FIX[unavailable]} className="font-medium text-brand-ink underline-offset-4 hover:underline">
              {t("integrations.assistant.engine.fix")}
            </a>
          </p>
        )}
        {engineError && (
          <p id="assistant-engine-error" role="alert" className="text-xs text-destructive">
            {engineError}
          </p>
        )}
      </fieldset>
      <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
        {t("integrations.assistant.save")}
      </Button>
    </form>
  );
}
