"use client";

import { cn } from "cn";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { Textarea } from "@/components/textarea";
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
} from "@/components/ui/alert-dialog";
import { DEAL_STAGES, type Stage } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { moveDealAction, undoMoveDealAction } from "./actions";

export type Movable = { id: string; title: string; stage: Stage };

/**
 * Moves deals: Lost first asks for an optional reason, every move ends in a toast with Undo (or an error toast), and
 * `optimistic` (the board) shows the move before the server answers; the refresh then brings the saved state.
 */
export function useDealMove(optimistic?: (id: string, stage: Stage) => void) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState<Movable | null>(null);
  const [reason, setReason] = useState("");

  function commit(deal: Movable, stage: Stage, lostReason?: string) {
    startTransition(async () => {
      optimistic?.(deal.id, stage);
      const result = await moveDealAction(deal.id, stage, lostReason);
      if (!result.ok) toast({ variant: "error", title: t(`errors.${result.error}`) });
      else if (result.moved && result.undo) {
        const token = result.undo;
        toast({ title: t("deals.moved", { name: deal.title, stage: t(`deals.stages.${stage}`) }), undo: () => undo(deal, token) });
      }
      router.refresh();
    });
  }

  // Back to the stage the deal came from, with its old closed date and lost reason.
  function undo(deal: Movable, token: string) {
    startTransition(async () => {
      optimistic?.(deal.id, deal.stage);
      const result = await undoMoveDealAction(token);
      toast(result.ok ? { title: t("deals.movedBack", { name: deal.title, stage: t(`deals.stages.${deal.stage}`) }) } : { variant: "error", title: t(`errors.${result.error}`) });
      router.refresh();
    });
  }

  const move = (deal: Movable, stage: Stage) => {
    if (stage === deal.stage) return;
    if (stage !== "lost") return commit(deal, stage);
    setReason("");
    setAsking(deal);
  };

  const dialog = (
    <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deals.lostTitle", { name: asking?.title ?? "" })}</AlertDialogTitle>
          <AlertDialogDescription>{t("deals.lostBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <Textarea
          id="lost-reason"
          rows={3}
          maxLength={MAX.lostReason}
          label={t("deals.fields.lostReason")}
          help={t("deals.fields.lostReasonHelp", { max: MAX.lostReason })}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <AlertDialogFooter>
          <AlertDialogCancel className="max-md:h-11">{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            className="max-md:h-11"
            onClick={() => {
              if (asking) commit(asking, "lost", reason.trim() || undefined);
              setAsking(null);
            }}
          >
            {t("deals.markLost")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { move, dialog, pending };
}

/** The keyboard and screen-reader path for a move: a native select of the stages. */
export function StageSelect({ deal, onMove, label, id, disabled, className }: { deal: Movable; onMove: (stage: Stage) => void; label: string; id?: string; disabled?: boolean; className?: string }) {
  const t = useTranslations("deals.stages");
  return (
    <NativeSelect id={id} aria-label={id ? undefined : label} value={deal.stage} disabled={disabled} onChange={(e) => onMove(e.target.value as Stage)} className={cn(className)}>
      {DEAL_STAGES.map((s) => (
        <option key={s} value={s}>
          {t(s)}
        </option>
      ))}
    </NativeSelect>
  );
}

/** The deal page's stage control. */
export function DealStage({ deal, label }: { deal: Movable; label: string }) {
  const [stage, setStage] = useOptimistic(deal.stage);
  const { move, dialog, pending } = useDealMove((_, to) => setStage(to));
  return (
    <>
      <StageSelect id="deal-stage" deal={{ ...deal, stage }} label={label} disabled={pending} onMove={(stage) => move(deal, stage)} className="w-full max-md:h-11" />
      {dialog}
    </>
  );
}
