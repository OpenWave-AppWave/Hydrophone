"use client";

import { cn } from "cn";
import { CloudOff, Mic, RotateCw, Square, Trash2, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { addPending, listPending, type Pending, QUEUE_EVENT, removePending, startUploads, uploadNow, uploadPending, type VoiceParent } from "./queue";

// The first type this browser records: WebM/Opus in Chrome, Android, Firefox and Safari 18.4+; MP4/AAC on older Safari
// and iOS; Ogg/Opus as a last resort.
const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
const MAX_MS = 10 * 60 * 1000;
const WARN_MS = 9 * 60 * 1000;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const PARENT = /^\/(people|companies|deals)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/;
const TYPES = { people: "person", companies: "company", deals: "deal" } as const;

/** The record whose page is open (the note belongs to it), or null for the Voice inbox. */
function parentOf(pathname: string): VoiceParent | null {
  const match = pathname.match(PARENT);
  return match ? { type: TYPES[match[1] as keyof typeof TYPES], id: match[2] } : null;
}

/** Why the server refused a recording (it stays on the device). */
const refusal = (t: (key: `refused.${"audio_too_large" | "audio_unsupported" | "invalid"}`) => string, error: string) =>
  t(`refused.${error === "audio_too_large" || error === "audio_unsupported" ? error : "invalid"}`);

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

type Session = {
  recorder: MediaRecorder;
  stream: MediaStream;
  audio: AudioContext;
  chunks: Blob[];
  started: number;
  parent: VoiceParent | null;
  discard: boolean;
  warned: boolean;
  frame: number;
  timer: number;
  interrupt: () => void;
};

/**
 * The microphone, on every signed-in page: a 56 px floating button on phones, a button in the top bar from `md`. Records
 * up to 10 minutes (warning at 9) with elapsed time and a level meter, keeps the recording on the device and uploads it.
 */
export function VoiceControls({ memberId }: { memberId: string }) {
  const t = useTranslations("voice");
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<"idle" | "starting" | "recording" | "saving">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const session = useRef<Session | null>(null);
  const meter = useRef<HTMLSpanElement>(null);
  const micButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);

  const refreshList = useCallback(() => {
    listPending().then(setPending, () => setPending([]));
  }, []);

  // Waiting recordings leave the device when the page opens, when it is back online or shown, and with backoff.
  useEffect(() => {
    if (!("indexedDB" in window)) return;
    refreshList();
    window.addEventListener(QUEUE_EVENT, refreshList);
    const stop = startUploads(memberId, () => router.refresh());
    return () => {
      window.removeEventListener(QUEUE_EVENT, refreshList);
      stop();
    };
  }, [memberId, refreshList, router]);

  useEffect(() => () => session.current?.recorder.stop(), []);
  useEffect(() => {
    if (state === "recording") stopButton.current?.focus();
  }, [state]);

  async function save(s: Session) {
    if (!s.chunks.length) {
      setState("idle");
      setStatus(t("empty"));
      return toast({ variant: "error", title: t("empty") });
    }
    const durationMs = Math.min(Date.now() - s.started, MAX_MS);
    const item: Pending = { clientId: crypto.randomUUID(), memberId, blob: new Blob(s.chunks, { type: s.recorder.mimeType }), durationMs, parent: s.parent, createdAt: Date.now() };
    setState("saving");
    setStatus(t("saving"));
    try {
      await addPending(item);
    } catch {
      // A full device: the recording exists only in this tab, so send it at once.
      const sent = await uploadNow(item);
      setState("idle");
      setStatus(sent === "uploaded" ? t("uploaded") : t("deviceFull"));
      toast(sent === "uploaded" ? { title: t("uploaded") } : { variant: "error", title: t("deviceFull") });
      if (sent === "uploaded") router.refresh();
      return;
    }
    // Kept on the device: the recorder is free again while the upload runs in the background.
    setState("idle");
    micButton.current?.focus();
    await uploadPending();
    const stored = (await listPending()).find((p) => p.clientId === item.clientId);
    const message = !stored ? t("uploaded") : stored.error ? refusal(t, stored.error) : t("savedOffline");
    setStatus(message);
    toast({ title: message, variant: stored?.error ? "error" : undefined });
  }

  function finish(s: Session) {
    document.removeEventListener("visibilitychange", s.interrupt);
    s.stream.getTracks().forEach((track) => track.stop());
    cancelAnimationFrame(s.frame);
    clearInterval(s.timer);
    void s.audio.close();
    session.current = null;
    setElapsed(0);
    if (s.discard) {
      setState("idle");
      setStatus(t("discarded"));
      micButton.current?.focus();
      return;
    }
    void save(s);
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setStatus(t("unsupported"));
      return toast({ variant: "error", title: t("unsupported") });
    }
    setState("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      const message = denied ? t("denied") : t("noMicrophone");
      setState("idle");
      setStatus(message);
      return toast({ variant: "error", title: message });
    }
    const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    // 64 kbit/s: a 10-minute note stays near 5 MB, below the 12 MB upload limit.
    const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 });
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const s: Session = {
      recorder,
      stream,
      audio,
      chunks: [],
      started: Date.now(),
      parent: parentOf(pathname),
      discard: false,
      warned: false,
      frame: 0,
      timer: 0,
      // The app went to the background, or the system took the microphone (a call): keep what was recorded.
      interrupt: () => {
        if (document.visibilityState === "visible" && stream.getAudioTracks().every((track) => track.readyState === "live" && !track.muted)) return;
        if (recorder.state !== "recording") return;
        setStatus(t("interrupted"));
        toast({ title: t("interrupted") });
        recorder.stop();
      },
    };
    document.addEventListener("visibilitychange", s.interrupt);
    for (const track of stream.getAudioTracks()) {
      track.onended = s.interrupt;
      track.onmute = s.interrupt;
    }
    const draw = () => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += ((value - 128) / 128) ** 2;
      // Speech sits around 0.05–0.3 RMS: scaled so normal talking fills most of the bar.
      if (meter.current) meter.current.style.transform = `scaleX(${Math.min(1, Math.sqrt(sum / samples.length) * 4)})`;
      s.frame = requestAnimationFrame(draw);
    };
    recorder.ondataavailable = (event) => event.data.size && s.chunks.push(event.data);
    recorder.onstop = () => finish(s);
    s.timer = window.setInterval(() => {
      const ms = Date.now() - s.started;
      setElapsed(ms);
      if (ms >= WARN_MS && !s.warned) {
        s.warned = true;
        setStatus(t("oneMinuteLeft"));
      }
      if (ms >= MAX_MS && recorder.state === "recording") {
        setStatus(t("limitReached"));
        recorder.stop();
      }
    }, 250);
    session.current = s;
    recorder.start(1000);
    s.frame = requestAnimationFrame(draw);
    setState("recording");
    setStatus(t("recording"));
  }

  function stop(discard = false) {
    const s = session.current;
    if (!s || s.recorder.state !== "recording") return;
    s.discard = discard;
    s.recorder.stop();
  }

  const recording = state === "recording";
  return (
    <div className="pointer-events-none fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-2 md:top-2.5 md:right-6 md:bottom-auto [&>*]:pointer-events-auto">
      {/* A live region without role=status: toasts already carry that role and repeat the outcome visibly. */}
      <p aria-live="polite" className="sr-only">
        {status}
      </p>
      {pending.length > 0 && !recording && <WaitingNotes pending={pending} memberId={memberId} />}
      {recording ? (
        <div className="glass-float flex animate-enter items-center gap-3 rounded-full py-1.5 pr-1.5 pl-4 md:py-0.5 md:pr-0.5">
          <span aria-hidden="true" className="relative size-2.5 shrink-0">
            <span className="absolute inset-0 animate-live rounded-full bg-destructive" />
            <span className="absolute inset-0 rounded-full bg-destructive" />
          </span>
          <span className="text-sm font-semibold tabular-nums">
            <span className="sr-only">{t("elapsed")} </span>
            {clock(elapsed)}
          </span>
          <span aria-hidden="true" className="h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:w-16">
            <span ref={meter} className="block h-full origin-left scale-x-0 rounded-full bg-brand-ink transition-transform duration-[120ms]" />
          </span>
          {elapsed >= WARN_MS && <span className="text-xs font-medium text-warning">{t("oneMinuteLeftShort")}</span>}
          <Button type="button" variant="ghost" size="icon" aria-label={t("discard")} title={t("discard")} onClick={() => stop(true)} className="rounded-full max-md:size-11">
            <X aria-hidden="true" />
          </Button>
          <Button ref={stopButton} type="button" variant="destructive" size="icon" onClick={() => stop()} className="size-11 rounded-full md:size-9">
            <Square aria-hidden="true" className="fill-current" />
            <span className="sr-only">{t("stop")}</span>
          </Button>
        </div>
      ) : (
        <Button
          ref={micButton}
          type="button"
          onClick={start}
          pending={state !== "idle"}
          aria-label={t("record")}
          className="size-14 rounded-full shadow-lg md:h-9 md:w-auto md:px-3 md:shadow-none [&_svg:not([class*='size-'])]:size-6 md:[&_svg:not([class*='size-'])]:size-4"
        >
          {state === "idle" && <Mic aria-hidden="true" />}
          <span className="max-md:sr-only">{state === "idle" ? t("recordShort") : t("saving")}</span>
        </Button>
      )}
    </div>
  );
}

