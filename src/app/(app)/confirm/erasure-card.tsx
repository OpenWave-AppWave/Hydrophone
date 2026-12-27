"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { WhatStays } from "@/components/delete-record";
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
import type { Erasure } from "@/lib/connect/proposals";
import { dismissProposalAction, eraseHereAction } from "./actions";
import { Decided, type Decision } from "./confirm-list";

/** 017 (FR-025): what another app sent was deleted there: here too, or does it stay? */
export function ErasureCard({ item: { id, app, what, name, sentAs, stays } }: { item: Erasure }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  const [decision, setDecision] = useState<Decision>();
  const decide = (action: typeof eraseHereAction | typeof dismissProposalAction, to: Decision, done: string) =>
    startTransition(async () => {
      const result = await action(id);
      setDecision(result.ok ? to : "gone");
      toast(result.ok ? { title: done } : { variant: "error", title: t(`errors.${result.error}`) });
    });
  return (
    <>
      <p className="text-sm [overflow-wrap:anywhere]">{t(`confirm.erasure.${what}`, { app, name })}</p>
      {sentAs.length > 0 && <p className="text-sm [overflow-wrap:anywhere]">{t("confirm.erasure.sentAs", { names: sentAs.join(", ") })}</p>}
      {decision ? (
        <Decided decision={decision} />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="destructive" pending={pending} className="max-md:h-11">
                {t("confirm.erasure.delete")}
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t(what === "person" ? "people.deleteTitle" : "received.deleteTitle", { name })}</AlertDialogTitle>
                <AlertDialogDescription>{t(what === "person" ? "people.deleteBody" : "received.deleteBody")}</AlertDialogDescription>
              </AlertDialogHeader>
              <WhatStays {...stays} />
              <AlertDialogFooter>
                <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
                <AlertDialogAction variant="destructive" onClick={() => decide(eraseHereAction, "deleted", t(what === "person" ? "people.deleted" : "received.deleted", { name }))}>
                  {t(what === "person" ? "people.delete" : "received.delete")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => decide(dismissProposalAction, "kept", t("confirm.erasure.kept"))} className="max-md:h-11">
            {t("confirm.erasure.keep")}
          </Button>
        </div>
      )}
    </>
  );
}
