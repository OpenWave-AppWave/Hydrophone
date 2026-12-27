"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";

type Card = { id: string; key: string; content: ReactNode };
export type Decision = "confirmed" | "dismissed" | "kept" | "deleted" | "gone";

/**
 * The waiting proposals. An answered one keeps its place, with the answer instead of its buttons, until the page is
 * opened again: the next proposal never slides under a finger that is about to press. New ones come at the end.
 */
export function ConfirmList({ cards, label, empty }: { cards: Card[]; label: string; empty: ReactNode }) {
  const [latest, setLatest] = useState(cards);
  const [shown, setShown] = useState(cards);
  if (cards !== latest) {
    const now = new Map(cards.map((c) => [c.id, c]));
    setLatest(cards);
    setShown([...shown.map((c) => now.get(c.id) ?? c), ...cards.filter((c) => !shown.some((s) => s.id === c.id))]);
  }
  if (!shown.length) return empty;
  return (
    <ul aria-label={label} className="grid grid-cols-1 gap-4">
      {shown.map((c) => (
        <li key={c.key} data-waiting={c.id} className="surface-panel grid grid-cols-1 gap-3 rounded-lg p-5 max-sm:p-4">
          {c.content}
        </li>
      ))}
    </ul>
  );
}

/** The answer, as tall as the buttons it replaces; it takes the focus they had. */
export function Decided({ decision }: { decision: Decision }) {
  const t = useTranslations("confirm.decided");
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <p ref={ref} tabIndex={-1} className="flex min-h-8 items-center gap-2 text-sm font-medium max-md:min-h-11">
      {decision !== "gone" && <Check aria-hidden="true" className="size-4 shrink-0" />}
      {t(decision)}
    </p>
  );
}
