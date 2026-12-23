"use client";

import { Square, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { MAX_RECORDING_MS } from "@/lib/audio";
import { RECORDING_NOTICE_VERSION } from "@/lib/insights/schema";
import { micUsers } from "@/components/mic-lock";
import { addPending, addPiece, listPending, type Pending, removePieces, uploadNow, uploadPending, type VoiceParent } from "./queue";
import { MIME_TYPES } from "./recorder";

const PIECE_MS = 10_000;
export const WARN_MS = MAX_RECORDING_MS - 10 * 60 * 1000;

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};

/** How a recording ended: saved (uploaded or waiting on the device, or refused with a code), discarded, or lost. */
export type Ended = { kind: "uploaded" } | { kind: "waiting" } | { kind: "refused"; error: string } | { kind: "discarded" } | { kind: "device_full" };
export type Conversation = { stop: (discard?: boolean) => void };

/**
 * 012 (FR-010): records a whole conversation on this device's microphone (an in-person meeting, a call on speaker) up
 * to 2 hours, with a stop at 2 h (`tick` reports elapsed time; the caller warns at 1 h 50 min). The screen is kept on
 * (Wake Lock, asked for again when the page is shown again). Every 10 seconds the newest piece goes to the device's
 * queue database, so a crash or a dead battery loses seconds (recovered on the next start, recorder.tsx). Stop makes
 * it a waiting recording that uploads through the queue. Started from the Start press (a user gesture).
 */
export async function startConversation({ stream, parent, memberId, tick, ended }: { stream: MediaStream; parent: VoiceParent; memberId: string; tick: (ms: number) => void; ended: (how: Ended) => void }): Promise<Conversation> {
  const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
  // 64 kbit/s like voice notes: 2 hours stay near 58 MB, under the 100 MB cap.
  const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 });
  const clientId = crypto.randomUUID();
  const started = Date.now();
  const chunks: Blob[] = [];
  let writes: Promise<unknown> = Promise.resolve();
  let seq = 0;
  let discard = false;
  let lock: WakeLockSentinel | null = null;
  const kept = Promise.withResolvers<boolean>();
  const leave = () => {
    if (recorder.state === "recording") recorder.stop();
    return kept.promise;
  };
  const keepAwake = async () => {
    try {
      lock = (await navigator.wakeLock?.request("screen")) ?? null;
    } catch {
      // Refused (battery saver, an old browser): the recording goes on; the member keeps the screen on.
    }
  };
  const shown = () => {
    if (document.visibilityState === "visible" && (!lock || lock.released)) void keepAwake();
  };
  const leaving = (e: BeforeUnloadEvent) => e.preventDefault();
  const timer = window.setInterval(() => {
    const ms = Date.now() - started;
    tick(ms);
    if (ms >= MAX_RECORDING_MS && recorder.state === "recording") recorder.stop();
  }, 500);

  recorder.ondataavailable = (event) => {
    if (!event.data.size) return;
    chunks.push(event.data);
    const piece = { clientId, seq: seq++, memberId, blob: event.data, parent, notice: RECORDING_NOTICE_VERSION, startedAt: started, at: Date.now() };
    writes = writes.then(() => addPiece(piece)).catch(() => {});
  };
  const settled = (safe: boolean) => {
    micUsers.delete(leave);
    kept.resolve(safe);
  };
  recorder.onstop = async () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", shown);
    window.removeEventListener("beforeunload", leaving);
    stream.getTracks().forEach((track) => track.stop());
    void lock?.release().catch(() => {});
    await writes;
    if (discard || !chunks.length) {
      await removePieces(clientId).catch(() => {});
      settled(true);
      return ended({ kind: "discarded" });
    }
    const item: Pending = { clientId, memberId, blob: new Blob(chunks, { type: recorder.mimeType }), durationMs: Math.min(Date.now() - started, MAX_RECORDING_MS), parent, createdAt: started, notice: RECORDING_NOTICE_VERSION };
    try {
      await addPending(item);
      await removePieces(clientId);
    } catch {
      // A full device: send it from memory at once.
      const sent = (await uploadNow(item)) === "uploaded";
      if (sent) await removePieces(clientId).catch(() => {});
      settled(sent);
      return ended({ kind: sent ? "uploaded" : "device_full" });
    }
    settled(true);
    await uploadPending();
    const stored = (await listPending()).find((p) => p.clientId === clientId);
    ended(!stored ? { kind: "uploaded" } : stored.error ? { kind: "refused", error: stored.error } : { kind: "waiting" });
  };
  recorder.start(PIECE_MS);
  micUsers.add(leave);
  void keepAwake();
  document.addEventListener("visibilitychange", shown);
  window.addEventListener("beforeunload", leaving);
  return {
    stop: (drop = false) => {
      if (recorder.state !== "recording") return;
      discard = drop;
      recorder.stop();
    },
  };
}

/** The recording bar: elapsed time, the 10-minutes-left warning, Discard and Stop and save. Leaving the page saves. */
export function ConversationRecorder({ conversation, elapsed }: { conversation: Conversation; elapsed: number }) {
  const t = useTranslations("recordings.recorder");
  const stopButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    stopButton.current?.focus();
    return () => conversation.stop();
  }, [conversation]);
  return (
    <div className="grid w-full gap-2 rounded-lg border border-border bg-background/60 p-3" data-conversation-recorder>
      <div className="flex flex-wrap items-center gap-3">
        <span aria-hidden="true" className="relative size-2.5 shrink-0">
          <span className="absolute inset-0 bg-destructive" />
        </span>
        <span className="text-sm font-medium">{t("recording")}</span>
        <span className="text-sm font-medium tabular-nums">
          <span className="sr-only">{t("elapsed")} </span>
          {clock(elapsed)}
        </span>
        {elapsed >= WARN_MS && <span className="text-xs font-medium text-warning">{t("warnShort")}</span>}
        <span className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" onClick={() => conversation.stop(true)} className="max-md:h-11">
            <X aria-hidden="true" />
            {t("discard")}
          </Button>
          <Button ref={stopButton} type="button" variant="destructive" onClick={() => conversation.stop()} className="max-md:h-11">
            <Square aria-hidden="true" className="fill-current" />
            {t("stop")}
          </Button>
        </span>
      </div>
      <p className="text-xs text-text-secondary">{t("screenOn")}</p>
    </div>
  );
}
