"use client";

import { cn } from "cn";
import { Pencil } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { type ComponentType, type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import { DateField } from "@/components/date-field";
import { parseValue } from "@/components/date-parse";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

/**
 * One field unit edited in place (DESIGN.md "Inline field"): Enter or leaving the editor saves, Escape cancels; the new
 * value shows at once and rolls back on failure with the error under the field; success is a toast with Undo; a
 * conflict keeps the editor open with the current value. Saving, Undo and the record picker come in through props, so
 * the component knows no app action.
 */
export type InlineKind = "text" | "multiline" | "email" | "phone" | "url" | "number" | "date" | "due" | "money" | "select" | "multi" | "checkbox" | "member" | "record";
type Values = Record<string, string>;
export type InlineSaveAnswer =
  | { ok: true; values: Values; undo: string | null }
  | { ok: false; error: "stale"; current: { values: Values; text: string } }
  | { ok: false; error: string; key?: string; existing?: { id: string; name: string } };
export type InlineUndoAnswer = { ok: true; values: Values } | { ok: false; error: string };
export type InlineOption = { value: string; label: string };
/** The record picker of a `record` unit: it gets the unit's values and answers with new ones and their label; `data` is the caller's. */
export type InlinePickerProps = { id: string; label: string; values: Values; onChange: (values: Values, label: string) => void; invalid: boolean; describedBy?: string; data?: Record<string, string | undefined> };

type Problem = { code: string; existing?: { id: string; name: string } } | { conflict: string };

const INPUT: Partial<Record<InlineKind, { type: string; inputMode?: "email" | "tel" | "url" | "decimal" }>> = {
  text: { type: "text" },
  email: { type: "email", inputMode: "email" },
  phone: { type: "tel", inputMode: "tel" },
  url: { type: "url", inputMode: "url" },
  number: { type: "text", inputMode: "decimal" },
};
const TOUCH = "max-md:min-h-11 max-md:min-w-11";
const same = (a: Values, b: Values) => Object.keys(b).every((k) => (a[k] ?? "") === (b[k] ?? ""));

export function InlineField({
  label,
  kind,
  loaded,
  display,
  empty,
  link,
  options = [],
  currencies = [],
  emptyChoice,
  keyLabels,
  max,
  decimal = ".",
  variant = "detail",
  save,
  undo,
  picker: Picker,
  pickerData,
  editHref,
  existingHref,
  focusFallback,
}: {
  label: string;
  kind: InlineKind;
  /** The unit's stored values as the Edit form holds them (canonical: `.` decimals). */
  loaded: Values;
  /** The value as the page shows it (server-rendered). */
  display: ReactNode;
  empty: boolean;
  /** The value is a link: it keeps working and a separate pencil opens the editor. */
  link?: boolean;
  /** select, multi, member: the choices; record: the current one's label as the first. */
  options?: InlineOption[];
  currencies?: readonly string[];
  /** The empty choice of a select (or member) that may be empty. */
  emptyChoice?: string;
  /** Labels of the inputs of a two-input text unit (first and last name). */
  keyLabels?: Record<string, string>;
  max?: number;
  decimal?: string;
  variant?: "detail" | "cell";
  save: (loaded: Values, value: Values) => Promise<InlineSaveAnswer>;
  undo: (token: string) => Promise<InlineUndoAnswer>;
  picker?: ComponentType<InlinePickerProps>;
  pickerData?: Record<string, string | undefined>;
  /** `record_invalid` links here. */
  editHref?: string;
  /** `email_taken` links to the existing record. */
  existingHref?: (id: string) => string;
  /** Takes focus when a refresh removes this field (a filtered list row). */
  focusFallback?: string;
}) {
  const t = useTranslations();
  const lang = useLocale() === "en" ? "en" : "pl";
  const toast = useToast();
  const id = useId();
  const keys = Object.keys(loaded);
  const [base, setBase] = useState(loaded);
  const [prev, setPrev] = useState(loaded);
  // A refresh brings newer stored values: they become the loaded value.
  if (!same(prev, loaded) || !same(loaded, prev)) {
    setPrev(loaded);
    setBase(loaded);
  }
  // The value the open editor's draft was made from: it is what a save replaces, also when a refresh brought a newer one.
  const from = useRef(base);
  // The tab's last save of this field: a save queued behind it replaces what that one stored.
  const last = useRef<{ from: Values; to: Values } | null>(null);
  const conflict = useRef(false);
  // Numbers and amounts show the locale's decimal sign; the server takes either.
  const decimalKind = kind === "number" || kind === "money";
  const local = (v: Values) => (decimalKind ? { ...v, [keys[0]]: v[keys[0]].replace(".", decimal) } : v);
  const [open, setOpen] = useState(false);
  // A reopened editor leaves the focus where the member is now.
  const [quiet, setQuiet] = useState(false);
  const [draft, setDraft] = useState<Values>(() => local(loaded));
  const [problem, setProblem] = useState<Problem | null>(null);
  const [shown, setShown] = useOptimistic<string | null>(null);
  const [pending, startTransition] = useTransition();
  const editing = useRef(false);
  const hadFocus = useRef(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const trigger = useRef<HTMLElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // Focus inside the field that lost its element (the editor closed on Enter or Escape, the value turned from "Add…" into
  // a link) goes back to the trigger; a click or Tab elsewhere cleared `hadFocus`, so it never pulls focus back.
  useEffect(() => {
    if (!open && hadFocus.current && (!document.activeElement || document.activeElement === document.body)) trigger.current?.focus();
  });
  // A refresh that removes the field (a list row leaving its filter) hands focus to the list's heading.
  useEffect(() => {
    if (!focusFallback) return;
    return () => {
      if (hadFocus.current) setTimeout(() => (document.activeElement === document.body || !document.activeElement) && document.getElementById(focusFallback)?.focus(), 0);
    };
  }, [focusFallback]);

  const errorId = `${id}-error`;
  const valueId = `${id}-value`;
  const errorText = (code: string) => (t.has(`errors.${code}`) ? t(`errors.${code}`, { max: max ?? "" }) : t("errors.generic"));
  const optionLabel = (value: string) => options.find((o) => o.value === value)?.label ?? value;

  const textOf = (v: Values) => {
    const k = keys[0];
    if (kind === "select" || kind === "member" || kind === "record") return v[k] ? (options.find((o) => o.value === v[k])?.label ?? "") : (emptyChoice ?? "");
    if (kind === "multi") return v[k] ? v[k].split(",").map(optionLabel).join(", ") : "";
    if (kind === "checkbox") return "";
    return keys.map((key) => v[key]).filter(Boolean).join(" ");
  };

  const begin = () => {
    from.current = base;
    conflict.current = false;
    setQuiet(false);
    setDraft(local(base));
    setProblem(null);
    editing.current = true;
    setOpen(true);
  };
  const cancel = () => {
    editing.current = false;
    conflict.current = false;
    setProblem(null);
    setOpen(false);
  };

  /** Saves in order with the tab's other saves of this field; `reopen`: the editor comes back on failure. */
  const send = (value: Values, optimistic: string, reopen: boolean) => {
    const made = from.current;
    startTransition(async () => {
      setShown(optimistic);
      const before = queue.current;
      const turn = Promise.withResolvers<void>();
      queue.current = turn.promise;
      await before;
      try {
        let answer: InlineSaveAnswer;
        try {
          answer = await save(last.current?.from === made ? last.current.to : made, value);
        } catch {
          answer = { ok: false, error: "generic" };
        }
        if (answer.ok) {
          setProblem(null);
          setBase(answer.values);
          last.current = { from: made, to: answer.values };
          const token = answer.undo;
          if (token) toast({ title: t("inline.saved", { field: label }), undo: () => runUndo(token) });
          return;
        }
        if (answer.error === "not_found") return toast({ variant: "error", title: t("errors.not_found") });
        if (answer.error === "stale" && "current" in answer) {
          setBase(answer.current.values);
          from.current = answer.current.values;
          conflict.current = true;
          setProblem({ conflict: answer.current.text });
        } else setProblem({ code: answer.error, existing: "existing" in answer ? answer.existing : undefined });
        if (!reopen) return;
        // The editor reopens with what the member typed, without taking the focus from where they are now.
        const at = document.activeElement;
        setQuiet(Boolean(at && at !== document.body && !root.current?.contains(at)));
        setDraft(value);
        editing.current = true;
        setOpen(true);
      } finally {
        turn.resolve();
      }
    });
  };

  const commit = (value: Values, focusBack: boolean, pickedLabel?: string) => {
    editing.current = false;
    const normal = Object.fromEntries(keys.map((k) => [k, (value[k] ?? "").trim()]));
    const canonical = decimalKind ? { ...normal, [keys[0]]: normal[keys[0]].replace(",", ".") } : normal;
    // Leaving the editor by a click or Tab keeps focus where the member put it.
    if (!focusBack) hadFocus.current = false;
    setOpen(false);
    // FR-009: nothing changed, nothing sent.
    if (same(canonical, from.current) && same(from.current, canonical)) return setProblem(null);
    conflict.current = false;
    send(value, pickedLabel ?? (textOf(normal) || t("inline.empty")), true);
  };

  const runUndo = (token: string) =>
    startTransition(async () => {
      let answer: InlineUndoAnswer;
      try {
        answer = await undo(token);
      } catch {
        answer = { ok: false, error: "generic" };
      }
      if (answer.ok) {
        setBase(answer.values);
        toast({ title: t("inline.undone", { field: label }) });
        trigger.current?.focus();
      } else {
        const code = answer.error;
        toast({ variant: "error", title: code === "changed" ? t("inline.undoChanged") : code === "invalid" || code === "expired" ? t("inline.undoExpired") : errorText(code) });
      }
    });

  // A Select's list and a DateField's calendar live in a portal: their keys and focus belong to them, not to the editor.
  const inList = (el: EventTarget | null) => el instanceof Element && el.closest('[data-slot="select-content"], [data-slot="popover-content"]') !== null;
  // The editor's first control (a Select's button, a DateField's text) takes the focus when it opens (stable, so it runs once per mount).
  const focusFirst = useCallback((el: HTMLElement | null) => {
    if (el && !quiet) el.querySelector<HTMLElement>('input:not([type="hidden"]), button')?.focus();
  }, [quiet]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.defaultPrevented || inList(e.target)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      // After a conflict, Escape keeps the colleague's value: the base is already theirs.
      cancel();
    } else if (e.key === "Enter" && !(e.shiftKey && kind === "multiline") && !(e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
      commit(draft, true);
    }
  };
  // Enter on the money editor's closed currency Select saves, as on every field of the editor (Radix would open the
  // list); runs in the capture phase, before Radix's own handler, which then sees the default prevented.
  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    // Enter in a DateField saves what it reads; DateField would only read it (and keep Enter to itself). Unreadable text
    // goes on to DateField, which shows why.
    const dateKey = e.key === "Enter" && !e.nativeEvent.isComposing && el instanceof HTMLInputElement && keys.find((k) => el.id === `${id}-${k}`);
    if ((kind === "date" || kind === "due") && dateKey) {
      const read = parseValue(el.value, dateKey === "dueTime" ? "time" : "date", lang, new Date());
      if (read === null) return;
      e.preventDefault();
      e.stopPropagation();
      commit({ ...draft, [dateKey]: read, ...(dateKey === "dueDate" && !read && { dueTime: "" }) }, true);
      return;
    }
    if (kind !== "money" || e.key !== "Enter" || el.dataset.slot !== "select-trigger" || el.getAttribute("aria-expanded") === "true") return;
    e.preventDefault();
    commit(draft, true);
  };
  const onBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!editing.current || root.current?.contains(e.relatedTarget as Node | null) || inList(e.relatedTarget)) return;
    // The other value was just shown: replacing it takes Enter, not a click elsewhere.
    if (conflict.current) return;
    commit(draft, false);
  };

  const set = (k: string, v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const message = problem && ("conflict" in problem ? t("inline.conflict", { value: problem.conflict }) : errorText(problem.code));
  const describedBy = problem ? errorId : undefined;
  const invalid = Boolean(problem && !("conflict" in problem));
  const control = cn(TOUCH, variant === "cell" && "min-w-48");
  const common = { "aria-invalid": invalid || undefined, "aria-describedby": describedBy, enterKeyHint: "done" as const, autoComplete: "off", className: control };

  const editor = () => {
    const k = keys[0];
    switch (kind) {
      case "date":
        return (
          <div ref={focusFirst} className="contents">
            <DateField id={`${id}-${k}`} name="" label={label} hideLabel invalid={invalid} describedBy={describedBy} value={draft[k]} onValueChange={(v) => set(k, v)} className="w-40" />
          </div>
        );
      case "multiline":
        return <textarea autoFocus={!quiet} aria-label={label} value={draft[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} {...common} className={cn("min-h-20 w-full rounded-md border border-input bg-field px-3 py-2 text-base outline-none [field-sizing:content] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive md:text-sm", control)} />;
      case "due":
        return (
          <div ref={focusFirst} className="flex flex-wrap gap-2">
            <DateField id={`${id}-dueDate`} name="" label={keyLabels?.dueDate ?? label} hideLabel invalid={invalid} describedBy={describedBy} value={draft.dueDate} onValueChange={(v) => setDraft((d) => ({ ...d, dueDate: v, dueTime: v ? d.dueTime : "" }))} className="w-40" />
            <DateField id={`${id}-dueTime`} name="" mode="time" label={keyLabels?.dueTime ?? label} hideLabel invalid={invalid} describedBy={describedBy} value={draft.dueTime} onValueChange={(v) => set("dueTime", v)} className="w-28" />
          </div>
        );
      case "money":
        return (
          <div className="flex gap-2">
            <Input autoFocus={!quiet} type="text" inputMode="decimal" aria-label={label} value={draft[k]} onChange={(e) => set(k, e.target.value)} {...common} className={cn("min-w-0 flex-1 tabular-nums", control)} />
            <Select aria-label={keyLabels?.[keys[1]] ?? label} value={draft[keys[1]]} onValueChange={(v) => set(keys[1], v)} options={currencies.map((c) => ({ value: c, label: c }))} className={cn("w-24", TOUCH)} />
          </div>
        );
      case "select":
      case "member":
        return (
          <div ref={focusFirst} className="contents">
            <Select
              aria-label={label}
              value={draft[k]}
              onValueChange={(v) => commit({ [k]: v }, true)}
              invalid={invalid}
              aria-describedby={describedBy}
              options={[...(emptyChoice !== undefined ? [{ value: "", label: emptyChoice }] : []), ...options.map((o) => ({ value: o.value, label: o.label }))]}
              className={cn("w-full", control)}
            />
          </div>
        );
      case "multi": {
        const chosen = new Set(draft[k] ? draft[k].split(",") : []);
        return (
          <fieldset aria-describedby={describedBy} className="grid gap-1">
            <legend className="sr-only">{label}</legend>
            {options.map((o, i) => (
              <label key={o.value} className={cn("flex items-center gap-2 text-sm", TOUCH)}>
                <input
                  type="checkbox"
                  autoFocus={i === 0 && !quiet}
                  checked={chosen.has(o.value)}
                  onChange={(e) => {
                    const next = new Set(chosen);
                    if (e.target.checked) next.add(o.value);
                    else next.delete(o.value);
                    set(k, options.filter((p) => next.has(p.value)).map((p) => p.value).join(","));
                  }}
                  className="size-4 accent-[var(--brand-ink)]"
                />
                {o.label}
              </label>
            ))}
          </fieldset>
        );
      }
      case "record":
        return Picker && <Picker id={`${id}-input`} label={label} values={draft} invalid={invalid} describedBy={describedBy} data={pickerData} onChange={(values, picked) => commit(values, true, picked || emptyChoice || t("inline.empty"))} />;
      default:
        if (keys.length > 1)
          return (
            <div className="flex flex-wrap gap-2">
              {keys.map((key, i) => (
                <Input key={key} autoFocus={i === 0 && !quiet} type="text" aria-label={keyLabels?.[key] ?? label} value={draft[key]} maxLength={max} onChange={(e) => set(key, e.target.value)} {...common} className={cn("min-w-0 flex-1", control)} />
              ))}
            </div>
          );
        return <Input autoFocus={!quiet} aria-label={label} type={INPUT[kind]?.type} inputMode={INPUT[kind]?.inputMode} value={draft[k]} maxLength={max} onChange={(e) => set(k, e.target.value)} {...common} className={cn(kind === "number" && "tabular-nums", control)} />;
    }
  };

  const problemLine = message && (
    <p id={errorId} role="alert" className={cn("text-xs [overflow-wrap:anywhere]", invalid ? "text-destructive" : "text-text-secondary")}>
      {message}
      {problem && "code" in problem && problem.code === "email_taken" && problem.existing && existingHref && (
        <>
          {" "}
          <Link href={existingHref(problem.existing.id)} className="font-medium text-brand-ink underline-offset-4 hover:underline">
            {problem.existing.name}
          </Link>
        </>
      )}
      {problem && "code" in problem && problem.code === "record_invalid" && editHref && (
        <>
          {" "}
          <Link href={editHref} className="font-medium text-brand-ink underline-offset-4 hover:underline">
            {t("inline.openEdit")}
          </Link>
        </>
      )}
    </p>
  );

  const focusTracking = {
    onFocus: () => (hadFocus.current = true),
    onBlurCapture: (e: React.FocusEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hadFocus.current = false;
    },
  };

  if (kind === "checkbox") {
    const k = keys[0];
    const checked = shown !== null ? shown === "true" : base[k] === "true";
    return (
      <div ref={root} {...focusTracking} className="grid gap-1">
        <label className={cn("-m-1.5 grid size-8 cursor-pointer place-items-center rounded-md hover:bg-accent max-md:-m-3.5 max-md:size-11", pending && "opacity-60")}>
          <input
            ref={trigger as React.RefObject<HTMLInputElement>}
            type="checkbox"
            aria-label={label}
            aria-busy={pending || undefined}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            checked={checked}
            onChange={(e) => {
              // No editor was opened: what it replaces is what is shown now, or what the save before it stored.
              if (!pending) from.current = base;
              send({ [k]: e.target.checked ? "true" : "" }, e.target.checked ? "true" : "", false);
            }}
            className="size-4 cursor-pointer accent-[var(--brand-ink)]"
          />
        </label>
        {problemLine}
      </div>
    );
  }

  if (open) {
    return (
      <div ref={root} {...focusTracking} onKeyDownCapture={onKeyDownCapture} onKeyDown={onKeyDown} onBlur={onBlur} className={cn("grid gap-1", variant === "cell" && "min-w-48")}>
        {editor()}
        {problemLine}
      </div>
    );
  }

  const value = shown !== null ? <span className="text-muted-foreground">{shown}</span> : display;
  const busy = { "aria-busy": pending || undefined };
  const triggerClass = cn("-mx-1.5 rounded-sm px-1.5 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50", TOUCH, "max-md:inline-flex max-md:items-center");
  const pencil = (
    <Button
      ref={trigger as React.RefObject<HTMLButtonElement>}
      type="button"
      size="icon-sm"
      variant="ghost"
      aria-label={t("inline.edit", { field: label })}
      aria-describedby={valueId}
      onClick={begin}
      className={cn("shrink-0 max-md:size-11", variant === "cell" && "md:opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100")}
    >
      <Pencil aria-hidden="true" className="size-4" />
    </Button>
  );
  return (
    <div ref={root} {...focusTracking} {...busy} className={cn("grid gap-1", pending && "text-muted-foreground")}>
      {empty && shown === null ? (
        <button
          ref={trigger as React.RefObject<HTMLButtonElement>}
          type="button"
          aria-label={t("inline.add", { field: label })}
          onClick={begin}
          className={cn(triggerClass, "text-muted-foreground", variant === "cell" && "w-full min-w-11 min-h-6 md:[&>span]:opacity-0 hover:[&>span]:opacity-100 focus-visible:[&>span]:opacity-100 pointer-coarse:[&>span]:opacity-100")}
        >
          <span>{t("inline.addShort")}</span>
        </button>
      ) : link && shown === null ? (
        <span className="flex min-w-0 items-center gap-1">
          <span id={valueId} className={cn("min-w-0", variant === "cell" && "truncate")}>
            {value}
          </span>
          {pencil}
        </span>
      ) : (
        // The name is "Edit {field}" followed by the visible value (WCAG 2.5.3, label in name).
        <button ref={trigger as React.RefObject<HTMLButtonElement>} type="button" onClick={begin} className={cn(triggerClass, "min-w-0", variant === "cell" && "max-w-56 truncate")}>
          <span className="sr-only">{`${t("inline.edit", { field: label })} `}</span>
          <span className={cn(variant === "cell" ? "truncate" : "[overflow-wrap:anywhere] whitespace-pre-wrap")}>{value}</span>
        </button>
      )}
      {problemLine}
    </div>
  );
}
