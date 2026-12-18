"use client";

import { Plus, SlidersHorizontal, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, useSyncExternalStore, useTransition } from "react";
import { searchRecordsAction } from "@/app/(app)/views/actions";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CURRENCIES } from "@/lib/crm-constants";
import { amountInput, parseAmount } from "@/lib/money";
import { checkValue, encodeFilters, type FieldMeta, type Filter, listHref, type MoneyValue, NO_VALUE, type Op, OPS_BY_TYPE, sameJson, type ViewEntity } from "@/lib/views/config";
import type { Choice, RefLabel } from "@/lib/views/resolve";

const PHONE = "(max-width: 767px)";
/** Below `md` the view sheets open from the bottom (spec Edge Cases); the server renders the desktop side. */
export function useSheetSide() {
  const phone = useSyncExternalStore(
    (change) => {
      const query = matchMedia(PHONE);
      query.addEventListener("change", change);
      return () => query.removeEventListener("change", change);
    },
    () => matchMedia(PHONE).matches,
    () => false,
  );
  return phone ? ("bottom" as const) : ("right" as const);
}
export const SHEET_CLASS = "w-full gap-0 overflow-y-auto data-[side=bottom]:max-h-[85dvh] sm:max-w-md";

/** A field's label: a custom field's own, a built-in's message. */
export function useFieldLabel(entity: ViewEntity) {
  const t = useTranslations("views.fields");
  return (field: FieldMeta) => field.label ?? t(`${entity}.${field.key}`);
}

/** How a chosen value reads: option, enum, record, stage or member label, with archived / deactivated marks. */
export function useChoiceLabel(labels: Record<string, RefLabel>, choices: Partial<Record<string, Choice[]>>) {
  const t = useTranslations("views");
  return (value: string, field: FieldMeta) => {
    if (field.type === "member" && value === "me") return t("me");
    if (field.options) {
      const o = field.options.find((x) => x.id === value);
      return o ? (o.archived ? t("archivedOption", { label: o.label }) : o.label) : value;
    }
    if (field.type === "enum") return t(`enums.${field.key}.${value}`);
    const ref = labels[value];
    if (!ref) return choices[field.ref ?? field.type]?.find((c) => c.id === value)?.label ?? value;
    if (ref.deactivated) return t("deactivated", { name: ref.name });
    return ref.archived ? t(field.ref === "stage" ? "archivedStage" : "archivedOption", { label: ref.name }) : ref.name;
  };
}

type Row = { key: number; field: string; op: Op; a: string; b: string; currency: string; choices: string[] };
let nextKey = 0;
const CHOICE_TYPES = ["select", "multi_select", "ref", "enum", "member"];
const RANGE_TYPES = ["number", "money", "date", "timestamp"];

function toRow(f: Filter, field: FieldMeta): Row {
  const row: Row = { key: ++nextKey, field: f.field, op: f.op, a: "", b: "", currency: "PLN", choices: [] };
  const v = f.value;
  if (CHOICE_TYPES.includes(field.type)) row.choices = (v as string[] | undefined) ?? [];
  else if (field.type === "money" && v) {
    const money = v as MoneyValue;
    row.currency = money.currency;
    [row.a, row.b] = [money.minor].flat().map((m) => amountInput(m));
  } else if (Array.isArray(v)) [row.a, row.b] = v.map(String);
  else if (v !== undefined) row.a = String(v);
  return row;
}

const blankRow = (field: FieldMeta): Row => ({ key: ++nextKey, field: field.key, op: OPS_BY_TYPE[field.type][0], a: "", b: "", currency: "PLN", choices: [] });

