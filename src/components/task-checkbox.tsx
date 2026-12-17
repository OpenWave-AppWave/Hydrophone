"use client";

import { useTranslations } from "next-intl";
import { useOptimistic, useTransition } from "react";
import { setTaskDoneAction } from "@/app/(app)/tasks/actions";
import { useToast } from "@/components/toast";

/** Ticks a task off at once (or opens it again); done offers Undo for 8 seconds. Lists refresh once the server agrees. */
export function TaskCheckbox({ id, title, done }: { id: string; title: string; done: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const [checked, setChecked] = useOptimistic(done);
  const [, startTransition] = useTransition();

  const change = (next: boolean, undo = false) =>
    startTransition(async () => {
      setChecked(next);
      const result = await setTaskDoneAction(id, next);
      if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error}`) });
      if (next) toast({ title: t("tasks.completed", { title }), undo: () => change(false, true) });
      else if (undo) toast({ title: t("tasks.reopened", { title }) });
    });

  return (
    // The label is the 44 px touch target below md around the 16 px box.
    <label className="-m-1.5 grid size-8 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent max-md:-m-3.5 max-md:size-11">
      <input
        type="checkbox"
        aria-label={t(checked ? "tasks.reopen" : "tasks.complete", { title })}
        checked={checked}
        onChange={(e) => change(e.target.checked)}
        className="size-4 cursor-pointer accent-[var(--brand-ink)]"
      />
    </label>
  );
}
