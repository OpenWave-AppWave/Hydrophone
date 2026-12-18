"use client";

import { Archive, ArrowDown, ArrowUp, Plus, RotateCcw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CUSTOM_MAX, CUSTOM_TYPES, type CustomEntity, type CustomOption, type CustomType, MAX_AI_FIELDS, MAX_OPTIONS } from "@/lib/crm-constants";
import { createFieldAction, purgeOptionAction, setOptionArchivedAction, updateFieldAction } from "./actions";
import { PurgeDialog } from "./purge-dialog";

export type EditedField = { id: string; label: string; type: CustomType; options: CustomOption[]; aiFill: boolean; aiHint: string | null };
type Row = { key: string; id?: string; label: string; archived: boolean };

// Errors that belong to one control of the dialog.
const FIELD_OF: Record<string, string> = { label_taken: "label", too_many_ai_fields: "aiFill", too_many_ai_options: "aiFill", option_label_taken: "options", too_many_options: "options", field_changed: "options" };
const LIMIT: Record<string, number> = { label: CUSTOM_MAX.label, aiHint: CUSTOM_MAX.hint, options: CUSTOM_MAX.label };
let next = 0;
const rowsOf = (options: CustomOption[]): Row[] => options.map((o) => ({ key: o.id, ...o }));

/**
 * Add a field (no `field`) or edit one (US1): label, type (fixed once created), options of a select with their order,
 * archive and restore (saved at once), AI-fill with its hint and the n/15 counter. A sheet from the right; full width
 * on a phone.
 */
