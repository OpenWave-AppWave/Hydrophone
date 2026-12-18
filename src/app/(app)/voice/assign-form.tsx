"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { assignVoiceNoteAction } from "./actions";

type Option = { id: string; label: string };
export type AssignOptions = { person: Option[]; company: Option[]; deal: Option[] };
const KEYS = { person: "personId", company: "companyId", deal: "dealId" } as const;

/** Puts an unassigned voice note on a person's, company's or deal's timeline. */
export function AssignForm({ noteId, options }: { noteId: string; options: AssignOptions }) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
  const [type, setType] = useState<keyof AssignOptions>("person");
  const [record, setRecord] = useState("");
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  // The selects (every person, company or deal) render only on demand: an inbox of many notes stays light.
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
        if (!record) return;
        startTransition(async () => {
          const result = await assignVoiceNoteAction(noteId, { [KEYS[type]]: record });
          const name = options[type].find((o) => o.id === record)?.label ?? "";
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
            setType(event.target.value as keyof AssignOptions);
            setRecord("");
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
        <NativeSelect id={`${id}-record`} value={record} onChange={(event) => setRecord(event.target.value)} required className="w-full max-md:h-11">
          <option value="">{t("voice.assignPick")}</option>
          {options[type].map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <Button type="submit" variant="secondary" pending={pending} disabled={!record} className="max-md:h-11">
        {t("voice.assign")}
      </Button>
    </form>
  );
}
