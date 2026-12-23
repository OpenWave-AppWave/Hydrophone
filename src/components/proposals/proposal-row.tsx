"use client";

import { useTranslations } from "next-intl";
import { useId } from "react";
import { CustomFields } from "@/components/custom-fields";
import { CitationChips } from "@/components/insights/citation-chip";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { type ComboChoice, RecordCombobox } from "@/components/record-combobox";
import { Textarea } from "@/components/textarea";
import { Label } from "@/components/ui/label";
import { CURRENCIES, type CustomEntity, type CustomFieldDef, type StageOption } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { type Candidates, ENTITY_OF, fieldsOf, type Option, type Payload, type ProposalKind } from "@/lib/extraction/schema";
import type { Passage } from "@/lib/insights/read";
import { Select } from "@/components/ui/select";

export type ProposalView = {
  id: string;
  position: number;
  kind: ProposalKind;
  targetId: string | null;
  payload: Payload;
  candidates: Candidates | null;
  status: "proposed" | "applied" | "skipped" | "failed";
  error: string | null;
};
export type RecordOptions = { person: Option[]; company: Option[]; deal: Option[] };
/** 008: every stage, archived ones too (a value before may name one); only active ones are offered. */
export type ProposalStage = StageOption & { pipelineName: string; archived: boolean };
export type RowState = { include: boolean; values: Record<string, string>; target: string };

const AREA: Record<ProposalKind, string> = {
  create_person: "people",
  update_person: "people",
  create_company: "companies",
  update_company: "companies",
  create_deal: "deals",
  update_deal: "deals",
  create_task: "tasks",
  add_note: "notes",
};
const labelKey = (kind: ProposalKind, field: string) =>
  field === "companyId"
    ? `${AREA[kind]}.fields.company`
    : field === "personId"
      ? "deals.fields.person"
      : field === "stageId"
        ? "deals.fields.stage"
        : field === "link"
          ? "voice.proposals.about"
          : field === "body"
            ? "voice.proposals.noteBody"
            : `${AREA[kind]}.fields.${field}`;
const INPUT_TYPE: Record<string, string> = { email: "email", phone: "tel" };
const DATE_MODE: Record<string, "date" | "time"> = { expectedClose: "date", dueDate: "date", dueTime: "time" };
const MAX_LENGTH: Record<string, number> = { firstName: MAX.name, lastName: MAX.name, name: MAX.name, email: MAX.email, phone: MAX.phone, title: MAX.title, city: MAX.city, website: MAX.website };

/** 017: a value as it will be saved, all of it: a field shows only the beginning of a long one. */
function Whole({ value, label }: { value: string; label: string }) {
  return (
    <div className="grid gap-0.5 text-xs text-text-secondary">
      <p>{label}</p>
      <p className="whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">{value}</p>
    </div>
  );
}

/** The name a proposal is about, for its heading and the checkbox's label. */
export function subject(p: ProposalView, values: Record<string, string>) {
  if (p.kind === "create_person") return [values.firstName, values.lastName].filter(Boolean).join(" ");
  if (p.kind === "create_company") return values.name ?? "";
  if (p.kind === "create_deal" || p.kind === "create_task") return values.title ?? "";
  if (p.kind === "add_note") return "";
  return (p.targetId && p.payload.labels?.[p.targetId]) ?? "";
}

/**
 * One proposal: a checkbox, its kind and subject, the choice between several matching records, and every value as an
 * editable field (updates show the value before under each field).
 */
