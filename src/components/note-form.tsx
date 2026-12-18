"use client";

import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState, useTransition } from "react";
import { Textarea } from "@/components/textarea";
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
export function NoteEntry({ id, label, children }: { id: string; label: string; children: ReactNode }) {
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
    <li id={`note-${id}`} className="group/note flex animate-enter scroll-mt-20 items-start gap-3 rounded-md bg-muted/50 p-3 target:ring-2 target:ring-brand-ink">
      {children}
      <Button type="button" variant="ghost" size="icon-sm" aria-label={label} title={t("notes.delete")} onClick={remove} className="shrink-0 text-text-secondary max-md:size-11">
        <Trash2 aria-hidden="true" />
      </Button>
    </li>
  );
}