/** A row as a filter, or the message key of what is wrong with its value. */
function fromRow(row: Row, field: FieldMeta): { filter: Filter } | { error: string } {
  const between = row.op === "between";
  const dated = field.type === "date" || field.type === "timestamp";
  const one = (s: string): unknown =>
    field.type === "number"
      ? s.trim()
        ? Number(s.replace(/[\s\u00a0]/g, "").replace(",", "."))
        : NaN
      : field.type === "money"
        ? { currency: row.currency, minor: parseAmount(s) ?? "invalid" }
        : s;
  const ends = [one(row.a), one(row.b)];
  let value: unknown;
  if (NO_VALUE.includes(row.op)) value = undefined;
  else if (CHOICE_TYPES.includes(field.type)) value = row.choices;
  else if (!between) value = ends[0];
  else if (field.type === "money") value = { currency: row.currency, minor: ends.map((e) => (e as MoneyValue).minor) };
  else value = ends;
  const checked = checkValue(field, row.op, value);
  if (checked) return { filter: { field: row.field, op: row.op, ...(checked.value !== undefined && { value: checked.value as Filter["value"] }) } };
  if (CHOICE_TYPES.includes(field.type)) return { error: "invalidChoice" };
  // Both ends valid on their own: they are in the wrong order.
  if (between && ends.every((end) => checkValue(field, dated ? "on" : "eq", end))) return { error: "invalidRange" };
  return { error: field.type === "number" ? "invalidNumber" : field.type === "money" ? "invalidAmount" : dated ? "invalidDate" : "invalidText" };
}

/** A relative or fixed day (`today`, `today+N`, `today-N`, `YYYY-MM-DD`) as a kind select and one input. */
function DayInput({ value, onChange, label, invalid }: { value: string; onChange: (v: string) => void; label: string; invalid?: string }) {
  const t = useTranslations("views.dates");
  const kind = value === "today" ? "today" : value.startsWith("today+") ? "future" : value.startsWith("today-") ? "past" : "date";
  const n = kind === "future" || kind === "past" ? value.slice(6) : "";
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
      <NativeSelect
        aria-label={t("kind", { label })}
        value={kind}
        onChange={(e) => onChange({ date: "", today: "today", future: "today+7", past: "today-30" }[e.target.value]!)}
        className="w-full max-md:h-11"
      >
        {(["date", "today", "future", "past"] as const).map((k) => (
          <option key={k} value={k}>
            {t(k)}
          </option>
        ))}
      </NativeSelect>
      {kind === "date" && <Input type="date" aria-label={label} aria-invalid={invalid ? true : undefined} aria-describedby={invalid} value={value} onChange={(e) => onChange(e.target.value)} className="max-md:h-11" />}
      {(kind === "future" || kind === "past") && (
        <Input
          type="number"
          min={0}
          max={3650}
          aria-label={t(kind === "future" ? "daysAhead" : "daysAgo")}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid}
          value={n}
          onChange={(e) => onChange(`today${kind === "future" ? "+" : "-"}${e.target.value}`)}
          className="max-md:h-11"
        />
      )}
    </div>
  );
}

