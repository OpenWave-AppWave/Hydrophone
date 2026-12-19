"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { RecordCombobox } from "@/components/record-combobox";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import type { RecordType } from "@/lib/extraction/schema";
import { assignVoiceNoteAction } from "./actions";

const KEYS = { person: "personId", company: "companyId", deal: "dealId" } as const;

/** Puts an unassigned voice note on a person's, company's or deal's timeline. */
export function AssignForm({ noteId }: { noteId: string }) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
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
        <NativeSelect
          id={`${id}-type`}
          autoFocus
          value={type}
          onChange={(event) => {
            setType(event.target.value as RecordType);
            setRecord({ id: "", label: "" });
          }}
          className="max-md:h-11"
        >
          {(["person", "company", "deal"] as const).map((key) => (
            <option key={key} value={key}>
              {t(`voice.parent.${key}`)}
            </option>
          ))}
        </NativeSelect>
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
