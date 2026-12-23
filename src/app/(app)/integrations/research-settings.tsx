"use client";

import { Globe } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { FormMessage } from "@/components/form-message";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { saveResearchSettingsAction } from "./actions";

/** The web research switch with what it sends where (013, FR-012, SR-008): off by default. */
export function WebResearchForm({ webSearch }: { webSearch: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [on, setOn] = useState(webSearch);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      method="post"
      noValidate
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          const result = await saveResearchSettingsAction(on);
          if (!result.ok) return setError(t(`errors.${result.error}`));
          setError(undefined);
          toast({ title: t(on ? "integrations.research.web.on" : "integrations.research.web.off") });
          router.refresh();
        });
      }}
    >
      <label className="flex items-start gap-3 text-sm font-medium max-md:min-h-11">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} aria-describedby="web-research-notice" className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5" />
        {t("integrations.research.web.label")}
      </label>
      <p id="web-research-notice" className="flex items-start gap-1.5 pl-7 text-xs text-text-secondary">
        <Globe aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        {t("integrations.research.web.notice")}
      </p>
      {error && <FormMessage error={error} />}
      <Button type="submit" variant="secondary" pending={pending} className="justify-self-start max-md:h-11">
        {t("integrations.research.web.save")}
      </Button>
    </form>
  );
}
