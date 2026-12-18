"use client";

import { ExternalLink, Play } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Passage } from "@/lib/insights/read";
import type { Cite, SpeakerLabel } from "@/lib/insights/schema";
import { speakerNumber } from "@/lib/insights/speakers";

export const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds) % 60).padStart(2, "0")}`;

/** How a speaker is named in the UI: their label, or "Speaker n" (FR-011). */
export function useSpeakerName() {
  const t = useTranslations("insights.speakers");
  return (speaker: string, label: SpeakerLabel | null | undefined, person: string | null | undefined) =>
    label?.role === "member" ? t("member") : label?.role === "client" ? (person ? t("clientNamed", { name: person }) : t("client")) : label?.role === "other" ? t("other") : t("speaker", { n: speakerNumber(speaker) });
}

/**
 * The citation chips of one statement (FR-004, US1): each opens the cited passage, a link to it on its timeline and,
 * for a recording turn whose audio is kept, "Play from here". Text only (SR-011); links come from the server.
 */
export function CitationChips({ cites, passages }: { cites: Cite[]; passages: Record<string, Passage> }) {
  const t = useTranslations("insights.cite");
  const shown = cites.map((c) => passages[`${c.note}:${c.turn ?? ""}`]).filter(Boolean);
  if (!shown.length) return null;
  return (
    <span role="group" aria-label={t("sources")} className="inline-flex flex-wrap gap-1 align-baseline">
      {shown.map((p) => (
        <CitationChip key={p.key} passage={p} />
      ))}
    </span>
  );
}

function CitationChip({ passage }: { passage: Passage }) {
  const t = useTranslations("insights.cite");
  const name = useSpeakerName();
  const [open, setOpen] = useState(false);
  const [playing, setPlaying] = useState(false);
  const id = useId();
  return (
    <span className="inline">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={t("open", { alias: passage.alias })}
        onClick={() => setOpen(!open)}
        className="inline-flex h-6 min-w-8 items-center justify-center rounded-full border border-border bg-background px-2 font-mono text-xs font-medium text-brand-ink tabular-nums hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none aria-expanded:bg-accent max-md:h-8 max-md:min-w-11"
      >
        {passage.alias}
      </button>
      {open && (
        <span id={id} className="my-1 grid gap-2 rounded-md border border-border bg-background/80 p-3 text-sm">
          {passage.kind === "missing" ? (
            <span className="text-muted-foreground">{t("missing")}</span>
          ) : (
            <>
              {passage.speaker && passage.start !== undefined && (
                <span className="text-xs font-medium text-text-secondary">{t("turn", { who: name(passage.speaker.id, passage.speaker.label, passage.speaker.person), time: clock(passage.start) })}</span>
              )}
              <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{passage.text}</span>
              <span className="flex flex-wrap items-center gap-2">
                {passage.href && (
                  <Link href={passage.href} className="inline-flex min-h-8 items-center gap-1 font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
                    <ExternalLink aria-hidden="true" className="size-3.5" />
                    {t("show")}
                  </Link>
                )}
                {passage.audio && passage.start !== undefined && !playing && (
                  <Button type="button" variant="secondary" size="sm" className="max-md:h-11" onClick={() => setPlaying(true)}>
                    <Play aria-hidden="true" />
                    {t("play")}
                  </Button>
                )}
              </span>
              {playing && passage.audio && (
                <audio
                  controls
                  autoPlay
                  preload="metadata"
                  src={passage.audio}
                  data-start={passage.start}
                  aria-label={t("play")}
                  className="h-10 w-full"
                  onLoadedMetadata={(e) => {
                    e.currentTarget.currentTime = passage.start ?? 0;
                  }}
                />
              )}
            </>
          )}
        </span>
      )}
    </span>
  );
}
