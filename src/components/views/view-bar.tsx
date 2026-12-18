"use client";

import { ChevronDown, Ellipsis, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";
import { deleteViewAction, duplicateViewAction, saveViewAction, setDefaultViewAction, undoDeleteViewAction, updateViewAction } from "@/app/(app)/views/actions";
import { Field } from "@/components/field";
import { useToast } from "@/components/toast";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ColumnsSheet } from "@/components/views/columns-sheet";
import { FilterSheet, type FilterSheetProps, SHEET_CLASS, useChoiceLabel, useFieldLabel, useSheetSide } from "@/components/views/filter-sheet";
import { encodeFilters, type Filter, listHref, type MoneyValue, NO_VALUE, sameJson, type ViewConfig } from "@/lib/views/config";
import type { Notice } from "@/lib/views/resolve";

export type ViewItem = { id: string; name: string; shared: boolean; mine: boolean; isDefault: boolean; updatedAt: string; updatedByName: string | null };

type Props = Omit<FilterSheetProps, "filters" | "baseFilters"> & {
  views: ViewItem[];
  active: ViewItem | null;
  modified: boolean;
  notices: Notice[];
  effective: ViewConfig;
  base: ViewConfig;
  /** False on the deals board: its columns are stages (FR-015). */
  columns?: boolean;
};

type NameMode = { kind: "create" } | { kind: "rename"; view: ViewItem };

/**
 * The view picker and its actions (US2–US4): built-in view, my views, shared views; Modified with Save / Save as new /
 * Reset; Rename, Share / Make personal (owner), My default, Duplicate, Delete with Undo; Filters and Columns; the active
 * conditions as removable chips; notices about the view or the link.
 */
