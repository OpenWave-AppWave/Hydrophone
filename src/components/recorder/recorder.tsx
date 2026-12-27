"use client";

import { cn } from "cn";
import { CloudOff, Mic, RotateCw, Square, Trash2, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { AudioPlayer } from "@/components/audio-player";
import { micLock, micUsers } from "@/components/mic-lock";
import { SteadyList } from "@/components/steady-list";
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
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { isSecondPress, type Press, pressOf } from "@/lib/second-press";
import { type LiveHandle, type LiveRefusal, mintLive, openLive } from "./live";
import { type FinishAnswer, LivePanel, type Panel, type ReviewData } from "./live-panel";
import { addPending, isSending, listPending, type Pending, QUEUE_EVENT, recoverPieces, removePending, startUploads, uploadNow, uploadPending, type VoiceParent } from "./queue";

// The first type this browser records: WebM/Opus in Chrome, Android, Firefox and Safari 18.4+; MP4/AAC on older Safari
// and iOS; Ogg/Opus as a last resort.
export const MIME_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"];
const MAX_MS = 10 * 60 * 1000;
const WARN_MS = 9 * 60 * 1000;
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const PARENT = /^\/(people|companies|deals)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/;
const TYPES = { people: "person", companies: "company", deals: "deal" } as const;

/** The record whose page is open (the note belongs to it), or null for the Voice inbox. */
export function parentOf(pathname: string): VoiceParent | null {
  const match = pathname.match(PARENT);
  return match ? { type: TYPES[match[1] as keyof typeof TYPES], id: match[2] } : null;
}

/** Why the server refused a recording (it stays on the device). */
const REFUSALS = ["audio_too_large", "audio_unsupported", "recording_too_large", "not_found"] as const;
export const refusal = (t: (key: `refused.${(typeof REFUSALS)[number] | "invalid"}`) => string, error: string) =>
  t(`refused.${REFUSALS.find((r) => r === error) ?? "invalid"}`);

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
  // 011: the live preview, its final commit after Stop, and whether the app went to the background or lost the mic.
  live: LiveHandle | null;
  liveStop: ReturnType<LiveHandle["stop"]> | null;
  interrupted: boolean;
  // Sign-out: stops it as an interruption does; settles once it is in the queue.
  leave: () => Promise<unknown>;
  kept: PromiseWithResolvers<boolean>;
};
// A finished non-note result keeps its recording in memory for "Save as note instead" until the panel closes.
type Kept = { item: Pending; sessionId: string };

/** The FR-020 notice for a refused live session; null when live voice is simply off or not set up. */
const refusalKey = (refusal: LiveRefusal) =>
  refusal.error === "live_off" || refusal.reason === "no_key" || refusal.error === "unauthorized" || refusal.error === "invalid"
    ? null
    : refusal.error === "live_used_up"
      ? "refused.live_used_up"
      : refusal.reason === "zdr"
        ? "refused.zdr"
        : refusal.error === "quota_exceeded" || refusal.error === "rate_limited"
          ? (`refused.${refusal.error}` as const)
          : "refused.connection";
/** The FR-005 notice for a live preview lost during the recording (relay codes name the reason). */
const lostKey = (reason: string) => (reason === "access_denied" || reason === "quota_exceeded" || reason === "rate_limited" ? (`refused.${reason}` as const) : "lost");

/**
 * The microphone, on every signed-in page: a 56 px floating button on phones, a button in the top bar from `md`. Records
 * up to 10 minutes (warning at 9) with elapsed time and a level meter, keeps the recording on the device and uploads it.
 */
