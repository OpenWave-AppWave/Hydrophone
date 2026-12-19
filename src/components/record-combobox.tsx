"use client";

import { cn } from "cn";
import { Check, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { searchRecordsAction } from "@/app/(app)/voice/proposals-actions";
import type { RecordType } from "@/lib/extraction/schema";

export type ComboChoice = { value: string; label: string; type?: RecordType };

const MIN = 2;
const DEBOUNCE_MS = 250;

/**
 * A record picker that searches the server as the member types (ARIA 1.2 combobox with a list popup): records never
 * travel to the page in bulk. Shows the current record by name, an optional empty choice and `fixed` choices (records new
 * in this set, or the only allowed ones when `search` is off). With several `types`, values are `type:id` and grouped.
 * `searcher` replaces the name search over `types` (results for another `scope` are never shown).
 */
export function RecordCombobox({
  id,
  name,
  value,
  valueLabel,
  onChange,
  types,
  empty,
  fixed = [],
  search = true,
  searcher,
  scope = "",
  invalid,
  describedBy,
  required,
  autoFocus,
  className,
}: {
  id: string;
  /** The field's label, for the list popup. */
  name: string;
  value: string;
  valueLabel?: string;
  onChange: (value: string, label: string) => void;
  types: RecordType[];
  empty?: string;
  fixed?: ComboChoice[];
  search?: boolean;
  searcher?: (q: string) => Promise<ComboChoice[]>;
  scope?: string;
  invalid?: boolean;
  describedBy?: string;
  required?: boolean;
  autoFocus?: boolean;
  className?: string;
}) {
  const t = useTranslations();
  const [open, setOpen] = useState(false);
  // null: not typing, the input shows the chosen record's name.
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  // The answer for one query; another query's answer is never shown.
  const [result, setResult] = useState<{ q: string; hits: ComboChoice[] }>({ q: "", hits: [] });
  const [picked, setPicked] = useState<Record<string, string>>({});
  // The popup lives in <body> (above the sticky Confirm bar and the next cards), placed under the input or above it.
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const prefixed = types.length > 1;
  const kinds = types.join();
  const text = (query ?? "").trim();
  const searching = search && text.length >= MIN;
  const key = `${scope}\n${text}`;
  const hits = searching && result.q === key ? result.hits : [];
  const loading = searching && result.q !== key;
  const searchWith = useRef(searcher);
  useEffect(() => {
    searchWith.current = searcher;
  });

  useEffect(() => {
    if (!searching) return;
    let live = true;
    const timer = setTimeout(async () => {
      const own = searchWith.current;
      const found = own
        ? await own(text).catch(() => [])
        : (await searchRecordsAction(kinds.split(","), text).catch(() => [])).map((h) => ({ value: prefixed ? `${h.type}:${h.id}` : h.id, label: h.label, type: h.type }));
      if (live) setResult({ q: key, hits: found });
    }, DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [searching, text, key, kinds, prefixed]);

  const lower = text.toLocaleLowerCase();
  const own = fixed.filter((c) => !lower || c.label.toLocaleLowerCase().includes(lower));
  const found = hits.filter((h) => !own.some((c) => c.value === h.value));
  const items: ComboChoice[] = [...(empty !== undefined ? [{ value: "", label: empty }] : []), ...own, ...found];
  const groups = prefixed ? (["person", "company", "deal"] as const).filter((g) => types.includes(g)) : [null];
  const listId = `${id}-list`;
  const optionId = (index: number) => `${id}-opt-${index}`;
  const shown = picked[value] ?? valueLabel ?? fixed.find((c) => c.value === value)?.label ?? "";
  const count = own.length + found.length;
  // Shown in the popup too unless it is just the number of results; always announced.
  const note = search && text.length < MIN ? t("voice.picker.hint") : loading ? t("voice.picker.searching") : count ? "" : t("voice.picker.noMatches");
  const status = !open ? "" : note || t("voice.picker.results", { count });

  const measure = () => {
    const r = input.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const up = below < 200 && above > below;
    setPlace({ left: r.left, width: r.width, ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }), maxHeight: Math.min(320, up ? above : below) });
  };
  const show = () => {
    measure();
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  useEffect(() => {
    if (active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const close = () => {
    setOpen(false);
    setQuery(null);
    setActive(-1);
  };
  const choose = (choice: ComboChoice) => {
    setPicked((current) => ({ ...current, [choice.value]: choice.label }));
    onChange(choice.value, choice.label);
    close();
  };

  const option = (choice: ComboChoice) => {
    const index = items.indexOf(choice);
    const selected = choice.value === value;
    return (
      <li
        key={choice.value || "empty"}
        id={optionId(index)}
        role="option"
        aria-selected={selected}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => choose(choice)}
        onMouseMove={() => setActive(index)}
        className={cn(
          "flex min-h-8 cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm [overflow-wrap:anywhere] max-md:min-h-11",
          index === active && "bg-accent text-accent-foreground",
          !choice.value && "text-muted-foreground",
        )}
      >
        <Check aria-hidden="true" className={cn("size-4 shrink-0", !selected && "invisible")} />
        {choice.label}
      </li>
    );
  };

  return (
    <div className={cn("relative", className)}>
      <input
        ref={input}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && active >= 0 && active < items.length ? optionId(active) : undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-required={required || undefined}
        data-value={value}
        autoFocus={autoFocus}
        autoComplete="off"
        spellCheck={false}
        placeholder={search ? t("voice.picker.placeholder") : empty}
        value={query ?? shown}
        onChange={(e) => {
          setQuery(e.target.value);
          show();
          setActive(-1);
        }}
        onFocus={(e) => e.target.select()}
        onClick={show}
        onBlur={close}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (!open || e.altKey) show();
            else setActive((i) => Math.min(i + 1, items.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (open) setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && open) {
            e.preventDefault();
            if (active >= 0 && items[active]) choose(items[active]);
          } else if (e.key === "Escape" && (open || query !== null)) {
            e.preventDefault();
            close();
          }
        }}
        className={cn(
          "h-9 w-full min-w-0 truncate rounded-md border border-input bg-field py-1 pr-9 pl-3 text-base shadow-xs outline-none transition-[border-color,background-color,box-shadow] duration-120 placeholder:text-muted-foreground md:text-sm max-md:h-11",
          "hover:border-ring/60 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
          "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        )}
      />
      <ChevronsUpDown aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <span role="status" className="sr-only">
        {status}
      </span>
      {open &&
        place &&
        createPortal(
        <div
          style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
          className="glass-float fixed z-50 flex flex-col rounded-md p-1 text-popover-foreground"
        >
          <ul id={listId} role="listbox" aria-label={name} className="min-h-0 overflow-y-auto">
            {empty !== undefined && option(items[0])}
            {groups.map((g) => {
              const members = items.filter((c) => c.value && (g === null || c.type === g || c.value.startsWith(`${g}:`)));
              if (!members.length) return null;
              if (g === null) return members.map(option);
              return (
                <li key={g} role="presentation">
                  <div id={`${id}-group-${g}`} aria-hidden="true" className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                    {t(`voice.parent.${g}`)}
                  </div>
                  <ul role="group" aria-labelledby={`${id}-group-${g}`}>
                    {members.map(option)}
                  </ul>
                </li>
              );
            })}
          </ul>
          {note && (
            <p aria-hidden="true" className="px-2 py-1.5 text-xs text-muted-foreground">
              {note}
            </p>
          )}
        </div>,
          document.body,
        )}
    </div>
  );
}
