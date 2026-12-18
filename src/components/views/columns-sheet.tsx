"use client";

import { ArrowDown, ArrowUp, Columns3 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { NativeSelect } from "@/components/native-select";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { SHEET_CLASS, useFieldLabel, useSheetSide } from "@/components/views/filter-sheet";
import { encodeSort, type FieldMeta, listHref, sameJson, type Sort, type ViewEntity } from "@/lib/views/config";

const MAX_COLUMNS = 30;

/**
 * Columns and sort (US1): show, hide and reorder columns with Move up / Move down (keyboard, no drag), and the first sort
 * key with its direction (the phone's way to sort; headers sort too). Apply writes `?cols=` and `?sort=`.
 */
export function ColumnsSheet({ entity, path, query, fields, columns, sort, baseColumns, baseSort }: { entity: ViewEntity; path: string; query: Record<string, string>; fields: FieldMeta[]; columns: string[]; sort: Sort[]; baseColumns: string[]; baseSort: Sort[] }) {
  const t = useTranslations("views.columns");
  const fieldLabel = useFieldLabel(entity);
  const router = useRouter();
  const side = useSheetSide();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<string[]>([]);
  const [shown, setShown] = useState<string[]>([]);
  const [sortField, setSortField] = useState("");
  const [dir, setDir] = useState<"asc" | "desc">("asc");
  const [pending, startTransition] = useTransition();
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const offered = fields.filter((f) => f.column);

  const move = (key: string, by: -1 | 1) =>
    setOrder((list) => {
      const from = list.indexOf(key);
      const to = from + by;
      if (to < 0 || to >= list.length) return list;
      const next = [...list];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  const apply = () => {
    const cols = order.filter((k) => shown.includes(k));
    const nextSort: Sort[] = sortField ? [{ field: sortField, dir }, ...sort.slice(1).filter((s) => s.field !== sortField)] : [];
    setOpen(false);
    startTransition(() =>
      router.push(listHref(path, query, { cols: sameJson(cols, baseColumns) ? null : cols.join(","), sort: sameJson(nextSort, baseSort) ? null : encodeSort(nextSort) })),
    );
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (next) {
          setOrder([...columns.filter((c) => byKey.has(c)), ...offered.map((f) => f.key).filter((k) => !columns.includes(k))]);
          setShown(columns);
          setSortField(sort[0]?.field ?? "");
          setDir(sort[0]?.dir ?? "asc");
        }
        setOpen(next);
      }}
    >
      <SheetTrigger asChild>
        <Button type="button" variant="secondary" className="max-md:h-11" pending={pending}>
          <Columns3 aria-hidden="true" />
          {t("button")}
        </Button>
      </SheetTrigger>
      <SheetContent side={side} className={SHEET_CLASS}>
        <SheetHeader className="p-6 pb-2">
          <SheetTitle>{t("title")}</SheetTitle>
          <SheetDescription>{t("intro", { name: fieldLabel(fields.find((f) => f.first)!) })}</SheetDescription>
        </SheetHeader>
        <form
          noValidate
          className="grid gap-5 p-6 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (open) apply();
          }}
        >
          <fieldset className="grid gap-1">
            <legend className="mb-2 text-sm font-medium">{t("shown", { count: shown.length, max: MAX_COLUMNS })}</legend>
            <ul className="grid gap-1">
              {order.map((key, i) => {
                const label = fieldLabel(byKey.get(key)!);
                const on = shown.includes(key);
                return (
                  <li key={key} className="flex min-w-0 items-center gap-1 rounded-md px-1 hover:bg-accent/70">
                    <label htmlFor={`${id}-${key}`} className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm max-md:min-h-11">
                      <input
                        id={`${id}-${key}`}
                        type="checkbox"
                        checked={on}
                        disabled={!on && shown.length >= MAX_COLUMNS}
                        onChange={(e) => setShown((list) => (e.target.checked ? [...list, key] : list.filter((k) => k !== key)))}
                        className="size-4 accent-[var(--brand-ink)]"
                      />
                      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                    </label>
                    <Button type="button" variant="ghost" size="icon-sm" className="max-md:size-11" disabled={i === 0} aria-label={t("moveUp", { label })} onClick={() => move(key, -1)}>
                      <ArrowUp aria-hidden="true" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon-sm" className="max-md:size-11" disabled={i === order.length - 1} aria-label={t("moveDown", { label })} onClick={() => move(key, 1)}>
                      <ArrowDown aria-hidden="true" />
                    </Button>
                  </li>
                );
              })}
            </ul>
          </fieldset>
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,9rem)] gap-3">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-sort`}>{t("sortBy")}</Label>
              <NativeSelect id={`${id}-sort`} value={sortField} onChange={(e) => setSortField(e.target.value)} className="w-full max-md:h-11">
                <option value="">{t("defaultOrder")}</option>
                {fields
                  .filter((f) => f.sort)
                  .map((f) => (
                    <option key={f.key} value={f.key}>
                      {fieldLabel(f)}
                    </option>
                  ))}
              </NativeSelect>
            </div>
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${id}-dir`}>{t("direction")}</Label>
              <NativeSelect id={`${id}-dir`} value={dir} disabled={!sortField} onChange={(e) => setDir(e.target.value === "desc" ? "desc" : "asc")} className="w-full max-md:h-11">
                <option value="asc">{t("asc")}</option>
                <option value="desc">{t("desc")}</option>
              </NativeSelect>
            </div>
          </div>
          <SheetFooter className="flex-row justify-end p-0">
            <Button type="submit" className="max-md:h-11">
              {t("apply")}
            </Button>
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  );
}
