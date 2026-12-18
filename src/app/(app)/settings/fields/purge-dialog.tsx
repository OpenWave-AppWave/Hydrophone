"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";

/**
 * Delete permanently of an archived field or option (FR-010, SR-006): names how many records lose the value and
 * enables the destructive button only once the label is typed.
 */
export function PurgeDialog({
  kind,
  label,
  records,
  action,
  onDone,
}: {
  kind: "field" | "option";
  label: string;
  records: number;
  action: (typed: string) => Promise<{ ok: boolean; error?: string }>;
  onDone?: () => void;
}) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setTyped("");
      }}
    >
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="text-destructive max-md:h-11" aria-label={t("fields.purgeNamed", { label })}>
          {t("fields.purge")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`fields.purgeTitle.${kind}`, { label })}</AlertDialogTitle>
          <AlertDialogDescription>{t(`fields.purgeBody.${kind}`, { count: records })}</AlertDialogDescription>
        </AlertDialogHeader>
        <Field id={`${id}-confirm`} label={t("fields.purgeType", { label })} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="max-md:h-11" />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || typed.trim() !== label}
            onClick={(event) => {
              event.preventDefault();
              // Its trigger has the same name: a closing dialog must not take a second click.
              if (!open) return;
              startTransition(async () => {
                const result = await action(typed);
                if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error ?? "generic"}`) });
                setOpen(false);
                toast({ title: t(`fields.purged.${kind}`, { label }) });
                onDone?.();
              });
            }}
          >
            {t("fields.purge")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
