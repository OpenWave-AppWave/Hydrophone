"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition } from "react";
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
import { Select } from "@/components/ui/select";
import type { StageOption } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { moveDealAction, undoMoveDealAction } from "./actions";

export type Movable = { id: string; title: string; stageId: string };

/**
 * Moves deals among `stages` (the shown pipeline's): a lost stage first asks for an optional reason, every move ends
 * in a toast with Undo (or an error toast), and `optimistic` (the board) shows the move before the server answers; the
 * refresh then brings the saved state.
 */
export function useDealMove(stages: StageOption[], optimistic?: (id: string, stageId: string) => void) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [asking, setAsking] = useState<{ deal: Movable; stageId: string } | null>(null);
  const [reason, setReason] = useState("");
  const name = (id: string) => stages.find((s) => s.id === id)?.name ?? "";

  function commit(deal: Movable, stageId: string, lostReason?: string) {
    startTransition(async () => {
      optimistic?.(deal.id, stageId);
      const result = await moveDealAction(deal.id, stageId, lostReason);
      if (!result.ok) toast({ variant: "error", title: t(`errors.${result.error}`) });
      else if (result.moved && result.undo) {
        const token = result.undo;
        toast({ title: t("deals.moved", { name: deal.title, stage: name(stageId) }), undo: () => undo(deal, token) });
      }
      router.refresh();
    });
  }

  // Back to the stage the deal came from, with its old closed date and lost reason.
  function undo(deal: Movable, token: string) {
    startTransition(async () => {
      optimistic?.(deal.id, deal.stageId);
      const result = await undoMoveDealAction(token);
      toast(result.ok ? { title: t("deals.movedBack", { name: deal.title, stage: name(deal.stageId) }) } : { variant: "error", title: t(`errors.${result.error}`) });
      router.refresh();
    });
  }

  const move = (deal: Movable, stageId: string) => {
    if (stageId === deal.stageId) return;
    if (stages.find((s) => s.id === stageId)?.kind !== "lost") return commit(deal, stageId);
    setReason("");
    setAsking({ deal, stageId });
  };

  const dialog = (
    <AlertDialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("deals.lostTitle", { name: asking?.deal.title ?? "" })}</AlertDialogTitle>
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
              if (asking) commit(asking.deal, asking.stageId, reason.trim() || undefined);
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

/** The deal page's (and the Deals list's, 016 FR-024) stage control, among the stages of the deal's pipeline. */
export function DealStage({ deal, stages, label, id = "deal-stage", className = "w-full max-md:h-11" }: { deal: Movable; stages: StageOption[]; label: string; id?: string; className?: string }) {
  const [stageId, setStageId] = useOptimistic(deal.stageId);
  const { move, dialog, pending } = useDealMove(stages, (_, to) => setStageId(to));
  return (
    <>
      <Select
        id={id || undefined}
        aria-label={id ? undefined : label}
        value={stageId}
        disabled={pending}
        onValueChange={(to) => move(deal, to)}
        options={stages.map((s) => ({ value: s.id, label: s.name }))}
        className={className}
      />
      {dialog}
    </>
  );
}