export function FieldDialog({ entity, field, aiCount, optionCounts }: { entity: CustomEntity; field?: EditedField; aiCount: number; optionCounts: Record<string, number> }) {
  const t = useTranslations();
  const toast = useToast();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [label, setLabel] = useState("");
  const [type, setType] = useState<CustomType>("text");
  const [rows, setRows] = useState<Row[]>([]);
  const [aiFill, setAiFill] = useState(false);
  const [aiHint, setAiHint] = useState("");
  const [error, setError] = useState<{ code: string; field: string } | null>(null);
  const select = type === "select" || type === "multi_select";
  const active = rows.filter((r) => !r.archived);
  const archived = rows.filter((r) => r.archived);
  const ai = aiCount + (aiFill && !field?.aiFill ? 1 : 0) - (!aiFill && field?.aiFill ? 1 : 0);
  const errorOf = (name: string) => (error?.field === name ? t(`errors.${error.code}`, { max: LIMIT[name] ?? "" }) : undefined);

  const reset = () => {
    setLabel(field?.label ?? "");
    setType(field?.type ?? "text");
    setRows(rowsOf(field?.options ?? []));
    setAiFill(field?.aiFill ?? false);
    setAiHint(field?.aiHint ?? "");
    setError(null);
  };
  const setRow = (key: string, change: Partial<Row>) => setRows((current) => current.map((r) => (r.key === key ? { ...r, ...change } : r)));
  // Moves among the active options; archived ones keep their place in the stored order.
  const move = (key: string, by: -1 | 1) =>
    setRows((current) => {
      const list = current.filter((r) => !r.archived);
      const from = list.findIndex((r) => r.key === key);
      const to = from + by;
      if (to < 0 || to >= list.length) return current;
      [list[from], list[to]] = [list[to], list[from]];
      return [...list, ...current.filter((r) => r.archived)];
    });
  const optionAction = (row: Row, archive: boolean) =>
    startTransition(async () => {
      const result = await setOptionArchivedAction(field!.id, row.id!, archive);
      if (!result.ok) return toast({ variant: "error", title: t(`errors.${result.error}`) });
      setRow(row.key, { archived: archive });
      toast({ title: t(archive ? "fields.optionArchived" : "fields.optionRestored", { label: row.label }) });
    });

  const save = () =>
    startTransition(async () => {
      const input = {
        label,
        // A new option left empty is simply not added.
        options: select ? rows.filter((r) => r.id || r.label.trim()).map((r) => ({ id: r.id, label: r.label })) : [],
        aiFill,
        aiHint: aiFill ? aiHint : "",
      };
      const result = field ? await updateFieldAction(field.id, input) : await createFieldAction({ ...input, entity, type });
      if (!result.ok) {
        const at = ("field" in result && result.field) || FIELD_OF[result.error] || "";
        setError({ code: result.error, field: at });
        document.getElementById(`${id}-${at || "label"}`)?.focus();
        return;
      }
      setOpen(false);
      toast({ title: t(field ? "fields.saved" : "fields.created", { label: label.trim() }) });
    });

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) reset();
        setOpen(next);
      }}
    >
      <SheetTrigger asChild>
        {field ? (
          <Button type="button" variant="ghost" size="sm" className="max-md:h-11" aria-label={t("fields.editNamed", { label: field.label })}>
            {t("fields.edit")}
          </Button>
        ) : (
          <Button type="button" className="max-md:h-11">
            <Plus aria-hidden="true" />
            {t("fields.add")}
          </Button>
        )}
      </SheetTrigger>
      <SheetContent side="right" className="w-full gap-0 overflow-y-auto sm:max-w-md">
        <SheetHeader className="p-6 pb-2">
          <SheetTitle>{field ? t("fields.editTitle", { label: field.label }) : t("fields.addTitle", { entity: t(`fields.entities.${entity}`) })}</SheetTitle>
          <SheetDescription>{t("fields.dialogIntro")}</SheetDescription>
        </SheetHeader>
        <form
          noValidate
          className="grid gap-5 p-6 pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            // A closing sheet (its exit animation) must not take a second submit with the same values.
            if (open) save();
          }}
        >
          <Field
            id={`${id}-label`}
            label={t("fields.label")}
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={CUSTOM_MAX.label}
            required
            autoComplete="off"
            error={errorOf("label")}
            className="max-md:h-11"
          />
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-type`}>{t("fields.type")}</Label>
            <NativeSelect
              id={`${id}-type`}
              value={type}
              onChange={(e) => setType(e.target.value as CustomType)}
              disabled={Boolean(field)}
              aria-describedby={field ? `${id}-type-help` : undefined}
              className="w-full max-md:h-11"
            >
              {CUSTOM_TYPES.map((v) => (
                <option key={v} value={v}>
                  {t(`fields.types.${v}`)}
                </option>
              ))}
            </NativeSelect>
            {field && (
              <p id={`${id}-type-help`} className="text-xs text-muted-foreground">
                {t("fields.typeFixed")}
              </p>
            )}
          </div>

          {select && (
            <fieldset id={`${id}-options`} tabIndex={-1} aria-describedby={errorOf("options") ? `${id}-options-error` : undefined} className="grid gap-2 outline-none">
              <legend className="mb-1 text-sm font-medium">{t("fields.options")}</legend>
              {active.length === 0 && <p className="text-sm text-muted-foreground">{t("fields.noOptionsYet")}</p>}
              <ol className="grid gap-2">
                {active.map((row, i) => (
                  <li key={row.key} className="flex items-center gap-1">
                    <Input
                      id={`${id}-option-${row.key}`}
                      value={row.label}
                      onChange={(e) => setRow(row.key, { label: e.target.value })}
                      maxLength={CUSTOM_MAX.label}
                      autoComplete="off"
                      aria-label={t("fields.optionN", { n: i + 1 })}
                      className="min-w-0 flex-1 max-md:h-11"
                    />
                    <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={i === 0} onClick={() => move(row.key, -1)} aria-label={t("fields.optionUp", { label: row.label || t("fields.optionN", { n: i + 1 }) })}>
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={i === active.length - 1} onClick={() => move(row.key, 1)} aria-label={t("fields.optionDown", { label: row.label || t("fields.optionN", { n: i + 1 }) })}>
                      <ArrowDown aria-hidden="true" />
                    </Button>
                    {row.id ? (
                      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" disabled={pending} onClick={() => optionAction(row, true)} aria-label={t("fields.optionArchive", { label: row.label })}>
                        <Archive aria-hidden="true" />
                      </Button>
                    ) : (
                      <Button type="button" variant="ghost" size="icon" className="max-md:size-11" onClick={() => setRows((current) => current.filter((r) => r.key !== row.key))} aria-label={t("fields.optionRemove", { label: row.label || t("fields.optionN", { n: i + 1 }) })}>
                        <X aria-hidden="true" />
                      </Button>
                    )}
                  </li>
                ))}
              </ol>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="justify-self-start max-md:h-11"
                disabled={rows.length >= MAX_OPTIONS}
                onClick={() => {
                  const key = `new-${++next}`;
                  setRows((current) => [...current.filter((r) => !r.archived), { key, label: "", archived: false }, ...current.filter((r) => r.archived)]);
                  requestAnimationFrame(() => document.getElementById(`${id}-option-${key}`)?.focus());
                }}
              >
                <Plus aria-hidden="true" />
                {t("fields.addOption")}
              </Button>
              {errorOf("options") && (
                <p id={`${id}-options-error`} className="text-xs text-destructive">
                  {errorOf("options")}
                </p>
              )}
              {archived.length > 0 && (
                <div className="mt-2 grid gap-1">
                  <p className="text-xs font-medium text-muted-foreground">{t("fields.archivedOptions")}</p>
                  <ul className="grid gap-1">
                    {archived.map((row) => (
                      <li key={row.key} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                        <span className="grid min-w-0 flex-1 [overflow-wrap:anywhere]">
                          {row.label}
                          <span className="text-xs text-muted-foreground tabular-nums">{t("fields.records", { count: optionCounts[row.id!] ?? 0 })}</span>
                        </span>
                        <Button type="button" variant="ghost" size="sm" className="max-md:h-11" disabled={pending} onClick={() => optionAction(row, false)} aria-label={t("fields.restoreNamed", { label: row.label })}>
                          <RotateCcw aria-hidden="true" />
                          {t("fields.restore")}
                        </Button>
                        <PurgeDialog
                          kind="option"
                          label={row.label}
                          records={optionCounts[row.id!] ?? 0}
                          action={(typed) => purgeOptionAction(field!.id, row.id!, typed)}
                          onDone={() => setRows((current) => current.filter((r) => r.key !== row.key))}
                        />
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </fieldset>
          )}

          <div className="grid gap-1.5">
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium max-md:min-h-11">
              <input
                id={`${id}-aiFill`}
                type="checkbox"
                checked={aiFill}
                onChange={(e) => setAiFill(e.target.checked)}
                aria-describedby={`${id}-aiFill-help${errorOf("aiFill") ? ` ${id}-aiFill-error` : ""}`}
                aria-invalid={errorOf("aiFill") ? true : undefined}
                className="size-4 cursor-pointer accent-[var(--brand-ink)]"
              />
              {t("fields.aiFill")}
            </label>
            <p id={`${id}-aiFill-help`} className="text-xs text-muted-foreground tabular-nums">
              {t("fields.aiCount", { count: Math.max(0, ai), max: MAX_AI_FIELDS })}
            </p>
            {errorOf("aiFill") && (
              <p id={`${id}-aiFill-error`} className="text-xs text-destructive">
                {errorOf("aiFill")}
              </p>
            )}
          </div>
          {aiFill && (
            <Field
              id={`${id}-aiHint`}
              label={t("fields.aiHint")}
              help={t("fields.aiHintHelp")}
              value={aiHint}
              onChange={(e) => setAiHint(e.target.value)}
              maxLength={CUSTOM_MAX.hint}
              autoComplete="off"
              error={errorOf("aiHint")}
              className="max-md:h-11"
            />
          )}
          {error && !error.field && <FormMessage error={t(`errors.${error.code}`)} />}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" pending={pending} className="max-md:h-11">
              {field ? t("fields.save") : t("fields.add")}
            </Button>
            <SheetClose asChild>
              <Button type="button" variant="ghost" className="max-md:h-11">
                {t("common.cancel")}
              </Button>
            </SheetClose>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
