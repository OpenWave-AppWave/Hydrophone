"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useId } from "react";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

/**
 * 012 (FR-009, SR-006): what the member must tell everyone before a conversation is recorded or uploaded, a script
 * with the current retention, and the tick that unlocks Start or Upload (`told`). The text is versioned with
 * RECORDING_NOTICE_VERSION; the confirmed version is stored on the recording. `actions`: Start; `children`: the upload form.
 */
export function NoticeDialog({
  open,
  onOpenChange,
  retentionDays,
  told,
  onTold,
  busy,
  actions,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  retentionDays: number | null;
  told: boolean;
  onTold: (told: boolean) => void;
  busy: boolean;
  actions: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations("recordings.notice");
  const tCommon = useTranslations("common");
  const tick = useId();
  const days = retentionDays === null ? "forever" : String(retentionDays);
  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("intro")}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="grid list-disc gap-1 pl-5 text-sm">
          <li>{t("recorded")}</li>
          <li>{t("purpose")}</li>
          <li>{t("keep", { days })}</li>
          <li>{t("object")}</li>
        </ul>
        <figure className="grid gap-1 rounded-md bg-muted/60 p-3 text-sm">
          <figcaption className="text-xs font-medium text-text-secondary">{t("script")}</figcaption>
          <blockquote className="italic">{t("scriptText", { days })}</blockquote>
        </figure>
        <label htmlFor={tick} className="flex cursor-pointer items-start gap-3 rounded-md p-1 text-sm font-medium max-md:min-h-11">
          <input id={tick} type="checkbox" checked={told} disabled={busy} onChange={(e) => onTold(e.target.checked)} className="mt-0.5 size-5 shrink-0 cursor-pointer accent-[var(--brand-ink)]" />
          {t("told")}
        </label>
        <p className="text-xs text-text-secondary">{t("online")}</p>
        {children}
        <AlertDialogFooter className="items-stretch sm:items-end">
          <AlertDialogCancel disabled={busy} className="max-md:h-11">
            {tCommon("cancel")}
          </AlertDialogCancel>
          {actions}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