export function ViewBar(props: Props) {
  const { entity, path, query, views, active, modified, notices, effective, base, fields, labels, choices } = props;
  const t = useTranslations();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const side = useSheetSide();
  const fieldLabel = useFieldLabel(entity);
  const choiceLabel = useChoiceLabel(labels, choices);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [naming, setNaming] = useState<NameMode | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [pending, startTransition] = useTransition();
  // Search, layout and board pipeline survive a change of view; the overrides do not.
  const keep = Object.fromEntries(Object.entries(query).filter(([k]) => ["q", "layout", "pipeline"].includes(k)));
  const go = (view: string | null) => router.push(listHref(path, keep, { view }));
  const fail = (error: string) => toast({ variant: "error", title: t(`errors.${error}`) });
  const title = active ? active.name : t(`views.builtIn.${entity}`);
  const byKey = new Map(fields.map((f) => [f.key, f]));

  const save = () =>
    startTransition(async () => {
      const result = await updateViewAction({ entity, id: active!.id, updatedAt: active!.updatedAt, config: effective });
      if (!result.ok) return fail(result.error);
      toast({ title: t("views.saved", { name: active!.name }) });
      go(active!.id);
    });
  const patch = (change: { shared?: boolean }, done: string) =>
    startTransition(async () => {
      const result = await updateViewAction({ entity, id: active!.id, updatedAt: active!.updatedAt, ...change });
      if (!result.ok) return fail(result.error);
      toast({ title: t(done, { name: active!.name }) });
    });
  const setDefault = (on: boolean) =>
    startTransition(async () => {
      const result = await setDefaultViewAction({ entity, id: on ? active!.id : null });
      if (!result.ok) return fail(result.error);
      toast({ title: t(on ? "views.manage.defaultSet" : "views.manage.defaultRemoved", { name: active!.name }) });
    });
  const duplicate = () =>
    startTransition(async () => {
      const result = await duplicateViewAction({ entity, id: active!.id, name: t("views.manage.copyName", { name: active!.name }).slice(0, 100) });
      if (!result.ok) return fail(result.error);
      toast({ title: t("views.manage.duplicated", { name: active!.name }) });
      go(result.id);
    });
  const remove = () =>
    startTransition(async () => {
      const view = active!;
      const result = await deleteViewAction({ entity, id: view.id });
      setDeleting(false);
      if (!result.ok) return fail(result.error);
      go(null);
      toast({
        title: t("views.manage.deleted", { name: view.name }),
        undo: async () => {
          const back = await undoDeleteViewAction(result.token);
          if (!back.ok) return fail(back.error);
          go(view.id);
        },
      });
    });

  const describe = (f: Filter) => {
    const field = byKey.get(f.field)!;
    const day = (v: string) => {
      const m = /^today(?:([+-])(\d+))?$/.exec(v);
      if (!m) return format.dateTime(new Date(`${v}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
      return !m[2] ? t("views.dates.today") : t(m[1] === "+" ? "views.dates.inDays" : "views.dates.agoDays", { count: Number(m[2]) });
    };
    const one = (v: unknown): string => {
      if (field.type === "money") return format.number(Number(v) / 100, { style: "currency", currency: (f.value as MoneyValue).currency });
      if (field.type === "number") return format.number(Number(v));
      if (field.type === "date" || field.type === "timestamp") return day(String(v));
      return String(v);
    };
    let value = "";
    if (NO_VALUE.includes(f.op)) value = "";
    else if (Array.isArray(f.value) && f.op !== "between") value = f.value.map((v) => choiceLabel(String(v), field)).join(", ");
    else {
      const raw = field.type === "money" ? (f.value as MoneyValue).minor : f.value;
      value = Array.isArray(raw) ? t("views.range", { from: one(raw[0]), to: one(raw[1]) }) : one(raw);
    }
    return [fieldLabel(field), t(`views.ops.${f.op}`), value].filter(Boolean).join(" ");
  };
  const without = (i: number) => {
    const rest = effective.filters.filter((_, j) => j !== i);
    return listHref(path, query, { f: sameJson(rest, base.filters) ? null : encodeFilters(rest) });
  };

  const personal = views.filter((v) => !v.shared);
  const shared = views.filter((v) => v.shared);
  const match = (v: ViewItem) => v.name.toLowerCase().includes(search.trim().toLowerCase());
  const item = (v: ViewItem | null) => {
    const current = v ? active?.id === v.id : !active;
    return (
      <li key={v?.id ?? "all"}>
        <Link
          href={listHref(path, keep, { view: v ? v.id : "all" })}
          aria-current={current ? "page" : undefined}
          onClick={() => setPickerOpen(false)}
          className="grid min-h-11 gap-0.5 rounded-md px-3 py-2 text-sm hover:bg-accent aria-[current=page]:bg-accent aria-[current=page]:shadow-[inset_2px_0_0_var(--brand-ink)]"
        >
          <span className="flex min-w-0 items-center gap-2 font-medium">
            <span className="min-w-0 [overflow-wrap:anywhere]">{v ? v.name : t(`views.builtIn.${entity}`)}</span>
            {v?.isDefault && <Badge variant="info">{t("views.picker.default")}</Badge>}
          </span>
          {v?.shared && v.updatedByName && (
            <span className="text-xs text-muted-foreground">{t("views.picker.updatedBy", { name: v.updatedByName, date: format.dateTime(new Date(v.updatedAt), { dateStyle: "medium" }) })}</span>
          )}
        </Link>
      </li>
    );
  };
  const group = (label: string, list: ViewItem[]) =>
    list.some(match) && (
      <section aria-label={label} className="grid gap-1">
        <h3 className="px-3 text-xs font-medium text-muted-foreground">{label}</h3>
        <ul className="grid gap-0.5">{list.filter(match).map(item)}</ul>
      </section>
    );

  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Sheet
          open={pickerOpen}
          onOpenChange={(next) => {
            if (next) setSearch("");
            setPickerOpen(next);
          }}
        >
          <SheetTrigger asChild>
            <Button type="button" variant="outline" className="max-w-full min-w-0 max-md:h-11">
              <span className="sr-only">{t("views.picker.label")} </span>
              <span className="min-w-0 truncate">{title}</span>
              {modified && <Badge variant="warning">{t("views.modified")}</Badge>}
              <ChevronDown aria-hidden="true" />
            </Button>
          </SheetTrigger>
          <SheetContent side={side} className={SHEET_CLASS}>
            <SheetHeader className="p-6 pb-2">
              <SheetTitle>{t("views.picker.title")}</SheetTitle>
              <SheetDescription>{t("views.picker.intro")}</SheetDescription>
            </SheetHeader>
            <nav aria-label={t("views.picker.title")} className="grid gap-4 p-6 pt-2">
              {views.length > 10 && <Input type="search" aria-label={t("views.picker.search")} value={search} onChange={(e) => setSearch(e.target.value)} className="max-md:h-11" />}
              <ul className="grid">{item(null)}</ul>
              {group(t("views.picker.mine"), personal)}
              {group(t("views.picker.shared"), shared)}
            </nav>
          </SheetContent>
        </Sheet>
        {active && modified && (
          <Button type="button" className="max-md:h-11" pending={pending} onClick={save}>
            {t("views.save")}
          </Button>
        )}
        {(modified || !active) && (
          <Button type="button" variant={active ? "secondary" : "ghost"} className="max-md:h-11" onClick={() => setNaming({ kind: "create" })}>
            {active ? t("views.saveAsNew") : t("views.saveAs")}
          </Button>
        )}
        {modified && (
          <Button asChild variant="ghost" className="max-md:h-11">
            <Link href={listHref(path, query, { f: null, sort: null, cols: null })}>{t("views.reset")}</Link>
          </Button>
        )}
        {active && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="max-md:size-11" aria-label={t("views.manage.label", { name: active.name })}>
                <Ellipsis aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => setNaming({ kind: "rename", view: active })}>{t("views.manage.rename")}</DropdownMenuItem>
              {!active.shared && <DropdownMenuItem onSelect={() => patch({ shared: true }, "views.manage.sharedDone")}>{t("views.manage.share")}</DropdownMenuItem>}
              {active.shared && active.mine && <DropdownMenuItem onSelect={() => patch({ shared: false }, "views.manage.personalDone")}>{t("views.manage.unshare")}</DropdownMenuItem>}
              <DropdownMenuItem onSelect={() => setDefault(!active.isDefault)}>{t(active.isDefault ? "views.manage.removeDefault" : "views.manage.setDefault")}</DropdownMenuItem>
              <DropdownMenuItem onSelect={duplicate}>{t("views.manage.duplicate")}</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                {t("views.manage.delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="flex flex-wrap gap-2 @xl/main:ml-auto">
          <FilterSheet {...props} filters={effective.filters} baseFilters={base.filters} />
          {props.columns !== false && <ColumnsSheet entity={entity} path={path} query={query} fields={fields} columns={effective.columns} sort={effective.sort} baseColumns={base.columns} baseSort={base.sort} />}
        </div>
      </div>
      {effective.filters.length > 0 && (
        <ul aria-label={t("views.chips")} className="flex min-w-0 flex-wrap gap-2">
          {effective.filters.map((f, i) => {
            const text = describe(f);
            return (
              <li key={`${f.field}-${i}`} className="flex max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-muted py-0.5 pr-0.5 pl-3 text-xs">
                <span className="min-w-0 [overflow-wrap:anywhere]">{text}</span>
                <Link href={without(i)} aria-label={t("views.removeChip", { filter: text })} className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground max-md:size-11">
                  <X aria-hidden="true" className="size-3.5" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {notices.length > 0 && (
        <div role="status" className="grid gap-1 text-sm text-warning">
          {notices.map((n) => (
            <p key={n.code}>{t(`views.notices.${n.code}`, { count: n.count })}</p>
          ))}
        </div>
      )}
      <NameSheet entity={entity} mode={naming} onClose={() => setNaming(null)} config={effective} onSaved={(id) => go(id)} />
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("views.manage.deleteTitle", { name: active?.name ?? "" })}</AlertDialogTitle>
            <AlertDialogDescription>{t(active?.shared ? "views.manage.deleteShared" : "views.manage.deletePersonal")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={pending}
              onClick={(e) => {
                e.preventDefault();
                if (deleting) remove();
              }}
            >
              {t("views.manage.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Save as view / Save as new (name + Only me / Whole team) and Rename. */
function NameSheet({ entity, mode, onClose, config, onSaved }: { entity: Props["entity"]; mode: NameMode | null; onClose: () => void; config: ViewConfig; onSaved: (id: string) => void }) {
  const t = useTranslations();
  const toast = useToast();
  const side = useSheetSide();
  const id = useId();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [shown, setShown] = useState<NameMode | null>(null);
  // Fields reset each time the sheet opens for a (new) purpose.
  if (mode !== shown) {
    setShown(mode);
    if (mode) {
      setName(mode.kind === "rename" ? mode.view.name : "");
      setShared(false);
      setError(null);
    }
  }
  const submit = () =>
    startTransition(async () => {
      const result =
        mode!.kind === "rename"
          ? await updateViewAction({ entity, id: mode!.view.id, updatedAt: mode!.view.updatedAt, name })
          : await saveViewAction({ entity, name, shared, config });
      if (!result.ok) {
        setError(result.error === "view_invalid" && !name.trim() ? "view_name_required" : result.error);
        return document.getElementById(`${id}-name`)?.focus();
      }
      onClose();
      toast({ title: t(mode!.kind === "rename" ? "views.manage.renamed" : "views.created", { name: name.trim() }) });
      if ("id" in result) onSaved(result.id);
    });
  return (
    <Sheet open={mode !== null} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side={side} className={SHEET_CLASS}>
        <SheetHeader className="p-6 pb-2">
          <SheetTitle>{mode?.kind === "rename" ? t("views.manage.renameTitle", { name: mode.view.name }) : t("views.saveTitle")}</SheetTitle>
          <SheetDescription>{t("views.saveIntro")}</SheetDescription>
        </SheetHeader>
        <form
          noValidate
          className="grid gap-5 p-6 pt-4"
          onSubmit={(e) => {
            e.preventDefault();
            // A closing sheet must not take a second submit with the same values.
            if (mode && !pending) submit();
          }}
        >
          <Field id={`${id}-name`} label={t("views.name")} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required autoComplete="off" error={error ? t(`errors.${error}`) : undefined} className="max-md:h-11" />
          {mode?.kind === "create" && (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">{t("views.visibility")}</legend>
              {[false, true].map((value) => (
                <label key={String(value)} htmlFor={`${id}-${value}`} className="flex min-h-9 cursor-pointer items-start gap-2 text-sm max-md:min-h-11">
                  <input id={`${id}-${value}`} type="radio" name="shared" checked={shared === value} onChange={() => setShared(value)} className="mt-0.5 size-4 accent-[var(--brand-ink)]" />
                  <span className="grid gap-0.5">
                    <span className="font-medium">{t(value ? "views.team" : "views.onlyMe")}</span>
                    <span className="text-xs text-muted-foreground">{t(value ? "views.teamHelp" : "views.onlyMeHelp")}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="flex justify-end">
            <Button type="submit" className="max-md:h-11" pending={pending}>
              {mode?.kind === "rename" ? t("views.manage.renameSave") : t("views.saveSubmit")}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
