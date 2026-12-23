"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Textarea } from "@/components/textarea";
import { TimelineEntry, type TimelineEntryProps } from "@/components/timeline-list";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { addNoteAction, deleteNoteAction, restoreNoteAction } from "@/app/(app)/notes/actions";
import { MAX } from "@/lib/crm-input";
import type { NoteParent } from "@/lib/notes";

export function NoteForm({ parent }: { parent: NoteParent }) {
  const t = useTranslations();
  const toast = useToast();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  return (
    <form
      method="post"
      noValidate
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        startTransition(async () => {
          const result = await addNoteAction(parent, data);
          if (!result.ok) {
            setError(t(`errors.${result.error}`, { max: MAX.note }));
            form.querySelector("textarea")?.focus();
            return;
          }
          setError(undefined);
          form.reset();
          toast({ title: t("notes.added") });
        });
      }}
    >
      <Textarea id="note-body" name="body" rows={3} maxLength={MAX.note} label={t("notes.label")} error={error} className="resize-y" />
      <Button type="submit" pending={pending} className="justify-self-end max-md:h-11">
        {pending ? t("notes.adding") : t("notes.add")}
      </Button>
    </form>
  );
}

/** One note on the timeline; deleting hides it at once and offers Undo for 8 seconds. */
/** A note on a record's TimelineList: deleted with Undo, hidden at once. */
export function NoteEntry({ id, label, ...entry }: { id: string; label: string } & Omit<TimelineEntryProps, "id" | "action" | "className">) {
  const t = useTranslations();
  const toast = useToast();
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const remove = async () => {
    setHidden(true);
    const result = await deleteNoteAction(id);
    if (!result.ok) {
      setHidden(false);
      return toast({ variant: "error", title: t(`errors.${result.error}`) });
    }
    toast({
      title: t("notes.deleted"),
      undo: async () => {
        const restored = await restoreNoteAction(result.undo);
        // Undo before the delete's refresh arrived keeps this entry mounted: show it again.
        if (restored.ok) setHidden(false);
        toast(restored.ok ? { title: t("notes.restored") } : { variant: "error", title: t(`errors.${restored.error}`) });
      },
    });
  };
  return (
    <TimelineEntry
      {...entry}
      id={`note-${id}`}
      className="scroll-mt-20 target:outline-2 target:outline-offset-4 target:outline-brand-ink"
      action={
        <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={t("notes.delete")} onClick={remove} className="shrink-0 text-text-secondary max-md:size-11">
          <Trash2 aria-hidden="true" />
        </Button>
      }
    />
  );
}
