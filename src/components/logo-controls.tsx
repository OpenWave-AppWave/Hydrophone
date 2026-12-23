"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import { refetchLogoAction, removeLogoAction, uploadLogoAction } from "@/app/(app)/companies/actions";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { LOGO_TYPES, MAX_LOGO_BYTES } from "@/lib/logo/image";

// Two minutes: the worker looks for what is due every minute.
const LOOK_MS = 5_000;
const LOOKS = 24;

/** 018: another logo, none, or the website's again. `due`: the worker is about to read the website, so the page looks for the result a few times. */
export function LogoControls({ companyId, shown, website, due }: { companyId: string; shown: boolean; website: boolean; due: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const file = useRef<HTMLInputElement>(null);
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (!due) return;
    let looks = 0;
    const timer = setInterval(() => {
      if (++looks >= LOOKS) clearInterval(timer);
      router.refresh();
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [due, router]);
  const run = (work: () => Promise<{ ok: true } | { ok: false; error: "not_found" | "rate_limited" | "logo_unsupported" | "logo_svg" | "logo_too_large" }>, done?: "saved" | "removed") =>
    startTransition(async () => {
      const result = await work();
      if (!result.ok) toast({ variant: "error", title: t(`errors.${result.error}`) });
      else if (done) toast({ title: t(`companies.logo.${done}`) });
    });
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={file}
          type="file"
          hidden
          accept={LOGO_TYPES.join()}
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = "";
            if (!picked) return;
            // Not sent at all: the server would only refuse it.
            if (picked.size > MAX_LOGO_BYTES) return toast({ variant: "error", title: t("errors.logo_too_large") });
            const form = new FormData();
            form.set("logo", picked);
            run(() => uploadLogoAction(companyId, form), "saved");
          }}
        />
        <Button type="button" variant="secondary" size="sm" disabled={pending} aria-label={t("companies.logo.uploadNamed")} aria-describedby="logo-help" onClick={() => file.current?.click()} className="max-md:h-11">
          {t("companies.logo.upload")}
        </Button>
        {website && !due && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => run(() => refetchLogoAction(companyId))} className="max-md:h-11">
            {t("companies.logo.refetch")}
          </Button>
        )}
        {shown && (
          <Button type="button" variant="destructive-ghost" size="sm" aria-label={t("companies.logo.removeNamed")} disabled={pending} onClick={() => run(() => removeLogoAction(companyId), "removed")} className="max-md:h-11">
            {t("companies.logo.remove")}
          </Button>
        )}
      </div>
      <p id="logo-help" role="status" className="text-xs text-muted-foreground">
        {t(due ? "companies.logo.reading" : "companies.logo.help")}
      </p>
    </div>
  );
}