export function ProposalRow({
  p,
  state,
  onChange,
  errors,
  failed,
  newRecords,
  suggestions,
  customFields,
  stages,
  passages,
  alone,
}: {
  p: ProposalView;
  state: RowState;
  onChange: (next: RowState) => void;
  errors: Record<string, string> | undefined;
  failed: string | undefined;
  newRecords: { ref: string; type: "person" | "company"; label: string }[];
  /** Offered before typing; when given, the pickers offer only these (no search). */
  suggestions?: RecordOptions;
  customFields: Record<CustomEntity, CustomFieldDef[]>;
  stages: ProposalStage[];
  // 012: an analysis's next step shows its reason and citations.
  passages?: Record<string, Passage>;
  /** 017: an AI client's, confirmed on its own: nothing to tick, every value to be read in full, a chosen record keeps its values. */
  alone?: boolean;
}) {
  const t = useTranslations();
  // Unique per copy: the same proposal can show in the timeline and in the live panel at once.
  const id = `proposal-${useId()}`;
  const update = p.kind.startsWith("update");
  const all = fieldsOf(p.kind, p.payload.values).filter((f) => !update || f in p.payload.values);
  const fields = all.filter((f) => !f.startsWith("cf:"));
  // 007: custom values the model proposed, with the field's own control; a field archived since is only named.
  const entity = ENTITY_OF[p.kind];
  const defs = entity ? customFields[entity] : [];
  const custom = defs.filter((d) => all.includes(`cf:${d.id}`));
  const gone = all.some((f) => f.startsWith("cf:") && !f.endsWith(":currency") && !defs.some((d) => `cf:${d.id}` === f));
  const customLabel = (field: string) => defs.find((d) => `cf:${d.id}` === field)?.label ?? t("fields.deleted");
  const target = p.candidates?.target;
  // What the record to change holds now; unknown until one of several matches is picked.
  const held = p.payload.before ?? target?.options.find((o) => o.id === state.target)?.before;
  const customBefore = (key: string) => {
    const before = held ?? {};
    const def = defs.find((d) => `cf:${d.id}` === key);
    if (!before[key] || !def) return t("voice.proposals.empty");
    if (def.type === "money") return `${before[key]} ${before[`${key}:currency`] ?? ""}`.trim();
    if (def.type === "checkbox") return t("fields.yes");
    if (def.type === "select" || def.type === "multi_select") return before[key].split(",").map((o) => def.options.find((x) => x.id === o)?.label ?? o).join(", ");
    return before[key];
  };
  const set = (field: string, value: string) => onChange({ ...state, values: { ...state.values, [field]: value } });
  const errorText = (field: string) => (errors?.[field] ? t(`errors.${errors[field]}`) : undefined);
  const name = subject(p, state.values);
  const labels = p.payload.labels ?? {};
  const stageName = (id: string) => {
    const s = stages.find((x) => x.id === id);
    return !s ? id : s.archived ? t("deals.archivedSuffix", { name: s.name }) : s.name;
  };
  const shown = (value: string | undefined, field: string) => {
    if (!value) return t("voice.proposals.empty");
    if (field === "stageId") return stageName(value);
    return labels[value] ?? value;
  };
  // An update stays in its deal's pipeline (FR-014); a new deal may start in any pipeline, grouped by pipeline.
  const dealPipeline = update ? stages.find((s) => s.id === (held?.stageId ?? state.values.stageId))?.pipelineId : undefined;
  const stageGroups = [...new Set(stages.filter((s) => !s.archived && (!update || s.pipelineId === dealPipeline)).map((s) => s.pipelineId))].map((id) => ({
    id,
    name: stages.find((s) => s.pipelineId === id)!.pipelineName,
    stages: stages.filter((s) => s.pipelineId === id && !s.archived),
  }));
  const targetType = p.kind.includes("person") ? "person" : p.kind.includes("company") ? "company" : "deal";

  // A record picker: the matches when the transcript was ambiguous, otherwise new records of this set and a search of
  // every record (by name, on the server).
  const picker = (field: string) => {
    const type = field === "companyId" ? "company" : field === "personId" ? "person" : null;
    const choice = p.candidates?.[field];
    const value = state.values[field] ?? "";
    const known = (ref: string) => labels[ref] ?? newRecords.find((n) => `${n.type}:${n.ref}` === ref || n.ref === ref)?.label;
    const types = (["person", "company", "deal"] as const).filter((g) => !type || g === type);
    const prefix = (g: string) => (type ? "" : `${g}:`);
    const fixed: ComboChoice[] = types.flatMap((g) => [
      ...newRecords.filter((n) => n.type === g).map((n) => ({ value: `${prefix(g)}${n.ref}`, label: t("voice.proposals.newRecord", { name: n.label }), type: g })),
      ...(suggestions?.[g] ?? []).map((o) => ({ value: `${prefix(g)}${o.id}`, label: o.label, type: g })),
    ]);
    const pickerId = `${id}-${field}`;
    const label = t(labelKey(p.kind, field));
    const invalid = errors?.[field] ? true : undefined;
    const now = update && held ? t("voice.proposals.before", { value: shown(held[field], field) }) : undefined;
    const describedBy = [now && `${pickerId}-help`, errors?.[field] && `${pickerId}-error`].filter(Boolean).join(" ") || undefined;
    return (
      <div key={field} className="grid gap-1.5">
        <Label htmlFor={pickerId}>{label}</Label>
        {choice ? (
          <Select
            id={pickerId}
            value={value}
            onValueChange={(next) => set(field, next)}
            invalid={invalid}
            aria-describedby={describedBy}
            options={[{ value: "", label: t("voice.assignPick") }, ...choice.options.map((o) => ({ value: o.id, label: o.label }))]}
            className="w-full max-md:h-11"
          />
        ) : (
          <RecordCombobox
            id={pickerId}
            name={label}
            value={value}
            valueLabel={value ? known(value) : undefined}
            onChange={(next) => set(field, next)}
            types={[...types]}
            empty={t("voice.proposals.none")}
            fixed={fixed}
            search={!suggestions}
            invalid={invalid}
            describedBy={describedBy}
          />
        )}
        {now && (
          <p id={`${pickerId}-help`} className="text-xs text-muted-foreground">
            {now}
          </p>
        )}
        {errors?.[field] && (
          <p id={`${pickerId}-error`} className="text-xs text-destructive">
            {errorText(field)}
          </p>
        )}
      </div>
    );
  };

  return (
    <li className="grid grid-cols-1 gap-3 rounded-md border border-border bg-background/70 p-3" data-proposal={p.kind}>
      <div className="flex items-start gap-3">
        {!alone && <label className="-m-1.5 grid size-8 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent max-md:-m-3.5 max-md:size-11">
          <input
            type="checkbox"
            checked={state.include}
            onChange={(e) => onChange({ ...state, include: e.target.checked })}
            aria-label={t("voice.proposals.include", { kind: t(`voice.proposals.kinds.${p.kind}`), name })}
            className="size-4 cursor-pointer accent-[var(--brand-ink)]"
          />
        </label>}
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium">{t(`voice.proposals.kinds.${p.kind}`)}</span>
          {name && <span className="[overflow-wrap:anywhere] text-text-secondary">{name}</span>}
        </p>
      </div>
      {p.payload.why && (
        <p className="text-xs text-text-secondary [overflow-wrap:anywhere]">
          {t("insights.why", { text: p.payload.why })} {passages && p.payload.cites && <CitationChips cites={p.payload.cites} passages={passages} />}
        </p>
      )}
      {failed && (
        <p className="text-sm text-destructive" role="alert">
          {t(`voice.proposals.failed.${["not_found", "email_taken", "changed", "company_missing", "person_missing", "person_not_in_company", "owner_inactive", "assignee_inactive"].includes(failed) ? failed : "other"}`)}
        </p>
      )}
      {state.include && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {target && (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor={`${id}-target`}>{t(`voice.proposals.which.${targetType}`)}</Label>
              <Select
                id={`${id}-target`}
                value={state.target}
                onValueChange={(next) => onChange({ ...state, target: next })}
                invalid={Boolean(errors?.target)}
                aria-describedby={errors?.target ? `${id}-target-error` : `${id}-target-help`}
                options={[
                  { value: "", label: t("voice.assignPick") },
                  ...target.options.map((o) => ({ value: o.id, label: t("voice.proposals.existing", { name: o.label }) })),
                  ...(target.allowNew ? [{ value: "new", label: t(`voice.proposals.createNew.${targetType}`) }] : []),
                ]}
                className="w-full max-md:h-11"
              />
              <p id={`${id}-target-help`} className="text-xs text-muted-foreground">
                {t(target.allowNew ? "confirm.fillsGaps" : "voice.proposals.ambiguousHelp")}
              </p>
              {errors?.target && (
                <p id={`${id}-target-error`} className="text-xs text-destructive">
                  {errorText("target")}
                </p>
              )}
            </div>
          )}
          {fields.map((field) => {
            if (field === "companyId" || field === "personId" || field === "link") return picker(field);
            const fieldId = `${id}-${field}`;
            const label = t(labelKey(p.kind, field));
            const help = update && held ? t("voice.proposals.before", { value: shown(held[field], field) }) : undefined;
            const written = state.values[field] ?? "";
            const whole = (written.length > 30 || written.includes("\n")) && <Whole value={written} label={t("confirm.whole")} />;
            if (field === "currency" || field === "stageId") {
              const value = state.values[field] ?? "";
              return (
                <div key={field} className="grid gap-1.5">
                  <Label htmlFor={fieldId}>{label}</Label>
                  <Select
                    id={fieldId}
                    value={value}
                    onValueChange={(next) => set(field, next)}
                    invalid={Boolean(errors?.[field])}
                    aria-describedby={[help && `${fieldId}-help`, errors?.[field] && `${fieldId}-error`].filter(Boolean).join(" ") || undefined}
                    placeholder={t("deals.fields.chooseStage")}
                    groups={
                      field === "currency"
                        ? [{ options: CURRENCIES.map((v) => ({ value: v, label: v })) }]
                        : stageGroups.map((g) => ({ label: g.name, options: g.stages.map((s) => ({ value: s.id, label: s.name })) }))
                    }
                    className="w-full max-md:h-11"
                  />
                  {help && (
                    <p id={`${fieldId}-help`} className="text-xs text-muted-foreground">
                      {help}
                    </p>
                  )}
                  {errors?.[field] && (
                    <p id={`${fieldId}-error`} className="text-xs text-destructive">
                      {errorText(field)}
                    </p>
                  )}
                </div>
              );
            }
            if (field === "body") {
              return (
                <div key={field} className="grid gap-2 sm:col-span-2">
                  <Textarea id={fieldId} label={label} rows={3} maxLength={MAX.note} value={state.values.body ?? ""} onChange={(e) => set(field, e.target.value)} error={errorText(field)} className="w-full" />
                  {whole}
                </div>
              );
            }
            if (DATE_MODE[field]) {
              return <DateField key={field} id={fieldId} name="" mode={DATE_MODE[field]} label={label} value={state.values[field] ?? ""} onValueChange={(next) => set(field, next)} help={help} error={errorText(field)} />;
            }
            return (
              <div key={field} className="grid content-start gap-1.5">
                <Field
                  id={fieldId}
                  label={label}
                  type={INPUT_TYPE[field] ?? "text"}
                  inputMode={field === "amount" ? "decimal" : undefined}
                  maxLength={MAX_LENGTH[field] ?? (field === "title" ? MAX.task : undefined)}
                  value={state.values[field] ?? ""}
                  onChange={(e) => set(field, e.target.value)}
                  help={help ?? (field === "amount" ? t("deals.fields.amountHelp") : undefined)}
                  error={errorText(field)}
                  autoComplete="off"
                  className="max-md:h-11"
                />
                {whole}
              </div>
            );
          })}
          {custom.length > 0 && (
            <div className="sm:col-span-2">
              <CustomFields
                prefix={id}
                fields={custom}
                values={state.values}
                errors={errors}
                onChange={set}
                help={update ? (key) => t("voice.proposals.before", { value: customBefore(key) }) : undefined}
              />
            </div>
          )}
          {gone && <p className="text-xs text-muted-foreground sm:col-span-2">{t("fields.goneFromProposal")}</p>}
        </div>
      )}
      {state.include && p.payload.dropped?.length ? (
        <p className="text-xs text-muted-foreground">
          {t("voice.proposals.dropped", { fields: p.payload.dropped.map((f) => (f.startsWith("cf:") ? customLabel(f) : t(labelKey(p.kind, f)))).join(", ") })}
        </p>
      ) : null}
    </li>
  );
}
