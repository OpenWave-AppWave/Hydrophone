"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { saveAssistantAction } from "./actions";

/** 014 (FR-030): the assistant's turns per member and day; 0 turns it off. */
export function AssistantForm({ turns }: { turns: number }) {
  const t = useTranslations();
  const toast = useToast();
  const [value, setValue] = useState(String(turns));
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      noValidate
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = Number(value);
        if (!(value.trim() && Number.isInteger(parsed) && parsed >= 0 && parsed <= 1_000)) return setError(t("errors.assistant_turns_invalid"));
        startTransition(async () => {
          const result = await saveAssistantAction({ turnsPerDay: parsed });
          if (!result.ok) return setError(t(`errors.${result.error}`));
          setError(undefined);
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
      <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
        {t("integrations.assistant.save")}
      </Button>
    </form>
  );
}
