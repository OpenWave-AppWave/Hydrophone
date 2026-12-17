"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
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

/** Delete button with a confirm dialog naming the record; back to the list with a toast. Labels from `<ns>.delete*`. */
export function DeleteRecord({ ns, name, action, listHref }: { ns: "people" | "companies" | "deals" | "tasks"; name: string; action: () => Promise<{ ok: boolean; error?: string }>; listHref: string }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" className="text-destructive max-md:h-11">
          {t(`${ns}.delete`)}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`${ns}.deleteTitle`, { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t(`${ns}.deleteBody`)}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const result = await action();
                if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error ?? "generic"}`) });
                toast({ title: t(`${ns}.deleted`, { name }) });
                router.push(listHref);
              });
            }}
          >
            {t(`${ns}.delete`)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
