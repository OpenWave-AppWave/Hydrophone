"use client";

import type { ComponentProps } from "react";
import { searchDealPeopleAction } from "@/app/(app)/deals/actions";
import { saveFieldAction, undoFieldAction } from "@/app/(app)/inline/actions";
import { InlineField, type InlinePickerProps } from "@/components/inline-field";
import { RecordCombobox } from "@/components/record-combobox";
import type { InlineType } from "@/lib/inline-edit";

const TASK_LINKS = ["personId", "companyId", "dealId"] as const;

/** The record units' picker: companies, a deal's contacts (of its company), or a task's person, company or deal. */
function RecordPicker({ id, label, values, onChange, invalid, describedBy, data = {} }: InlinePickerProps) {
  const { type, field, currentLabel, scope = "", emptyChoice, variant } = data;
  const link = type === "task";
  const key = Object.keys(values)[0];
  const value = link ? (TASK_LINKS.map((k) => values[k] && `${k.slice(0, -2)}:${values[k]}`).find(Boolean) ?? "") : values[key];
  const contacts = type === "deal" && field === "personId";
  return (
    <>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <RecordCombobox
      id={id}
      name={label}
      autoFocus
      types={link ? ["person", "company", "deal"] : field === "personId" ? ["person"] : ["company"]}
      value={value}
      valueLabel={currentLabel}
      empty={emptyChoice}
      invalid={invalid}
      describedBy={describedBy}
      className={variant === "cell" ? "min-w-48" : undefined}
      scope={contacts ? scope : undefined}
      searcher={contacts ? async (q) => (await searchDealPeopleAction(scope || null, q)).map((p) => ({ value: p.id, label: p.label })) : undefined}
      onChange={(picked, pickedLabel) => {
        if (!link) return onChange({ [key]: picked }, pickedLabel);
        const [kind, pickedId] = picked.split(":");
        onChange(Object.fromEntries(TASK_LINKS.map((k) => [k, k === `${kind}Id` ? pickedId : ""])), pickedLabel);
      }}
      />
    </>
  );
}

type Props = Omit<ComponentProps<typeof InlineField>, "save" | "undo" | "picker" | "pickerData" | "existingHref"> & {
  type: InlineType;
  id: string;
  field: string;
  /** record: the current record's name; `scope`: the deal's company for its contact picker. */
  currentLabel?: string;
  scope?: string;
};

/** Hydrophone's binding of `InlineField` (016): its save and Undo actions and the record pickers. */
export function CrmField({ type, id, field, currentLabel, scope, ...props }: Props) {
  return (
    <InlineField
      {...props}
      save={(loaded, value) => saveFieldAction({ type, id, field, loaded, value })}
      undo={undoFieldAction}
      picker={props.kind === "record" ? RecordPicker : undefined}
      pickerData={{ type, field, currentLabel, scope, emptyChoice: props.emptyChoice, variant: props.variant }}
      existingHref={type === "person" ? (other) => `/people/${other}` : undefined}
    />
  );
}
