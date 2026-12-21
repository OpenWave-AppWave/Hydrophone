"use client";

import { useTranslations } from "next-intl";
import { DateField } from "@/components/date-field";
import { Field } from "@/components/field";
import { Label } from "@/components/ui/label";
import { CURRENCIES, CUSTOM_MAX, type CustomFieldDef } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { Select } from "@/components/ui/select";

const LIMIT: Record<string, number> = { text: CUSTOM_MAX.text, url: MAX.website, email: MAX.email, phone: MAX.phone };
const INPUT: Record<string, { type?: string; inputMode?: "url" | "decimal" | "email" }> = {
  // type=text: the browser's url check would refuse "acme.pl", which is saved as https://acme.pl.
  url: { inputMode: "url" },
  email: { type: "email" },
  phone: { type: "tel" },
  number: { inputMode: "decimal" },
};

/**
 * The active custom fields of a record form (007), below the built-in ones, in order. Values are form strings keyed
 * `cf:<id>` (`customFormValues`); ids are `<prefix>-cf:<id>`, so the forms' error focus finds them. With `onChange`
 * the controls are controlled (the proposals panel) and carry no `name`; otherwise they post with the form.
 */
export function CustomFields({
  fields,
  values,
  errors,
  prefix,
  onChange,
  help,
}: {
  fields: CustomFieldDef[];
  values: Record<string, string>;
  errors?: Record<string, string>;
  prefix: string;
  onChange?: (key: string, value: string) => void;
  help?: (key: string) => string | undefined;
}) {
  const t = useTranslations();
  if (!fields.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((f) => {
        const key = `cf:${f.id}`;
        const id = `${prefix}-${key}`;
        const value = values[key] ?? "";
        const error = errors?.[key] && t(`errors.${errors[key]}`, { max: LIMIT[f.type] ?? "" });
        const bind = (k: string, v: string) => (onChange ? { value: v, onChange: (e: { target: { value: string } }) => onChange(k, e.target.value) } : { name: k, defaultValue: v });
        const bindSelect = (k: string, v: string) => (onChange ? { value: v, onValueChange: (next: string) => onChange(k, next) } : { name: k, defaultValue: v });
        const hint = help?.(key);
        const describedBy = (extra?: string) => [hint && `${id}-help`, error && `${id}-error`, extra].filter(Boolean).join(" ") || undefined;
        const notes = (
          <>
            {hint && (
              <p id={`${id}-help`} className="text-xs text-muted-foreground">
                {hint}
              </p>
            )}
            {error && (
              <p id={`${id}-error`} className="text-xs text-destructive">
                {error}
              </p>
            )}
          </>
        );
        // The record's current option stays choosable when it was archived since (US2-4), marked as such.
        const shown = f.options.filter((o) => !o.archived || value.split(",").includes(o.id));
        const optionLabel = (o: { label: string; archived: boolean }) => (o.archived ? t("fields.archivedOption", { label: o.label }) : o.label);

        if (f.type === "money") {
          const currencyKey = `${key}:currency`;
          const currencyError = errors?.[currencyKey] && t(`errors.${errors[currencyKey]}`);
          return (
            <div key={f.id} className="grid gap-4 sm:col-span-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <Field
                id={id}
                label={f.label}
                inputMode="decimal"
                autoComplete="off"
                maxLength={20}
                help={hint ?? t("deals.fields.amountHelp")}
                error={error || undefined}
                className="tabular-nums max-md:h-11"
                {...bind(key, value)}
              />
              <div className="grid content-start gap-1.5">
                <Label htmlFor={`${prefix}-${currencyKey}`}>{t("deals.fields.currency")}</Label>
                <Select
                  id={`${prefix}-${currencyKey}`}
                  // Names its amount too: a form may hold several money fields.
                  aria-label={t("fields.currencyOf", { label: f.label })}
                  invalid={Boolean(currencyError)}
                  aria-describedby={currencyError ? `${prefix}-${currencyKey}-error` : undefined}
                  options={CURRENCIES.map((c) => ({ value: c, label: c }))}
                  className="w-full max-md:h-11"
                  {...bindSelect(currencyKey, values[currencyKey] || "PLN")}
                />
                {currencyError && (
                  <p id={`${prefix}-${currencyKey}-error`} className="text-xs text-destructive">
                    {currencyError}
                  </p>
                )}
              </div>
            </div>
          );
        }
        if (f.type === "select") {
          return (
            <div key={f.id} className="grid content-start gap-1.5">
              <Label htmlFor={id}>{f.label}</Label>
              <Select
                id={id}
                invalid={Boolean(error)}
                aria-describedby={describedBy()}
                options={[{ value: "", label: t("fields.noValue") }, ...shown.map((o) => ({ value: o.id, label: optionLabel(o) }))]}
                className="w-full max-md:h-11"
                {...bindSelect(key, value)}
              />
              {notes}
            </div>
          );
        }
        if (f.type === "multi_select") {
          const picked = value.split(",").filter(Boolean);
          return (
            <fieldset key={f.id} id={id} tabIndex={-1} aria-invalid={error ? true : undefined} aria-describedby={describedBy()} className="grid content-start gap-1.5 outline-none sm:col-span-2">
              <legend className="mb-1.5 text-sm font-medium">{f.label}</legend>
              {shown.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("fields.noOptions")}</p>
              ) : (
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {shown.map((o) => (
                    <label key={o.id} className="flex min-h-9 cursor-pointer items-center gap-2 text-sm max-md:min-h-11">
                      <input
                        type="checkbox"
                        value={o.id}
                        className="size-4 cursor-pointer accent-[var(--brand-ink)]"
                        {...(onChange
                          ? { checked: picked.includes(o.id), onChange: (e) => onChange(key, (e.target.checked ? [...picked, o.id] : picked.filter((p) => p !== o.id)).join(",")) }
                          : { name: key, defaultChecked: picked.includes(o.id) })}
                      />
                      {optionLabel(o)}
                    </label>
                  ))}
                </div>
              )}
              {notes}
            </fieldset>
          );
        }
        if (f.type === "checkbox") {
          return (
            <div key={f.id} className="grid content-start gap-1.5">
              <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm font-medium max-md:min-h-11 sm:mt-6">
                <input
                  id={id}
                  type="checkbox"
                  value="true"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={describedBy()}
                  className="size-4 cursor-pointer accent-[var(--brand-ink)]"
                  {...(onChange ? { checked: value === "true", onChange: (e) => onChange(key, e.target.checked ? "true" : "") } : { name: key, defaultChecked: value === "true" })}
                />
                {f.label}
              </label>
              {notes}
            </div>
          );
        }
        if (f.type === "date") {
          // Controlled (the proposals panel) posts nothing: an empty name.
          return <DateField key={f.id} id={id} label={f.label} help={hint} error={error || undefined} {...(onChange ? { name: "", value, onValueChange: (next: string) => onChange(key, next) } : { name: key, defaultValue: value })} />;
        }
        return (
          <Field
            key={f.id}
            id={id}
            label={f.label}
            type={INPUT[f.type]?.type ?? "text"}
            inputMode={INPUT[f.type]?.inputMode}
            maxLength={LIMIT[f.type] ?? (f.type === "number" ? 40 : undefined)}
            autoComplete="off"
            help={hint}
            error={error || undefined}
            className={f.type === "number" ? "tabular-nums max-md:h-11" : "max-md:h-11"}
            {...bind(key, value)}
          />
        );
      })}
    </div>
  );
}
