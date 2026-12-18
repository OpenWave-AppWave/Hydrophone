import { cn } from "cn";
import { ArrowDown, ArrowUp, Check } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { encodeSort, type FieldMeta, listHref, sameJson, type Sort, type ViewEntity } from "@/lib/views/config";

type Row = { id: string; custom: Record<string, unknown> } & Record<string, unknown>;

const NUMERIC = ["number", "money"];
// The name column stays in view while a wide table scrolls sideways; capped so it fits a 320 px phone.
const STICKY = "sticky left-0 z-[1] bg-dense-solid shadow-[inset_-1px_0_0_var(--border)] @3xl:static @3xl:shadow-none";
export const CELL = "block max-w-56 truncate";

/**
 * A list's table (FR-005): the name column first (sticky while the table scrolls sideways), then the view's columns in
 * order. Headers sort (`aria-sort`, toggling ascending/descending). Built-in cells come from the page's `cells`; custom
 * values render by type, links only for http(s) (SR-008).
 */
export async function ViewTable<R extends Row>({
  entity,
  path,
  query,
  fields,
  columns,
  sort,
  baseSort,
  rows,
  name,
  cells,
}: {
  entity: ViewEntity;
  path: string;
  query: Record<string, string>;
  fields: FieldMeta[];
  columns: string[];
  sort: Sort[];
  baseSort: Sort[];
  rows: R[];
  name: (row: R) => ReactNode;
  cells: Partial<Record<string, (row: R) => ReactNode>>;
}) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const first = fields.find((f) => f.first)!;
  const shown = columns.map((c) => byKey.get(c)).filter((f): f is FieldMeta => Boolean(f));
  const label = (f: FieldMeta) => f.label ?? t(`views.fields.${entity}.${f.key}`);

  const header = (f: FieldMeta, className?: string) => {
    const dir = sort[0]?.field === f.key ? sort[0].dir : undefined;
    const text = label(f);
    if (!f.sort) return <TableHead key={f.key} className={className}>{text}</TableHead>;
    const next: Sort[] = [{ field: f.key, dir: dir === "asc" ? "desc" : "asc" }];
    const Arrow = dir === "asc" ? ArrowUp : ArrowDown;
    return (
      <TableHead key={f.key} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : undefined} className={className}>
        <Link
          href={listHref(path, query, { sort: sameJson(next, baseSort) ? null : encodeSort(next) })}
          aria-label={t(dir === "asc" ? "views.sortDesc" : "views.sortAsc", { label: text })}
          className={cn("inline-flex items-center gap-1 rounded-sm hover:text-foreground max-md:min-h-11", NUMERIC.includes(f.type) && "flex-row-reverse", dir && "text-foreground")}
        >
          {text}
          <Arrow aria-hidden="true" className={cn("size-3.5", !dir && "opacity-0")} />
        </Link>
      </TableHead>
    );
  };

  const custom = (f: FieldMeta, row: R): ReactNode => {
    const v = row.custom[f.key.slice(3)];
    if (v === undefined || v === null) return null;
    switch (f.type) {
      case "number":
        return format.number(Number(v));
      case "money": {
        const money = v as { minor: number; currency: string };
        return format.number(money.minor / 100, { style: "currency", currency: money.currency });
      }
      case "date":
        return <time dateTime={String(v)}>{format.dateTime(new Date(`${v}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}</time>;
      case "select":
        return f.options?.find((o) => o.id === v)?.label;
      case "multi_select":
        return (
          <span className="flex gap-1">
            {[v]
              .flat()
              .map((id) => f.options?.find((o) => o.id === id))
              .filter(Boolean)
              .map((o) => (
                <Badge key={o!.id} variant="secondary">
                  {o!.label}
                </Badge>
              ))}
          </span>
        );
      case "checkbox":
        return (
          <span className="inline-flex items-center gap-1">
            <Check aria-hidden="true" className="size-4 text-success" />
            <span className="sr-only">{t("views.cells.checked")}</span>
          </span>
        );
      case "url":
        return /^https?:\/\//i.test(String(v)) ? (
          <a href={String(v)} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline-offset-4 hover:underline">
            {String(v).replace(/^https?:\/\//i, "")}
          </a>
        ) : (
          String(v)
        );
      case "email":
        return (
          <a href={`mailto:${v}`} className="text-brand-ink underline-offset-4 hover:underline">
            {String(v)}
          </a>
        );
      case "phone":
        return (
          <a href={`tel:${String(v).replace(/[^\d+]/g, "")}`} className="underline-offset-4 hover:underline">
            {String(v)}
          </a>
        );
      default:
        return String(v);
    }
  };

  const builtIn = (f: FieldMeta, row: R): ReactNode => {
    const v = row[f.key];
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return <time dateTime={v.toISOString()}>{format.dateTime(v, { dateStyle: "medium" })}</time>;
    if (f.type === "date") return <time dateTime={String(v)}>{format.dateTime(new Date(`${v}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}</time>;
    if (f.type === "number") return format.number(Number(v));
    return String(v);
  };

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {header(first, cn(STICKY, "z-[2]"))}
          {shown.map((f) => header(f, cn(NUMERIC.includes(f.type) && "text-right")))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell className={STICKY}>
              <div className="max-w-[min(18rem,calc(100cqw-3rem))] min-w-0">{name(row)}</div>
            </TableCell>
            {shown.map((f) => (
              <TableCell key={f.key} className={cn("text-text-secondary", NUMERIC.includes(f.type) && "text-right tabular-nums")}>
                <span className={CELL}>{f.key.startsWith("cf:") ? custom(f, row) : (cells[f.key] ?? ((r: R) => builtIn(f, r)))(row)}</span>
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