export function VoiceControls({ memberId, blocked = false }: { memberId: string; blocked?: boolean }) {
  const t = useTranslations("voice");
  const tRoot = useTranslations();
  const format = useFormatter();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const [state, setState] = useState<"idle" | "starting" | "recording" | "saving">("idle");
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState("");
  const [pending, setPending] = useState<Pending[]>([]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const kept = useRef<Kept | null>(null);
  const panelRoot = useRef<HTMLDivElement>(null);
  const session = useRef<Session | null>(null);
  // The press that swapped the buttons (Record for Discard and Stop, or back), and when they swapped.
  const swap = useRef<Press | null>(null);
  const swapped = () => {
    if (swap.current) swap.current.at = performance.now();
  };
  const meter = useRef<HTMLSpanElement>(null);
  const micButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);

  const recovered = useEffectEvent((count: number) => {
    if (count > 0) toast({ title: tRoot("recordings.recorder.recovered", { count }) });
  });

  const refreshList = useCallback(() => {
    listPending().then(setPending, () => setPending([]));
  }, []);

  // Waiting recordings leave the device when the page opens, when it is back online or shown, and with backoff.
  useEffect(() => {
    if (!("indexedDB" in window)) return;
    refreshList();
    window.addEventListener(QUEUE_EVENT, refreshList);
    // 012: a conversation recording a crash or a dead battery cut short waits for upload like any other.
    void recoverPieces(memberId).then(recovered, () => {});
    const stop = startUploads(memberId, () => router.refresh());
    return () => {
      window.removeEventListener(QUEUE_EVENT, refreshList);
      stop();
    };
  }, [memberId, refreshList, router]);

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      session.current?.recorder.stop();
    };
  }, []);
  useEffect(() => {
    if (state === "recording") stopButton.current?.focus();
  }, [state]);

  /** 011: the live preview next to the recording; any refusal or failure leaves the 005 recording as it is. */
  async function startLive(s: Session, source: MediaStreamAudioSourceNode) {
    const mint = await mintLive(s.parent);
    if (session.current !== s) {
      if (mint.ok) void fetch(`/api/voice/live/${mint.sessionId}/finish`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "", audioSeconds: 0, end: "discarded" }) });
      return;
    }
    if (!mint.ok) {
      const key = refusalKey(mint);
      if (key) {
        setPanel({ stage: "recording", view: null, notice: t(`live.${key}`) });
        setStatus(t(`live.${key}`));
      }
      return;
    }
    setPanel({ stage: "recording", view: { status: "connecting", segments: [], partial: "", proposals: [], llm: true, secondsLeft: mint.secondsLeft } });
    const notice = (text: string) => {
      setPanel((p) => p && { ...p, notice: text });
      setStatus(text);
    };
    try {
      s.live = await openLive(mint, s.audio, source, {
        view: (view) => setPanel((p) => p && { ...p, view }),
        ready: () => setStatus(t("live.started")),
        lost: (reason) => notice(t(`live.${lostKey(reason)}`)),
        limit: () => notice(t("live.limit")),
      });
    } catch {
      // The worklet could not load (an old browser, a blocked module): batch with the reason.
      void fetch(`/api/voice/live/${mint.sessionId}/finish`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "", audioSeconds: 0, end: "fallback" }) });
      setPanel((p) => p && { ...p, view: p.view && { ...p.view, status: "lost" } });
      return notice(t("live.refused.connection"));
    }
    if (session.current !== s || s.recorder.state !== "recording") s.live.close(s.discard);
  }

  /** The live result after Stop (≤ 20 s; afterwards the recording is a note and the upload waits for the final run). */
  async function finishLive(sessionId: string, text: string, audioSeconds: number): Promise<FinishAnswer | null> {
    try {
      const response = await fetch(`/api/voice/live/${sessionId}/finish`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, audioSeconds }), signal: AbortSignal.timeout(20_000) });
      const answer = (await response.json()) as FinishAnswer & { ok?: boolean };
      return answer.ok ? answer : null;
    } catch {
      return null;
    }
  }

  /** The 006 review of the note a live session saved, in the panel. */
  async function loadReview(sessionId: string) {
    setPanel((p) => p && { ...p, stage: "note", review: { status: "loading" } });
    try {
      const response = await fetch(`/api/voice/live/${sessionId}/review`);
      const data = (await response.json()) as ReviewData & { ok: boolean; status: string };
      if (!data.ok) throw new Error("review");
      setPanel((p) => p && { ...p, review: data.status === "proposed" ? { status: "ready", data } : { status: data.status === "pending" ? "later" : "none" } });
      setStatus(t("live.summary", { count: data.status === "proposed" ? data.proposals.length : 0 }));
    } catch {
      setPanel((p) => p && { ...p, review: { status: "later" } });
    }
  }

  async function save(s: Session) {
    if (!s.chunks.length) {
      s.live?.close();
      setPanel(null);
      setState("idle");
      setStatus(t("empty"));
      return toast({ variant: "error", title: t("empty") });
    }
    const durationMs = Math.min(Date.now() - s.started, MAX_MS);
    const item: Pending = { clientId: crypto.randomUUID(), memberId, blob: new Blob(s.chunks, { type: s.recorder.mimeType }), durationMs, parent: s.parent, createdAt: Date.now() };
    setState("saving");
    setStatus(t("saving"));
    // 011: a live recording that kept its preview to the end: a note with its transcript, or a command or question.
    if (s.live && !s.interrupted) {
      const stopped = await (s.liveStop ?? s.live.stop());
      if (stopped.ok) {
        setPanel((p) => p && { ...p, stage: "finishing" });
        setStatus(t("live.finishing"));
        const answer = await finishLive(s.live.sessionId, stopped.text, stopped.audioSeconds);
        if (answer && answer.intent !== "note") {
          kept.current = { item, sessionId: s.live.sessionId };
          setPanel((p) => p && { ...p, stage: "result", result: answer });
          setState("idle");
          // One announcement of the result (FR-023); navigation and search open the server-built path.
          if (answer.intent === "navigate" && "href" in answer) {
            setStatus(t("live.opening", { name: answer.page ? tRoot(`nav.${answer.page as "home"}`) : answer.label }));
            router.push(answer.href);
          } else if (answer.intent === "search") {
            setStatus(t("live.searching", { list: t(`live.lists.${answer.list}`), text: answer.text }));
            router.push(answer.href);
          } else if (answer.intent === "question") {
            const a = answer.answer;
            const when = a.values.date && a.values.date !== "none" ? format.dateTime(new Date(String(a.values.date)), { dateStyle: "medium", timeStyle: "short" }) : "";
            setStatus(a.key === "choice" ? tRoot("voice.answers.choice") : tRoot(`voice.answers.${a.key}`, { ...a.values, when }));
          } else setStatus(t(answer.intent === "navigate" ? "live.choose" : "live.unsupported"));
          return;
        }
        item.liveSessionId = s.live.sessionId;
      }
    }
    if (!item.liveSessionId) setPanel(null);
    try {
      await addPending(item);
      s.kept.resolve(true);
    } catch {
      // A full device: the recording exists only in this tab, so send it at once.
      const sent = await uploadNow(item);
      s.kept.resolve(sent === "uploaded");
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
    const message = !stored ? t(item.liveSessionId ? "live.saved" : "uploaded") : stored.error ? refusal(t, stored.error) : t("savedOffline");
    toast({ title: message, variant: stored?.error ? "error" : undefined });
    if (item.liveSessionId && !stored) return loadReview(item.liveSessionId);
    if (item.liveSessionId) setPanel((p) => p && { ...p, stage: "note", review: { status: "offline" } });
    setStatus(message);
  }

  /** "Save as note instead" (FR-016): the kept recording goes up as a note with its live transcript; 006 extracts. */
  async function saveAsNote() {
    const k = kept.current;
    if (!k) return;
    kept.current = null;
    setPanel(null);
    const marked = await fetch(`/api/voice/live/${k.sessionId}/as-note`, { method: "POST" }).then((r) => r.ok, () => false);
    const item: Pending = { ...k.item, ...(marked && { liveSessionId: k.sessionId }) };
    try {
      await addPending(item);
    } catch {
      await uploadNow(item);
    }
    await uploadPending();
    toast({ title: t("live.savedAsNote") });
    setStatus(t("live.savedAsNote"));
    router.refresh();
  }

  function closePanel() {
    // The kept recording of a command or question is discarded with the panel.
    kept.current = null;
    setPanel(null);
    micButton.current?.focus();
  }

  function finish(s: Session) {
    // Stopped by the 10-minute limit: the live preview gets its final commit like a Stop.
    if (s.live && !s.liveStop && !s.discard && !s.interrupted) s.liveStop = s.live.stop();
    document.removeEventListener("visibilitychange", s.interrupt);
    s.stream.getTracks().forEach((track) => track.stop());
    micLock.release("record");
    cancelAnimationFrame(s.frame);
    clearInterval(s.timer);
    void s.audio.close();
    session.current = null;
    swapped();
    setElapsed(0);
    if (s.discard) {
      micUsers.delete(s.leave);
      s.kept.resolve(true);
      setPanel(null);
      setState("idle");
      setStatus(t("discarded"));
      micButton.current?.focus();
      return;
    }
    void save(s).finally(() => {
      micUsers.delete(s.leave);
      s.kept.resolve(true);
    });
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setStatus(t("unsupported"));
      return toast({ variant: "error", title: t("unsupported") });
    }
    // 014: the assistant may hold the microphone.
    if (!micLock.take("record")) return;
    setState("starting");
    kept.current = null;
    setPanel(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      micLock.release("record");
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      const message = denied ? t("denied") : t("noMicrophone");
      setState("idle");
      setStatus(message);
      return toast({ variant: "error", title: message });
    }
    // The page was left while the browser asked.
    if (gone.current) {
      micLock.release("record");
      return stream.getTracks().forEach((track) => track.stop());
    }
    const mimeType = MIME_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
    // 64 kbit/s: a 10-minute note stays near 5 MB, below the 12 MB upload limit.
    const recorder = new MediaRecorder(stream, { ...(mimeType && { mimeType }), audioBitsPerSecond: 64_000 });
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    const source = audio.createMediaStreamSource(stream);
    source.connect(analyser);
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
      live: null,
      liveStop: null,
      interrupted: false,
      kept: Promise.withResolvers(),
      leave: () => {
        if (recorder.state === "recording") {
          s.interrupted = true;
          s.live?.close();
          recorder.stop();
        }
        return s.kept.promise;
      },
      // The app went to the background, or the system took the microphone (a call): keep what was recorded. The live
      // socket closes at the same moment; the note is then transcribed by batch.
      interrupt: () => {
        if (document.visibilityState === "visible" && stream.getAudioTracks().every((track) => track.readyState === "live" && !track.muted)) return;
        if (recorder.state !== "recording") return;
        s.interrupted = true;
        s.live?.close();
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
      const level = Math.min(1, Math.sqrt(sum / samples.length) * 4);
      if (meter.current) meter.current.style.transform = `scaleX(${level})`;
      // 011: the live panel's orb and level bar follow the same level (one CSS variable, once per frame).
      panelRoot.current?.style.setProperty("--level", level.toFixed(3));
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
    micUsers.add(s.leave);
    recorder.start(1000);
    s.frame = requestAnimationFrame(draw);
    swapped();
    setState("recording");
    setStatus(t("recording"));
    // Offline: no token is requested and the recorder works exactly as in 005 (US5-4).
    if (navigator.onLine && typeof AudioWorkletNode !== "undefined") void startLive(s, source);
  }

  function stop(discard = false) {
    const s = session.current;
    if (!s || s.recorder.state !== "recording") return;
    s.discard = discard;
    if (discard) s.live?.close(true);
    else if (s.live) s.liveStop = s.live.stop();
    s.recorder.stop();
  }

  const recording = state === "recording";
  return (
    // 014: placed by the voice dock (fixed, next to the Assistant button).
    <div className="flex items-center gap-2">
      {/* 011: positioned on its own (fixed), above the dock on every width. */}
      {panel && <LivePanel panel={panel} root={panelRoot} onClose={closePanel} onSaveAsNote={saveAsNote} />}
      {/* A live region without role=status: toasts already carry that role and repeat the outcome visibly. */}
      <p aria-live="polite" className="sr-only">
        {status}
      </p>
      {pending.length > 0 && !recording && <WaitingNotes pending={pending} memberId={memberId} />}
      {recording ? (
        <div className="surface-float flex items-center gap-3 py-1.5 pr-1.5 pl-4 lg:py-0.5 lg:pr-0.5">
          <span aria-hidden="true" className="relative size-2.5 shrink-0">
            <span className="absolute inset-0 bg-destructive" />
          </span>
          <span className="text-sm font-medium tabular-nums">
            <span className="sr-only">{t("elapsed")} </span>
            {clock(elapsed)}
          </span>
          <span aria-hidden="true" className="h-1.5 w-12 overflow-hidden bg-muted sm:w-16">
            <span ref={meter} className="block h-full origin-left scale-x-0 bg-brand-ink transition-transform duration-[120ms] motion-reduce:transition-none" />
          </span>
          {elapsed >= WARN_MS && <span className="text-xs font-medium text-warning">{t("oneMinuteLeftShort")}</span>}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("discard")}
            title={t("discard")}
            onClick={(event) => {
              if (isSecondPress(swap.current, event)) return;
              swap.current = pressOf(event);
              stop(true);
            }}
            className="max-md:size-11"
          >
            <X aria-hidden="true" />
          </Button>
          <Button
            ref={stopButton}
            type="button"
            variant="destructive"
            size="icon"
            onClick={(event) => {
              // Only the second click on Record, which these two have just replaced, is ever held back.
              if (isSecondPress(swap.current, event)) return;
              swap.current = pressOf(event);
              stop();
            }}
            className="size-11 lg:size-8"
          >
            <Square aria-hidden="true" className="fill-current" />
            <span className="sr-only">{t("stop")}</span>
          </Button>
        </div>
      ) : (
        <Button
          ref={micButton}
          type="button"
          onClick={(event) => {
            if (isSecondPress(swap.current, event)) return;
            swap.current = pressOf(event);
            void start();
          }}
          pending={state !== "idle"}
          disabled={blocked}
          title={blocked ? t("assistantBusy") : undefined}
          aria-label={t("record")}
          className="size-14 lg:h-8 lg:w-auto lg:px-3 [&_svg:not([class*='size-'])]:size-6 lg:[&_svg:not([class*='size-'])]:size-4"
        >
          {state === "idle" && <Mic aria-hidden="true" />}
          <span className="max-lg:sr-only">{t(state === "idle" ? "recordShort" : state === "starting" ? "starting" : "saving")}</span>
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
  return (
    <Sheet open={open} onOpenChange={(next) => setOpenedAt(next ? Date.now() : 0)}>
      <Button
        type="button"
        variant="secondary"
        onClick={() => setOpenedAt(Date.now())}
        className={cn("surface-float h-11 px-3 lg:h-8", pending.some((p) => p.error || p.memberId !== memberId) && "text-destructive")}
      >
        <CloudOff aria-hidden="true" />
        {t("waiting", { count: pending.length })}
      </Button>
      <SheetContent side="right" className="w-full gap-4 p-5 sm:max-w-md">
        <SheetHeader className="p-0">
          <SheetTitle>{t("waitingTitle")}</SheetTitle>
          <SheetDescription>{t("waitingBody")}</SheetDescription>
        </SheetHeader>
        <SteadyList className="min-h-0 overflow-y-auto">
          <ul className="grid gap-3">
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
                    <WaitingPlayer item={item} />
                  </>
                )}
                <div className="flex justify-end gap-2">
                  <DiscardWaiting item={item} />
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
        </SteadyList>
      </SheetContent>
    </Sheet>
  );
}

