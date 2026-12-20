import { cn } from "cn";
import { ArrowDown, ArrowUp, Check } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import { CrmField } from "@/components/crm-field";
import { type Extra, inlineKit } from "@/components/inline-details";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { type InlineType, unitForColumn } from "@/lib/inline-edit";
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
  edit,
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
  /**
   * 016: editable cells (FR-002): the columns whose unit `unitForColumn` names, as inline fields; `countId` takes focus
   * when a save moves the row out of the view; `extra` adds a row's picker data (current names, the deal's company).
   */
  edit?: { type: InlineType; countId: string; extra?: (row: R, unit: string) => Extra };
}) {
  const [t, format, kit] = await Promise.all([getTranslations(), getFormatter(), edit && inlineKit(edit.type)]);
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

  // Website, email and phone values link (SR-008: only http(s) websites); 016's pencil edits them.
  const link = (type: string, v: string): ReactNode => {
    switch (type) {
      case "url":
        return /^https?:\/\//i.test(v) ? (
          <a href={v} target="_blank" rel="noopener noreferrer" className="text-brand-ink underline-offset-4 hover:underline">
            {v.replace(/^https?:\/\//i, "")}
          </a>
        ) : (
          v
        );
      case "email":
        return (
          <a href={`mailto:${v}`} className="text-brand-ink underline-offset-4 hover:underline">
            {v}
          </a>
        );
      case "phone":
        return (
          <a href={`tel:${v.replace(/[^\d+]/g, "")}`} className="underline-offset-4 hover:underline">
            {v}
          </a>
        );
      default:
        return v;
    }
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
      case "email":
      case "phone":
        return link(f.type, String(v));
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
    if (f.type === "url" || f.type === "email" || f.type === "phone") return link(f.type, String(v));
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
          <TableRow key={row.id} className="group/row">
            <TableCell className={STICKY}>
              <div className="max-w-[min(18rem,calc(100cqw-3rem))] min-w-0">{name(row)}</div>
            </TableCell>
            {shown.map((f) => {
              const content = f.key.startsWith("cf:") ? custom(f, row) : (cells[f.key] ?? ((r: R) => builtIn(f, r)))(row);
              const unit = edit && kit && unitForColumn(edit.type, f.key, kit.fields);
              // Lost reason only while the deal is in a lost stage (the unit's condition).
              const props = unit && (unit !== "lostReason" || row.stageKind === "lost") ? kit.props(row, unit, content, { variant: "cell", editHref: `${path}/${row.id}/edit`, focusFallback: edit.countId, ...edit.extra?.(row, unit) }) : null;
              return (
                <TableCell key={f.key} className={cn("text-text-secondary", NUMERIC.includes(f.type) && "text-right tabular-nums")}>
                  {props ? <CrmField key={`${edit!.type}:${row.id}:${unit}`} {...props} /> : <span className={CELL}>{content}</span>}
                </TableCell>
              );
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
