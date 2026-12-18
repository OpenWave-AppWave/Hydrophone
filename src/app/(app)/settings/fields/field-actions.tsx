"use client";

import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { archiveFieldAction, moveFieldAction, purgeFieldAction, restoreFieldAction } from "./actions";
import { PurgeDialog } from "./purge-dialog";

/** Move up / Move down (buttons, no drag: US1-3) and Archive with Undo in the toast (reversible, so no confirm). */
export function FieldRowActions({ id, label, first, last, children }: { id: string; label: string; first: boolean; last: boolean; children: React.ReactNode }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const fail = (error: string) => toast({ variant: "error", title: t(`errors.${error}`) });
  const move = (direction: "up" | "down") =>
    startTransition(async () => {
      const result = await moveFieldAction(id, direction);
      if (!result.ok) fail(result.error);
    });
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={first || pending} onClick={() => move("up")} aria-label={t("fields.moveUp", { label })}>
        <ArrowUp aria-hidden="true" />
      </Button>
      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={last || pending} onClick={() => move("down")} aria-label={t("fields.moveDown", { label })}>
        <ArrowDown aria-hidden="true" />
      </Button>
      {children}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="max-md:h-11"
        disabled={pending}
        aria-label={t("fields.archiveNamed", { label })}
        onClick={() =>
          startTransition(async () => {
            const result = await archiveFieldAction(id);
            if (!result.ok) return fail(result.error);
            toast({
              title: t("fields.archived", { label }),
              undo: async () => {
                const back = await restoreFieldAction(id);
                if (!back.ok) fail(back.error);
              },
            });
          })
        }
      >
        {t("fields.archive")}
      </Button>
    </div>
  );
}

/** Restore (back at the end of the list) and Delete permanently of an archived field. */
export function ArchivedActions({ id, label, records }: { id: string; label: string; records: number }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="max-md:h-11"
        disabled={pending}
        aria-label={t("fields.restoreNamed", { label })}
        onClick={() =>
          startTransition(async () => {
            const result = await restoreFieldAction(id);
            if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error}`) });
            toast({ title: t(result.aiOff ? "fields.restoredAiOff" : "fields.restored", { label }) });
          })
        }
      >
        <RotateCcw aria-hidden="true" />
        {t("fields.restore")}
      </Button>
      <PurgeDialog kind="field" label={label} records={records} action={(typed) => purgeFieldAction(id, typed)} />
    </div>
  );
}
