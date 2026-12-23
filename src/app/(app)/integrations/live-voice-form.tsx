"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { saveLiveVoiceAction } from "./actions";

/** 011: live minutes per member and day (0 turns live voice off) and, on the relay path, the opt-in without ZDR. */
export function LiveVoiceForm({ minutes, allowNonZdr, showOptIn }: { minutes: number; allowNonZdr: boolean; showOptIn: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const [value, setValue] = useState(String(minutes));
  const [optIn, setOptIn] = useState(allowNonZdr);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      method="post"
      noValidate
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = Number(value);
        if (!(value.trim() && Number.isInteger(parsed) && parsed >= 0 && parsed <= 600)) return setError(t("errors.live_minutes_invalid"));
        startTransition(async () => {
          const result = await saveLiveVoiceAction({ minutesPerDay: parsed, allowNonZdr: optIn });
          if (!result.ok) return setError(t(`errors.${result.error}`));
          setError(undefined);
          toast({ title: t("integrations.live.saved", { minutes: parsed }) });
        });
      }}
    >
      <div className="max-w-56">
        <Field
          id="live-minutes"
          type="number"
          inputMode="numeric"
          min={0}
          max={600}
          label={t("integrations.live.minutes")}
          help={t("integrations.live.minutesHelp")}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          error={error}
          className="max-md:h-11"
        />
      </div>
      {showOptIn && (
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5" />
          {t("integrations.live.allowNonZdr")}
        </label>
      )}
      <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
        {t("integrations.live.save")}
      </Button>
    </form>
  );
}
