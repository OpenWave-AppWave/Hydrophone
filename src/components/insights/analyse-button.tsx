"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { analyseAction } from "@/app/(app)/insights/actions";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { Subject } from "@/lib/queue";

/** Analyse, Update or Retry (FR-001): queues the record's analysis; the section then shows "Analysing…". */
export function AnalyseButton({ subject, label, disabled = false, secondary = false }: { subject: Subject; label: string; disabled?: boolean; secondary?: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant={secondary ? "secondary" : "default"}
      size={secondary ? "sm" : "default"}
      pending={pending}
      disabled={disabled}
      className="max-md:h-11"
      onClick={() =>
        startTransition(async () => {
          const result = await analyseAction(subject);
          toast(result.ok ? { title: t("insights.started") } : { variant: "error", title: t(`errors.${result.error}`) });
        })
      }
    >
      {!pending && !secondary && <Sparkles aria-hidden="true" />}
      {label}
    </Button>
  );
}
