"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { saveRetentionAction } from "./actions";

/** How long voice note recordings are kept: whole days (1–3650) or forever. Transcripts stay either way. */
export function RetentionForm({ days }: { days: number | null }) {
  const t = useTranslations();
  const toast = useToast();
  const [forever, setForever] = useState(days === null);
  const [value, setValue] = useState(String(days ?? 30));
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      method="post"
      noValidate
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = forever ? null : Number(value);
        if (parsed !== null && !(Number.isInteger(parsed) && parsed >= 1 && parsed <= 3650)) return setError(t("errors.retention_invalid"));
        startTransition(async () => {
          const result = await saveRetentionAction(parsed);
          if (!result.ok) return setError(t(`errors.${result.error}`));
          setError(undefined);
          toast({ title: parsed === null ? t("integrations.recordings.savedForever") : t("integrations.recordings.saved", { days: parsed }) });
        });
      }}
    >
      <div className="max-w-48">
        <Field
          id="retention-days"
          type="number"
          inputMode="numeric"
          min={1}
          max={3650}
          label={t("integrations.recordings.days")}
          value={value}
          disabled={forever}
          onChange={(event) => setValue(event.target.value)}
          error={error}
          className="max-md:h-11"
        />
      </div>
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" checked={forever} onChange={(e) => setForever(e.target.checked)} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5" />
        {t("integrations.recordings.forever")}
      </label>
      <Button type="submit" pending={pending} className="justify-self-start max-md:h-11">
        {t("integrations.recordings.save")}
      </Button>
    </form>
  );
}