/** Checkboxes over the options; a search box above more than 10, or a server search for records (thousands). */
function ChoiceList({ legend, options, selected, onChange, search, labels }: { legend: string; options: Choice[]; selected: string[]; onChange: (v: string[]) => void; search?: (q: string) => Promise<Choice[]>; labels: Record<string, string> }) {
  const t = useTranslations("views.filters");
  const id = useId();
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Choice[] | null>(null);
  useEffect(() => {
    if (!search) return;
    let live = true;
    const timer = setTimeout(() => search(q).then((r) => live && setFound(r)), q ? 250 : 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q, search]);
  const pool = search ? [...selected.filter((s) => !found?.some((f) => f.id === s)).map((s) => ({ id: s, label: labels[s] ?? s })), ...(found ?? [])] : options;
  const shown = search ? pool : pool.filter((o) => selected.includes(o.id) || o.label.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (value: string, on: boolean) => onChange(on ? [...selected, value] : selected.filter((s) => s !== value));
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="sr-only">{legend}</legend>
      {(search || options.length > 10) && <Input type="search" aria-label={t("searchOptions", { label: legend })} value={q} onChange={(e) => setQ(e.target.value)} className="max-md:h-11" />}
      <ul className="grid max-h-48 gap-0.5 overflow-y-auto rounded-md border border-border p-1">
        {shown.map((o) => (
          <li key={o.id}>
            <label htmlFor={`${id}-${o.id}`} className="flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 text-sm hover:bg-accent max-md:min-h-11">
              <input id={`${id}-${o.id}`} type="checkbox" checked={selected.includes(o.id)} onChange={(e) => toggle(o.id, e.target.checked)} className="size-4 accent-[var(--brand-ink)]" />
              <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
            </label>
          </li>
        ))}
        {!shown.length && <li className="px-2 py-1.5 text-sm text-muted-foreground">{t("noOptions")}</li>}
      </ul>
    </fieldset>
  );
}

export type FilterSheetProps = {
  entity: ViewEntity;
  path: string;
  query: Record<string, string>;
  fields: FieldMeta[];
  filters: Filter[];
  baseFilters: Filter[];
  labels: Record<string, RefLabel>;
  choices: Partial<Record<string, Choice[]>>;
};

/** Filters (US1): conditions on any built-in or custom field of the list, AND-ed; Apply writes `?f=` (page reset). */
export function FilterSheet({ entity, path, query, fields, filters, baseFilters, labels, choices }: FilterSheetProps) {
  const t = useTranslations("views");
  const fieldLabel = useFieldLabel(entity);
  const router = useRouter();
  const side = useSheetSide();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [pending, startTransition] = useTransition();
  const filterable = fields.filter((f) => f.filter);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const set = (key: number, change: Partial<Row>) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...change } : r)));

  const labelOf = useChoiceLabel(labels, choices);
  const optionsOf = (field: FieldMeta, selected: string[]): Choice[] => {
    const base: Choice[] = field.options
      ? field.options.filter((o) => !o.archived || selected.includes(o.id)).map((o) => ({ id: o.id, label: labelOf(o.id, field) }))
      : field.type === "enum"
        ? field.values!.map((v) => ({ id: v, label: labelOf(v, field) }))
        : [...(field.type === "member" ? [{ id: "me", label: t("me") }] : []), ...(choices[field.ref ?? field.type] ?? [])];
    // Values no longer offered (archived stage, deactivated member) stay visible while selected.
    return [...base, ...selected.filter((s) => !base.some((b) => b.id === s)).map((s) => ({ id: s, label: labelOf(s, field) }))];
  };

  const apply = () => {
    const out: Filter[] = [];
    const found: Record<number, string> = {};
    for (const row of rows) {
      const result = fromRow(row, byKey.get(row.field)!);
      if ("error" in result) found[row.key] = result.error;
      else out.push(result.filter);
    }
    setErrors(found);
    const first = rows.find((r) => found[r.key]);
    if (first) return document.getElementById(`${id}-${first.key}-value`)?.focus();
    setOpen(false);
    startTransition(() => router.push(listHref(path, query, { f: sameJson(out, baseFilters) ? null : encodeFilters(out) })));
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setRows(filters.flatMap((f) => (byKey.has(f.field) ? [toRow(f, byKey.get(f.field)!)] : [])));
          setErrors({});
        }
        setOpen(next);
      }}
    >
      <SheetTrigger asChild>
        <Button type="button" variant="secondary" className="max-md:h-11" pending={pending}>
          <SlidersHorizontal aria-hidden="true" />
          {filters.length ? t("filters.buttonCount", { count: filters.length }) : t("filters.button")}
        </Button>
      </SheetTrigger>
      <SheetContent side={side} className={SHEET_CLASS}>
        <SheetHeader className="p-6 pb-2">
          <SheetTitle>{t("filters.title")}</SheetTitle>
          <SheetDescription>{t("filters.intro")}</SheetDescription>
        </SheetHeader>
        <form
          noValidate
          className="grid gap-4 p-6 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            // A closing sheet must not take a second submit.
            if (open) apply();
          }}
        >
          {rows.length === 0 && <p className="text-sm text-muted-foreground">{t("filters.none")}</p>}
          <ol className="grid gap-4">
            {rows.map((row, i) => {
              const field = byKey.get(row.field)!;
              const error = errors[row.key];
              const errorId = error ? `${id}-${row.key}-error` : undefined;
              const between = row.op === "between";
              const n = i + 1;
              return (
                <li key={row.key} className="grid min-w-0 gap-2 rounded-lg border border-border bg-muted/40 p-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <NativeSelect
                      aria-label={t("filters.field", { n })}
                      value={row.field}
                      onChange={(e) => {
                        const next = byKey.get(e.target.value)!;
                        set(row.key, { ...blankRow(next), key: row.key });
                      }}
                      className="min-w-0 flex-1 max-md:h-11"
                    >
                      {filterable.map((f) => (
                        <option key={f.key} value={f.key}>
                          {fieldLabel(f)}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button type="button" variant="ghost" size="icon" className="shrink-0 max-md:size-11" aria-label={t("filters.remove", { n })} onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}>
                      <X aria-hidden="true" />
                    </Button>
                  </div>
                  <NativeSelect aria-label={t("filters.op", { n })} value={row.op} onChange={(e) => set(row.key, { op: e.target.value as Op })} className="w-full max-md:h-11">
                    {OPS_BY_TYPE[field.type].map((op) => (
                      <option key={op} value={op}>
                        {t(`ops.${op}`)}
                      </option>
                    ))}
                  </NativeSelect>
                  {!NO_VALUE.includes(row.op) &&
                    (CHOICE_TYPES.includes(field.type) ? (
                      <div id={`${id}-${row.key}-value`} tabIndex={-1}>
                        <ChoiceList
                          legend={t("filters.values", { n })}
                          options={optionsOf(field, row.choices)}
                          selected={row.choices}
                          onChange={(choices) => set(row.key, { choices })}
                          search={field.ref === "company" || field.ref === "person" || field.ref === "deal" ? (q) => searchRecordsAction(field.ref, q) : undefined}
                          labels={Object.fromEntries(row.choices.map((c) => [c, labelOf(c, field)]))}
                        />
                      </div>
                    ) : field.type === "date" || field.type === "timestamp" ? (
                      <div id={`${id}-${row.key}-value`} tabIndex={-1} className="grid gap-2">
                        <DayInput label={between ? t("filters.from", { n }) : t("filters.value", { n })} value={row.a} onChange={(a) => set(row.key, { a })} invalid={errorId} />
                        {between && <DayInput label={t("filters.to", { n })} value={row.b} onChange={(b) => set(row.key, { b })} invalid={errorId} />}
                      </div>
                    ) : (
                      <div className="flex min-w-0 items-center gap-2">
                        {field.type === "money" && (
                          <NativeSelect aria-label={t("filters.currency", { n })} value={row.currency} onChange={(e) => set(row.key, { currency: e.target.value })} className="w-24 shrink-0 max-md:h-11">
                            {CURRENCIES.map((c) => (
                              <option key={c}>{c}</option>
                            ))}
                          </NativeSelect>
                        )}
                        {[...(between ? ["a", "b"] : ["a"])].map((part) => (
                          <Input
                            key={part}
                            id={part === "a" ? `${id}-${row.key}-value` : undefined}
                            inputMode={RANGE_TYPES.includes(field.type) ? "decimal" : undefined}
                            aria-label={between ? t(part === "a" ? "filters.from" : "filters.to", { n }) : t("filters.value", { n })}
                            aria-invalid={error ? true : undefined}
                            aria-describedby={errorId}
                            value={part === "a" ? row.a : row.b}
                            maxLength={200}
                            onChange={(e) => set(row.key, { [part]: e.target.value })}
                            className="min-w-0 flex-1 max-md:h-11"
                          />
                        ))}
                      </div>
                    ))}
                  {error && (
                    <p id={errorId} className="text-xs text-destructive">
                      {t(`filters.${error}`)}
                    </p>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" className="max-md:h-11" disabled={rows.length >= 20} onClick={() => setRows((list) => [...list, blankRow(filterable[0])])}>
              <Plus aria-hidden="true" />
              {t("filters.add")}
            </Button>
            {rows.length > 0 && (
              <Button type="button" variant="ghost" className="max-md:h-11" onClick={() => setRows([])}>
                {t("filters.clearAll")}
              </Button>
            )}
          </div>
          <SheetFooter className="flex-row justify-end p-0 pt-2">
            <Button type="submit" className="max-md:h-11">
              {t("filters.apply")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
