"use client";

import { Play } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { saveSpeakerLabelsAction } from "@/app/(app)/insights/actions";
import { clock, useSpeakerName } from "@/components/insights/citation-chip";
import { NativeSelect } from "@/components/native-select";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import type { Option } from "@/lib/extraction/schema";
import { SPEAKER_ROLES, type SpeakerLabel, type Turn } from "@/lib/insights/schema";
import { speakerNumber } from "@/lib/insights/speakers";

const FIRST_TURNS = 20;

/**
 * 012: a recording's player, its transcript as speaker turns with times ("Play from" seeks the player), and "Who is
 * who" (FR-011): one row per speaker with two sample passages, a play button and the role, plus which client. Each
 * choice is saved at once, so two speakers take at most four taps (SC-005). Text only (SR-011).
 */
export function RecordingTranscript({
  noteId,
  audio,
  audioLabel,
  turns,
  labels: saved,
  names,
  choices,
}: {
  noteId: string;
  audio: string | null;
  audioLabel: string;
  turns: Turn[];
  labels: Record<string, SpeakerLabel>;
  names: Record<string, string>;
  choices: Option[];
}) {
  const t = useTranslations("recordings");
  const name = useSpeakerName();
  const player = useRef<HTMLAudioElement>(null);
  const [labels, setLabels] = useState(saved);
  const play = (start: number) => {
    const el = player.current;
    if (!el) return;
    el.currentTime = start;
    void el.play().catch(() => {});
  };
  const who = (speaker: string) => {
    const id = labels[speaker]?.personId;
    // A person deleted since is just "Client" (US4-2).
    return name(speaker, labels[speaker], id ? (names[id] ?? choices.find((c) => c.id === id)?.label) : null);
  };
  const row = (turn: Turn, i: number) => (
    <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 text-sm" data-turn={i + 1}>
      {audio ? (
        <button type="button" onClick={() => play(turn.start)} aria-label={t("transcript.playAt", { time: clock(turn.start) })} className="rounded px-1 font-mono text-xs text-brand-ink tabular-nums hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none max-md:min-h-11 max-md:min-w-11">
          {clock(turn.start)}
        </button>
      ) : (
        <span className="px-1 font-mono text-xs text-text-secondary tabular-nums">{clock(turn.start)}</span>
      )}
      <p className="[overflow-wrap:anywhere]">
        <span className="font-medium">{who(turn.speaker)}: </span>
        {turn.text}
      </p>
    </li>
  );
  return (
    <div className="grid gap-3">
      {audio && <audio ref={player} controls preload="none" src={audio} aria-label={audioLabel} data-recording={noteId} className="h-10 w-full max-w-md" />}
      {turns.length > 0 && (
        <>
          <ol className="grid gap-1.5">{turns.slice(0, FIRST_TURNS).map(row)}</ol>
          {turns.length > FIRST_TURNS && (
            <details className="grid gap-1.5">
              <summary className="cursor-pointer text-sm font-medium text-brand-ink max-md:min-h-11 max-md:content-center">{t("transcript.showAll", { count: turns.length })}</summary>
              <ol start={FIRST_TURNS + 1} className="mt-1.5 grid gap-1.5">
                {turns.slice(FIRST_TURNS).map((turn, i) => row(turn, i + FIRST_TURNS))}
              </ol>
            </details>
          )}
          <SpeakerLabels noteId={noteId} turns={turns} labels={labels} onChange={setLabels} choices={choices} play={audio ? play : null} />
        </>
      )}
    </div>
  );
}

function SpeakerLabels({
  noteId,
  turns,
  labels,
  onChange,
  choices,
  play,
}: {
  noteId: string;
  turns: Turn[];
  labels: Record<string, SpeakerLabel>;
  onChange: (labels: Record<string, SpeakerLabel>) => void;
  choices: Option[];
  play: ((start: number) => void) | null;
}) {
  const t = useTranslations();
  const toast = useToast();
  const [status, setStatus] = useState("");
  const [, startTransition] = useTransition();
  const speakers = [...new Set(turns.map((turn) => turn.speaker))];
  const save = (next: Record<string, SpeakerLabel>) => {
    const before = labels;
    onChange(next);
    startTransition(async () => {
      const result = await saveSpeakerLabelsAction(noteId, next);
      if (result.ok) return setStatus(t("recordings.labels.saved"));
      onChange(before);
      toast({ variant: "error", title: t(`errors.${result.error}`) });
    });
  };
  return (
    <section aria-labelledby={`labels-${noteId}`} className="grid gap-3 rounded-md border border-border bg-background/40 p-3">
      <div className="grid gap-0.5">
        <h3 id={`labels-${noteId}`} className="text-sm font-semibold">
          {t("recordings.labels.title")}
        </h3>
        <p className="text-xs text-text-secondary">{t("recordings.labels.intro")}</p>
      </div>
      {speakers.map((speaker) => {
        const own = turns.filter((turn) => turn.speaker === speaker);
        const label = labels[speaker];
        const speakerName = t("insights.speakers.speaker", { n: speakerNumber(speaker) });
        const set = (next: SpeakerLabel | undefined) => {
          const copy = { ...labels };
          if (next) copy[speaker] = next;
          else delete copy[speaker];
          save(copy);
        };
        return (
          <fieldset key={speaker} className="grid gap-2 border-t border-border pt-3 first-of-type:border-t-0 first-of-type:pt-0" data-speaker={speaker}>
            <legend className="sr-only">{speakerName}</legend>
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm font-medium">
                {speakerName}
              </span>
              {play && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label={t("recordings.labels.play", { speaker: speakerName })} onClick={() => play(own[0].start)} className="max-md:size-11">
                  <Play aria-hidden="true" />
                </Button>
              )}
            </div>
            <ul aria-label={t("recordings.labels.samples")} className="grid gap-1 text-xs text-text-secondary">
              {own.slice(0, 2).map((turn, i) => (
                <li key={i} className="line-clamp-2 [overflow-wrap:anywhere]">
                  „{turn.text}”
                </li>
              ))}
            </ul>
            <div role="radiogroup" aria-label={speakerName} className="flex flex-wrap gap-1.5">
              {SPEAKER_ROLES.map((role) => (
                <label
                  key={role}
                  className="inline-flex h-8 cursor-pointer items-center rounded-full border border-border px-3 text-sm has-checked:border-brand-ink has-checked:bg-accent has-checked:font-medium has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 max-md:h-11"
                >
                  <input type="radio" name={`${noteId}-${speaker}`} value={role} checked={label?.role === role} onChange={() => set({ role })} className="sr-only" />
                  {t(`insights.speakers.${role}`)}
                </label>
              ))}
            </div>
            {label?.role === "client" && (
              <div className="grid gap-1">
                <label htmlFor={`${noteId}-${speaker}-person`} className="text-xs text-muted-foreground">
                  {t("recordings.labels.person", { speaker: speakerName })}
                </label>
                <NativeSelect id={`${noteId}-${speaker}-person`} value={label.personId ?? ""} onChange={(e) => set({ role: "client", ...(e.target.value && { personId: e.target.value }) })} className="w-full max-w-xs max-md:h-11">
                  <option value="">{t("recordings.labels.unnamed")}</option>
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            )}
          </fieldset>
        );
      })}
      <div aria-live="polite" className="sr-only">
        {status}
      </div>
    </section>
  );
}