/** "N waiting": recordings still on this device, each playable, with Retry and Discard. */
function WaitingNotes({ pending, memberId }: { pending: Pending[]; memberId: string }) {
  const t = useTranslations("voice");
  const format = useFormatter();
  const toast = useToast();
  const [openedAt, setOpenedAt] = useState(0);
  const open = openedAt > 0;
  // Playable only while the list is open, and only the member's own; the URLs are released when it closes or changes.
  const urls = useMemo<Record<string, string>>(
    () => (open ? Object.fromEntries(pending.filter((p) => p.memberId === memberId).map((p) => [p.clientId, URL.createObjectURL(p.blob)])) : {}),
    [open, pending, memberId],
  );
  useEffect(() => () => Object.values(urls).forEach((url) => URL.revokeObjectURL(url)), [urls]);
  return (
    <Sheet open={open} onOpenChange={(next) => setOpenedAt(next ? Date.now() : 0)}>
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpenedAt(Date.now())}
        className={cn("glass-float h-11 rounded-full px-3 md:h-9", pending.some((p) => p.error || p.memberId !== memberId) && "text-destructive")}
      >
        <CloudOff aria-hidden="true" />
        {t("waiting", { count: pending.length })}
      </Button>
      <SheetContent side="right" className="w-full gap-4 p-5 sm:max-w-md">
        <SheetHeader className="p-0">
          <SheetTitle>{t("waitingTitle")}</SheetTitle>
          <SheetDescription>{t("waitingBody")}</SheetDescription>
        </SheetHeader>
        <ul className="grid min-h-0 content-start gap-3 overflow-y-auto">
          {pending.map((item) => (
            <li key={item.clientId} className="grid gap-2 rounded-md bg-muted/50 p-3 text-sm">
              <p className="flex flex-wrap items-baseline gap-x-2">
                <span className="font-medium">{format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" })}</span>
                <span className="text-text-secondary tabular-nums">{clock(item.durationMs)}</span>
                <span className="text-text-secondary">{item.parent ? t(`parent.${item.parent.type}`) : t("parent.inbox")}</span>
              </p>
              {item.memberId !== memberId ? (
                // Left by another account on this device (its sign-out did not run): neither uploaded nor playable here.
                <p className="text-destructive">{t("otherAccount")}</p>
              ) : (
                <>
                  {item.error && <p className="text-destructive">{refusal(t, item.error)}</p>}
                  {!item.error && openedAt - item.createdAt > STALE_MS && <p className="text-warning">{t("stale")}</p>}
                  <audio controls preload="metadata" src={urls[item.clientId]} className="h-10 w-full" aria-label={t("play")} />
                </>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive max-md:h-11"
                  onClick={async () => {
                    await removePending(item.clientId);
                    toast({ title: t("discardedWaiting") });
                  }}
                >
                  <Trash2 aria-hidden="true" />
                  {t("discardWaiting")}
                </Button>
                {item.memberId === memberId && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="max-md:h-11"
                    onClick={async () => {
                      await addPending({ ...item, error: undefined });
                      await uploadPending();
                      const uploaded = !(await listPending()).some((p) => p.clientId === item.clientId);
                      toast(uploaded ? { title: t("uploaded") } : { variant: "error", title: t("stillWaiting") });
                    }}
                  >
                    <RotateCw aria-hidden="true" />
                    {t("retryUpload")}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
