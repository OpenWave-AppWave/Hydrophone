"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { cn } from "cn";

/** Plain text, its first lines until "Show all" when it is long. */
export function FoldedText({ text }: { text: string }) {
  const t = useTranslations("received");
  const id = useId();
  const [open, setOpen] = useState(false);
  if (text.length <= 600 && text.split("\n").length <= 8) return text;
  return (
    <>
      <span id={id} className={cn("block", !open && "line-clamp-6")}>
        {text}
      </span>
      <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="mt-2 cursor-pointer text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
        {t(open ? "showLess" : "showAll")}
      </button>
    </>
  );
}
