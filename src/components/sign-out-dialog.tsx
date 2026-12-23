"use client";

import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { removePushAction } from "@/app/(app)/account/actions";
import { current } from "@/components/push-device";
import { stopMicrophones } from "@/components/mic-lock";
import { clearQueue, listPending, uploadPending } from "@/components/recorder/queue";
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
import { Button } from "@/components/ui/button";
import { authClient } from "@/lib/auth-client";

const waiting = async () => ("indexedDB" in window ? (await listPending().catch(() => [])).length : 0);

/**
 * Sign-out that clears the recordings waiting on this device (SR-005); when some are not uploaded yet, a dialog says
 * how many and offers to upload them first. Returns the sign-out handler and the dialog to render.
 */
export function useSignOut(after: () => void): [() => Promise<void>, ReactNode] {
  const t = useTranslations();
  const toast = useToast();
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const finish = async () => {
    // One may have started behind the dialog.
    await stopMicrophones();
    if (!(await clearQueue().then(() => true, () => false))) toast({ variant: "error", title: t("voice.signOut.notCleared") });
    // This device stops getting the member's pushes before the session ends (FR-012).
    const subscription = await current().catch(() => null);
    if (subscription) {
      await removePushAction(subscription.endpoint).catch(() => {});
      await subscription.unsubscribe().catch(() => {});
    }
    // Reminders already shown would stay on the screen of a shared device.
    const registration = await navigator.serviceWorker?.getRegistration().catch(() => undefined);
    for (const shown of (await registration?.getNotifications().catch(() => [])) ?? []) shown.close();
    const ended = await authClient.signOut().then(({ error }) => !error, () => false);
    setCount(0);
    if (!ended) return toast({ variant: "error", title: t("voice.signOut.failed") });
    after();
  };
  const signOut = async () => {
    // A running recording joins the waiting ones, so the dialog counts it too.
    if (!(await stopMicrophones())) return toast({ variant: "error", title: t("voice.deviceFull") });
    const n = await waiting();
    if (n) setCount(n);
    else await finish();
  };
  const dialog = (
    <AlertDialog open={count > 0} onOpenChange={(open) => !open && setCount(0)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("voice.signOut.title")}</AlertDialogTitle>
          <AlertDialogDescription>{t("voice.signOut.body", { count })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
          <Button
            type="button"
            variant="secondary"
            pending={busy}
            onClick={async () => {
              setBusy(true);
              await uploadPending();
              const left = await waiting();
              setBusy(false);
              if (!left) return finish();
              setCount(left);
              toast({ variant: "error", title: t("voice.stillWaiting") });
            }}
          >
            {t("voice.signOut.upload")}
          </Button>
          <AlertDialogAction
            variant="destructive"
            disabled={busy}
            onClick={(event) => {
              event.preventDefault();
              void finish();
            }}
          >
            {t("voice.signOut.discard")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
  return [signOut, dialog];
}
