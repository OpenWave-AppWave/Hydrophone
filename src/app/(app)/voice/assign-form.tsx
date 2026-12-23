"use client";

import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { RecordCombobox } from "@/components/record-combobox";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { RecordType } from "@/lib/extraction/schema";
import { assignVoiceNoteAction } from "./actions";
import { Select } from "@/components/ui/select";

const KEYS = { person: "personId", company: "companyId", deal: "dealId" } as const;

/** Puts an unassigned voice note on a person's, company's or deal's timeline. */
export function AssignForm({ noteId }: { noteId: string }) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
  // The form opens on demand, so its first field takes the focus (the DS Select has no autoFocus).
  useEffect(() => document.getElementById(`${id}-type`)?.focus(), [id]);
  const [type, setType] = useState<RecordType>("person");
  const [record, setRecord] = useState({ id: "", label: "" });
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  // The form renders on demand; its record picker searches by name, so no records are sent with the page.
  if (!open) {
    return (
      <Button type="button" variant="secondary" size="sm" onClick={() => setOpen(true)} className="h-auto min-h-8 justify-self-start py-1.5 text-left whitespace-normal max-md:min-h-11">
        {t("voice.assignOpen")}
      </Button>
    );
  }
  return (
    <form
      method="post"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!record.id) return;
        startTransition(async () => {
          const result = await assignVoiceNoteAction(noteId, { [KEYS[type]]: record.id });
          const name = record.label;
          toast(result.ok ? { title: t("voice.assigned", { name }) } : { variant: "error", title: t(`errors.${result.error}`) });
        });
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-type`}>{t("voice.assignType")}</Label>
        <Select
          id={`${id}-type`}
          value={type}
          onValueChange={(next) => {
            setType(next as RecordType);
            setRecord({ id: "", label: "" });
          }}
          options={(["person", "company", "deal"] as const).map((key) => ({ value: key, label: t(`voice.parent.${key}`) }))}
          className="max-md:h-11"
        />
      </div>
      <div className="grid min-w-0 flex-1 basis-48 gap-1.5">
        <Label htmlFor={`${id}-record`}>{t("voice.assignRecord")}</Label>
        <RecordCombobox
          key={type}
          id={`${id}-record`}
          name={t("voice.assignRecord")}
          value={record.id}
          valueLabel={record.label}
          onChange={(value, label) => setRecord({ id: value, label })}
          types={[type]}
          required
        />
      </div>
      <Button type="submit" variant="secondary" pending={pending} disabled={!record.id} className="max-md:h-11">
        {t("voice.assign")}
      </Button>
    </form>
  );
}
