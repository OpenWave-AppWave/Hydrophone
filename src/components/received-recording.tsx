import { Download } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { AudioPlayer, SeekButton } from "@/components/audio-player";
import { Facts } from "@/components/facts";
import { FoldedText } from "@/components/folded-text";
import { buttonVariants } from "@/components/ui/button";
import { AllowAnalysis } from "@/components/voice-note-actions";
import { playable } from "@/lib/audio";
import { readDiarization } from "@/lib/insights/schema";
import { speakerNumber } from "@/lib/insights/speakers";
import type { ReceivedRecording as Recording } from "@/lib/received";

export type RecordingFile = { mime: string | null; durationMs: number | null; recordedAt: Date | null; deletedAt: Date | null; diarization: unknown };
const FIRST_TURNS = 20;
// Rows drawn one by one; an app may send 10,000 turns, and several such recordings to one record.
const MAX_ROWS = 300;
/** 0:42, 9:47, 1:02:03; the player's own `clock` runs in the browser only. */
const clock = (seconds: number) => new Date(Math.min(86_399, Math.max(0, Math.floor(seconds))) * 1000).toISOString().slice(11, 19).replace(/^(?:00:0?|0)/, "");
const REASONS = ["no_space", "checksum_mismatch", "unsupported_type", "too_large", "daily_limit", "source_missing", "source_away"] as const;

/** 017 (FR-046 to FR-048): a recording another app sent: its state or its player, and what was said, as it came. */
export async function ReceivedRecording({ id, app, facts, body, file }: { id: string; app: string; facts: Recording; body: string | null; file: RecordingFile }) {
  const [t, format] = await Promise.all([getTranslations("received.recording"), getFormatter()]);
  const megabytes = Math.max(0.1, facts.sizeBytes / 1024 ** 2);
  const src = `/api/voice-notes/${id}/audio`;
  const player = `recording-${id}`;
  const play = file.mime && !file.deletedAt ? playable(file.mime) : null;
  const turns = readDiarization(file.diarization)?.turns ?? [];
  const reason = facts.error && t(`reasons.${REASONS.find((r) => r === facts.error) ?? "failed"}`, { app });
  const row = (turn: (typeof turns)[number], i: number) => {
    const n = speakerNumber(turn.speaker);
    return (
      <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 text-sm">
        {play === "audio" ? <SeekButton target={player} at={turn.start} /> : <span className="px-2 text-xs text-text-secondary tabular-nums">{clock(turn.start)}</span>}
        <p className="[overflow-wrap:anywhere]">
          {/^\d+$/.test(n) && <span className="font-medium">{t("speaker", { n })}: </span>}
          {turn.text}
        </p>
      </li>
    );
  };
  const { summary } = facts;
  const list = (key: "agreements" | "nextSteps", items: string[]) => (items.length ? [{ key, label: t(key), wide: true, value: <ul className="grid list-disc gap-1 pl-4">{items.map((text, i) => <li key={i}>{text}</li>)}</ul> }] : []);
  return (
    <>
      <Facts
        items={[
          { key: "fileName", label: t("fileName"), value: facts.fileName, wide: true },
          ...(file.recordedAt ? [{ key: "recordedAt", label: t("recordedAt"), value: format.dateTime(file.recordedAt, { dateStyle: "medium", timeStyle: "short" }) }] : []),
          { key: "size", label: t("size"), value: `${format.number(megabytes, { maximumFractionDigits: megabytes < 10 ? 1 : 0 })} MB${file.durationMs ? ` · ${clock(file.durationMs / 1000)}` : ""}` },
        ]}
      />
      {facts.state === "failed" ? (
        <p className="text-sm text-destructive">{t("failed", { reason: reason ?? "" })}</p>
      ) : facts.state !== "ready" ? (
        <p role="status" className="text-sm text-text-secondary">
          {reason ? t("waiting", { reason }) : t("loading")}
        </p>
      ) : file.deletedAt ? (
        <p className="text-sm text-text-secondary">{t("expired")}</p>
      ) : play === "audio" ? (
        <AudioPlayer id={player} src={src} label={t("play", { name: facts.fileName })} durationS={file.durationMs && file.durationMs / 1000} />
      ) : play === "video" ? (
        <video controls preload="metadata" src={src} aria-label={t("play", { name: facts.fileName })} className="max-h-[70vh] w-full max-w-2xl rounded-md bg-black" />
      ) : (
        <a href={src} download className={buttonVariants({ variant: "secondary", className: "justify-self-start max-md:h-11" })}>
          <Download aria-hidden="true" />
          {t("download")}
        </a>
      )}
      {summary && <Facts items={[...(summary.summary ? [{ key: "summary", label: t("summary"), wide: true, value: <span className="whitespace-pre-wrap">{summary.summary}</span> }] : []), ...list("agreements", summary.agreements), ...list("nextSteps", summary.nextSteps)]} />}
      {(turns.length > 0 || body) && (
        <div className="grid gap-2 pt-3">
          <p className="text-xs text-muted-foreground">{t("transcript")}</p>
          {turns.length === 0 ? (
            <div className="max-w-[68ch] text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
              <FoldedText text={body!} />
            </div>
          ) : (
            <>
              <ol className="grid gap-1.5">{turns.slice(0, FIRST_TURNS).map(row)}</ol>
              {turns.length > FIRST_TURNS && (
                <details>
                  <summary className="cursor-pointer text-sm font-medium text-brand-ink max-md:min-h-11 max-md:content-center">{t("showAll", { count: turns.length })}</summary>
                  <ol start={FIRST_TURNS + 1} className="mt-1.5 grid gap-1.5">
                    {turns.slice(FIRST_TURNS, MAX_ROWS).map((turn, i) => row(turn, i + FIRST_TURNS))}
                  </ol>
                  {turns.length > MAX_ROWS && <p className="mt-1.5 text-sm whitespace-pre-line [overflow-wrap:anywhere]">{turns.slice(MAX_ROWS).map((turn) => `${clock(turn.start)} ${/^\d+$/.test(speakerNumber(turn.speaker)) ? `${t("speaker", { n: speakerNumber(turn.speaker) })}: ` : ""}${turn.text}`).join("\n")}</p>}
                </details>
              )}
            </>
          )}
        </div>
      )}
      {body &&
        facts.state === "ready" &&
        (facts.aiAllowedAt ? (
          <p className="text-xs text-text-secondary">{t("allowed", { name: facts.aiAllowedBy ?? "", date: format.dateTime(new Date(facts.aiAllowedAt), { dateStyle: "medium" }) })}</p>
        ) : (
          <div className="grid justify-items-start gap-2">
            <p className="text-xs text-text-secondary">{t("notAllowed")}</p>
            <AllowAnalysis id={id} />
          </div>
        ))}
    </>
  );
}