/**
 * Plays a waiting recording while the list is open; its URL lives as long as its row, so a change of the list does not
 * stop it. The app's player: the browser's own one draws itself cut off while the sheet slides in.
 */
function WaitingPlayer({ item }: { item: Pending }) {
  const t = useTranslations("voice");
  const format = useFormatter();
  const [url] = useState(() => URL.createObjectURL(item.blob));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return <AudioPlayer id={`waiting-${item.clientId}`} src={url} label={t("recordingFrom", { date: format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" }) })} durationS={item.durationMs / 1000} />;
}

/** Asks first: the only copy of the recording is on this device. */
function DiscardWaiting({ item }: { item: Pending }) {
  const t = useTranslations();
  const format = useFormatter();
  const toast = useToast();
  const opened = useRef<Press | null>(null);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className="text-destructive max-md:h-11" onClick={(event) => (opened.current = pressOf(event))}>
          <Trash2 aria-hidden="true" />
          {t("voice.discardWaiting")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("voice.discardWaitingTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("voice.discardWaitingBody", { date: format.dateTime(new Date(item.createdAt), { dateStyle: "medium", timeStyle: "short" }), length: clock(item.durationMs) })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={async (event) => {
              // The second click of a double click on "Discard" may land here: the question was not read yet.
              if (isSecondPress(opened.current, event)) return event.preventDefault();
              const sent = isSending(item.clientId);
              const removed = await removePending(item.clientId).then(() => true, () => false);
              toast(removed ? { title: t(sent ? "voice.discardedSending" : "voice.discardedWaiting") } : { variant: "error", title: t("voice.notDiscarded") });
            }}
          >
            {t("voice.discard")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
