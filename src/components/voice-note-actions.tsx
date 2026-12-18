"use client";

import { RotateCw, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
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
import { deleteVoiceNoteAction, retryTranscriptionAction } from "@/app/(app)/voice/actions";
import { rerunExtractionAction } from "@/app/(app)/voice/proposals-actions";

export function RetryTranscription({ id }: { id: string }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      pending={pending}
      className="justify-self-start max-md:h-11"
      onClick={() =>
        startTransition(async () => {
          const result = await retryTranscriptionAction(id);
          toast(result.ok ? { title: t("voice.retrying") } : { variant: "error", title: t(`errors.${result.error}`) });
        })
      }
    >
      {!pending && <RotateCw aria-hidden="true" />}
      {t("voice.retry")}
    </Button>
  );
}

/** Asks the LLM again for proposed changes from the same transcript (after a failure, Dismiss or without proposals). */
export function RerunExtraction({ id, first = false }: { id: string; first?: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      pending={pending}
      className="justify-self-start max-md:h-11"
      onClick={() =>
        startTransition(async () => {
          const result = await rerunExtractionAction(id);
          toast(result.ok ? { title: t("voice.proposals.rerunning") } : { variant: "error", title: t(`errors.${result.error}`) });
        })
      }
    >
      {!pending && <RotateCw aria-hidden="true" />}
      {t(first ? "voice.proposals.suggest" : "voice.proposals.rerun")}
    </Button>
  );
}

/** Deleting a voice note deletes its recording at once, so it is confirmed instead of offering Undo. */
export function DeleteVoiceNote({ id, label }: { id: string; label: string }) {
  const t = useTranslations();
  const toast = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={t("voice.delete")} className="shrink-0 text-text-secondary max-md:size-11">
          <Trash2 aria-hidden="true" />
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("voice.deleteTitle")}</AlertDialogTitle>
          <AlertDialogDescription>{t("voice.deleteBody")}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const result = await deleteVoiceNoteAction(id);
                toast(result.ok ? { title: t("voice.deleted") } : { variant: "error", title: t(`errors.${result.error}`) });
              });
            }}
          >
            {t("voice.delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Reloads the server data every 4 s for up to 3 minutes while a transcription is under way. */
export function RefreshWhileTranscribing() {
  const router = useRouter();
  const [rounds, setRounds] = useState(0);
  useEffect(() => {
    if (rounds >= 45) return;
    const timer = setTimeout(() => {
      router.refresh();
      setRounds((n) => n + 1);
    }, 4_000);
    return () => clearTimeout(timer);
  }, [rounds, router]);
  return null;
}
