"use client";

import { useTranslations } from "next-intl";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { micLock, micUsers } from "@/components/mic-lock";
import { type LiveMint, type LiveRefusal } from "@/components/recorder/live";
import { parentOf } from "@/components/recorder/recorder";
import { type AssistantCard, assistantEvent, type AssistantEvent, type EndReason, type PendingView } from "@/lib/assistant/events";
import type { Engine, FallbackReason } from "@/lib/assistant/realtime";
import { type Listening, openListening, type RealtimeEvent, SILENCE_MS } from "./listen";
import { createPlayback, createStreamPlayback, earcon, loadWorklet, type Playback, type StreamPlayback } from "./playback";

/**
 * 014: the conversation in the browser (FR-002–FR-008, FR-026, FR-027, FR-034, FR-035): opening in the tap, the state
 * machine (connecting → listening ⇄ thinking → speaking → listening …, ended), the NDJSON turn reader, speech, the
 * microphone gate, the end conditions and the wake lock. The transcript lives in React state only (FR-009).
 */
export type Phase = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "typed" | "ended";
export type Item = { id: string; role: "member" | "assistant"; text: string; partial?: boolean; cards: AssistantCard[] };
export type Notice = { key: string; values?: Record<string, string | number>; tone?: "warning" | "error"; link?: "integrations" };
type Opened = {
  ok: true;
  conversationId: string;
  mode: "voice" | "typed";
  // 015: the engine the server chose; `fallback` when the saved fast mode was unavailable.
  engine?: Engine;
  fallback?: FallbackReason;
  live: LiveMint | null;
  liveRefusal?: LiveRefusal;
  tts: { available: true; sampleRate: number } | { available: false; reason: string };
  turnsLeft: number;
};

export const SPEAK_KEY = "hydrophone.assistant.speak";
export const MAX_TYPED = 500;
const GATE_REOPEN_MS = 250;
const TURN_TIMEOUT_MS = 40_000;
// 015: a realtime turn whose answer never comes (or a goodbye never spoken) does not leave the panel waiting.
const REALTIME_WAIT_MS = 15_000;

function speakPreference(mode: "voice" | "typed") {
  try {
    const stored = JSON.parse(localStorage.getItem(SPEAK_KEY) ?? "{}") as Record<string, unknown>;
    return typeof stored[mode] === "boolean" ? (stored[mode] as boolean) : mode === "voice";
  } catch {
    return mode === "voice";
  }
}
function rememberSpeak(mode: "voice" | "typed", value: boolean) {
  try {
    const stored = JSON.parse(localStorage.getItem(SPEAK_KEY) ?? "{}") as Record<string, unknown>;
    localStorage.setItem(SPEAK_KEY, JSON.stringify({ ...stored, [mode]: value }));
  } catch {
    // Storage blocked: the switch still works for this conversation.
  }
}

const liveReason = (code: string) => (["live_off", "live_used_up", "live_unavailable", "microphone", "timeout", "closed"].includes(code) ? code : "other");
/** A refused mint: `live_unavailable` names its cause (no transcription key, ZDR not confirmed). */
const refusalReason = (refusal: LiveRefusal) =>
  refusal.error === "live_unavailable" && (refusal.reason === "no_key" || refusal.reason === "zdr") ? refusal.reason : liveReason(refusal.error);
const post = (url: string, body: unknown, keepalive = false) => fetch(url, { method: "POST", keepalive, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Reads NDJSON events as they arrive; malformed lines are skipped. */
async function readEvents(response: Response, on: (event: AssistantEvent) => void) {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    const lines = buffer.split("\n");
    buffer = done ? "" : lines.pop()!;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = assistantEvent.safeParse(JSON.parse(line));
        if (parsed.success) on(parsed.data);
      } catch {
        // A cut line: skipped.
      }
    }
    if (done) return;
  }
}

export function useConversation() {
  const t = useTranslations("assistant");
  const router = useRouter();
  const pathname = usePathname();
  const [phase, setPhase] = useState<Phase>("idle");
  const [mode, setMode] = useState<"voice" | "typed" | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [pending, setPending] = useState<PendingView | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [announce, setAnnounce] = useState("");
  const [turnsLeft, setTurnsLeft] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [speakOn, setSpeakOn] = useState(false);
  const [listening, setListening] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [speech, setSpeech] = useState<{ available: boolean; reason?: string }>({ available: false });
  const [engine, setEngine] = useState<Engine | null>(null);
  // 015 (FR-025): why the conversation switched to the standard engine, shown apart from the passing notices.
  const [fallback, setFallback] = useState<FallbackReason | null>(null);

  const r = useRef({
    id: null as string | null,
    // Which opening or ending is the latest: what an older one still waits for (an answer, the microphone) is dropped.
    run: 0,
    audio: null as AudioContext | null,
    stream: null as MediaStream | null,
    listen: null as Listening | null,
    playback: null as Playback | null,
    sampleRate: 24_000,
    wake: null as WakeLockSentinel | null,
    phase: "idle" as Phase,
    mode: null as "voice" | "typed" | null,
    speakOn: false,
    pathname: "",
    turnPath: "",
    pending: null as PendingView | null,
    heardSent: null as string | null,
    endAfterSpeech: null as EndReason | null,
    level: null as HTMLElement | null,
    reopen: 0,
    silence: 0,
    seq: 0,
    busy: false,
    queued: null as string | null,
    send: null as ((text: string, via: "voice" | "typed", item?: string) => Promise<void>) | null,
    // Read in callbacks made before the latest render (listening, playback).
    ttsOk: false,
    // 015: the realtime engine's state in the browser (FR-007, FR-016, FR-017, FR-025).
    engine: "cascaded" as Engine,
    rtPlay: null as StreamPlayback | null,
    response: null as string | null,
    heardAudio: false,
    answer: null as string | null,
    answerText: "",
    wait: 0,
  });
  const [conversationId, setConversationId] = useState<string | null>(null);
  useEffect(() => {
    r.current.pathname = pathname;
  }, [pathname]);

  const attachOrb = useCallback((el: HTMLElement | null) => {
    r.current.level = el;
  }, []);
  const go = useCallback((next: Phase) => {
    r.current.phase = next;
    setPhase(next);
  }, []);
  const setLevel = useCallback((value: number) => r.current.level?.style.setProperty("--level", value.toFixed(3)), []);
  const say = useCallback((text: string) => setAnnounce((a) => (a === text ? `${text} ` : text)), []);
  const resting = useCallback(() => (r.current.listen?.live ? "listening" : "typed") as Phase, []);

  /** Lets go of the microphone, the socket, the speech and the screen. */
  const release = useCallback(() => {
    const s = r.current;
    s.run += 1;
    window.clearTimeout(s.silence);
    window.clearTimeout(s.reopen);
    window.clearTimeout(s.wait);
    s.listen?.close();
    s.listen = null;
    s.playback?.stop();
    // Bound to this conversation's id: the next conversation on this page gets its own.
    s.playback = null;
    s.rtPlay?.stop();
    s.stream?.getTracks().forEach((track) => track.stop());
    s.stream = null;
    void s.wake?.release().catch(() => undefined);
    s.wake = null;
    micLock.release("assistant");
    if ("audioSession" in navigator) (navigator as Navigator & { audioSession: { type: string } }).audioSession.type = "auto";
  }, []);

  /** Ends the conversation (FR-008): everything closes, the server charges, the transcript stays. Settles when the server knows. */
  const end = useCallback(
    async (reason: EndReason) => {
      const s = r.current;
      if (s.phase === "idle" || s.phase === "ended") return;
      release();
      // Ended before the server answered: whoever waits for the answer closes what it opened.
      if (!s.id) return go("idle");
      if (s.audio) earcon(s.audio, "ended");
      const told = post(`/api/assistant/${s.id}/end`, { reason }, true).catch(() => undefined);
      s.pending = null;
      setPending(null);
      setListening(false);
      setLevel(0);
      setNotice({ key: `endReasons.${reason}` });
      say(t("announce.ended"));
      go("ended");
      await told;
    },
    [go, release, say, setLevel, t],
  );

  const reportHeard = useCallback(() => {
    const s = r.current;
    // 015 (SR-004): in realtime the relay reports the read-back, after checking its words.
    if (s.engine === "realtime" || !s.id || !s.pending || s.heardSent === s.pending.id) return;
    s.heardSent = s.pending.id;
    void post(`/api/assistant/${s.id}/heard`, { pendingId: s.pending.id }).catch(() => undefined);
  }, []);

  /** After speech (or with none): the gate reopens 250 ms later, the read-back counts as heard, the orb listens. */
  const afterSpeech = useCallback(() => {
    const s = r.current;
    window.clearTimeout(s.reopen);
    s.reopen = window.setTimeout(() => {
      s.listen?.gate(false);
      setLevel(0);
      reportHeard();
      if (s.endAfterSpeech) return end(s.endAfterSpeech);
      if (s.phase === "speaking" || s.phase === "thinking") go(resting());
    }, GATE_REOPEN_MS);
  }, [end, go, reportHeard, resting, setLevel]);

  const ttsFailed = useCallback(
    (reason: string) => {
      r.current.ttsOk = false;
      setSpeech({ available: false, reason });
      setNotice({ key: "notices.ttsOff", values: { reason: t(`ttsReasons.${reason}`) }, tone: "warning" });
      afterSpeech();
    },
    [afterSpeech, t],
  );

  const ensurePlayback = useCallback(async () => {
    const s = r.current;
    if (s.playback || !s.audio || !s.id) return s.playback;
    await loadWorklet(s.audio);
    const node = new AudioWorkletNode(s.audio, "assistant-playback", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.connect(s.audio.destination);
    s.playback = createPlayback(s.audio, node, s.id, s.sampleRate, {
      start: () => {
        s.listen?.gate(true);
        go("speaking");
      },
      drained: afterSpeech,
      level: setLevel,
      failed: ttsFailed,
    });
    return s.playback;
  }, [afterSpeech, go, setLevel, ttsFailed]);

  const addItem = useCallback((item: Omit<Item, "id">) => {
    const id = `i${++r.current.seq}`;
    setItems((list) => [...list, { ...item, id }]);
    return id;
  }, []);
  const updateItem = useCallback((id: string, change: (item: Item) => Item) => setItems((list) => list.map((i) => (i.id === id ? change(i) : i))), []);

  /** One turn (FR-004): the NDJSON events become bubbles, cards, navigation, the pending change and speech. */
  const sendTurn = useCallback(
    async (text: string, via: "voice" | "typed", memberItem?: string) => {
      const s = r.current;
      if (!s.id || s.phase === "ended") return;
      if (s.busy) {
        // One typed turn waits for the current one (spec edge case); a voice turn meanwhile is dropped.
        if (via === "typed") {
          s.queued = text;
          setNotice({ key: "notices.queued" });
        }
        return;
      }
      s.busy = true;
      setBusy(true);
      if (memberItem) updateItem(memberItem, (i) => ({ ...i, text, partial: false }));
      else addItem({ role: "member", text, cards: [] });
      if (via === "voice" && s.audio) earcon(s.audio, "heard");
      s.listen?.gate(true);
      s.turnPath = s.pathname;
      s.endAfterSpeech = null;
      go("thinking");
      const answer = addItem({ role: "assistant", text: "", cards: [] });
      const speaking = s.speakOn && s.ttsOk;
      let spoke = false;
      let ended: EndReason | undefined;
      let answerText = "";
      try {
        const parent = parentOf(s.pathname);
        const response = await fetch(`/api/assistant/${s.id}/turn`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text, via, page: parent }),
          signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
        });
        if (!response.ok) {
          const error = ((await response.json().catch(() => ({}))) as { error?: string }).error ?? "bad_response";
          if (error === "not_found") {
            setItems((list) => list.filter((i) => i.id !== answer));
            setNotice({ key: "notices.lost", tone: "error" });
            end("error");
          } else setNotice({ key: "notices.sendFailed", values: { code: error }, tone: "error" });
        } else {
          const playback = speaking ? await ensurePlayback() : null;
          await readEvents(response, (event) => {
            switch (event.type) {
              case "tool":
                setNotice({ key: "notices.thinking" });
                return;
              case "card":
                updateItem(answer, (i) => ({ ...i, cards: [...i.cards, event.card] }));
                if (event.card.kind === "applied") say(t("announce.saved"));
                if (event.card.kind === "cancelled" && event.card.reason === "cancelled") say(t("announce.cancelled"));
                if (event.card.kind === "applied" || event.card.kind === "cancelled") {
                  s.pending = null;
                  setPending(null);
                }
                return;
              case "navigate":
                // The member opened another page since the turn began: the link card stays, no jump (spec edge case).
                if (r.current.pathname === s.turnPath) router.push(event.href);
                return;
              case "pending":
                s.pending = event.pending;
                s.heardSent = null;
                setPending(event.pending);
                say(event.pending.readback);
                return;
              case "say":
                answerText = answerText ? `${answerText} ${event.text}` : event.text;
                updateItem(answer, (i) => ({ ...i, text: answerText }));
                if (playback && !playback.failed && event.speak) {
                  spoke = true;
                  playback.queue(event.seq);
                }
                return;
              case "error":
                if (event.code === "not_found") {
                  setNotice({ key: "notices.lost", tone: "error" });
                  ended = "error";
                }
                return;
              case "done":
                setTurnsLeft(event.turnsLeft);
                ended = event.ended ?? ended;
                return;
            }
          });
          setNotice((n) => (n?.key === "notices.thinking" || n?.key === "notices.queued" ? null : n));
        }
      } catch {
        setNotice({ key: "notices.sendFailed", values: { code: "unreachable" }, tone: "error" });
      } finally {
        s.busy = false;
        setBusy(false);
      }
      // FR-037: each answer once; spoken answers get the short note instead.
      if (spoke) say(t("announce.spoken"));
      else if (answerText) say(answerText);
      setItems((list) => list.filter((i) => i.id !== answer || i.text || i.cards.length));
      if (r.current.phase === "ended") return;
      if (ended) {
        if (spoke && s.playback && !s.playback.failed) {
          s.endAfterSpeech = ended;
          s.playback.end();
        } else end(ended);
        return;
      }
      if (spoke && s.playback && !s.playback.failed) s.playback.end();
      else afterSpeech();
      if (s.queued !== null) {
        const next = s.queued;
        s.queued = null;
        void s.send?.(next, "typed");
      }
    },
    [addItem, afterSpeech, end, ensurePlayback, go, router, say, t, updateItem],
  );
  useEffect(() => {
    r.current.send = sendTurn;
  }, [sendTurn]);

  const partialItem = useRef<string | null>(null);

  /** 015: the realtime answer's bubble, made on its first caption or card. */
  const answerItem = useCallback(() => {
    const s = r.current;
    s.answer ??= addItem({ role: "assistant", text: "", cards: [] });
    return s.answer;
  }, [addItem]);

  /** 015 (FR-016): the realtime response played to the end: the relay may listen again, and so may the gate. */
  const realtimeDrained = useCallback(() => {
    const s = r.current;
    if (s.response && s.rtPlay) s.listen?.report({ type: "played", responseId: s.response, playedMs: Math.min(600_000, s.rtPlay.heardMs()) });
    afterSpeech();
  }, [afterSpeech]);

  const ensureStream = useCallback(() => {
    const s = r.current;
    if (s.rtPlay || !s.audio) return s.rtPlay;
    const node = new AudioWorkletNode(s.audio, "assistant-playback", { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
    node.connect(s.audio.destination);
    s.rtPlay = createStreamPlayback(s.audio, node, {
      start: () => {
        window.clearTimeout(s.wait);
        s.listen?.gate(true);
        go("speaking");
      },
      drained: realtimeDrained,
      level: setLevel,
    });
    return s.rtPlay;
  }, [go, realtimeDrained, setLevel]);

  /** 015 (FR-018, FR-020): the relay switched to 014's engine: one notice, and the unanswered words go to /turn. */
  const toCascaded = useCallback(
    (reason: FallbackReason, retryText?: string) => {
      const s = r.current;
      if (s.engine !== "realtime") return;
      s.engine = "cascaded";
      setEngine("cascaded");
      window.clearTimeout(s.wait);
      if (s.rtPlay?.playing) {
        s.rtPlay.stop();
        afterSpeech();
      }
      setFallback(reason);
      say(t("fallback.notice", { reason: t(`fallback.reasons.${reason}`) }));
      if (retryText) void s.send?.(retryText, "voice");
    },
    [afterSpeech, say, t],
  );

  /** 015: what the relay sends for a realtime response: 014's events (one reducer), its audio and its framing. */
  const onRealtime = useCallback(
    (event: RealtimeEvent) => {
      const s = r.current;
      if (s.phase === "ended") return;
      if (event.type === "engine") return toCascaded(event.reason, event.retryText);
      if (s.engine !== "realtime") return;
      if (event.type === "speak") {
        s.response = event.responseId;
        s.heardAudio = false;
        return;
      }
      if (event.type === "audio") {
        if (!s.speakOn) return;
        ensureStream()?.push(event.data);
        s.heardAudio = true;
        return;
      }
      if (event.type === "spoken") {
        if (event.responseId !== s.response) return;
        if (s.heardAudio && s.rtPlay?.playing) s.rtPlay.end();
        else if (event.ms > 0) {
          // Not played aloud (speech off): the captions were the answer.
          s.listen?.report({ type: "played", responseId: event.responseId, playedMs: 0 });
          afterSpeech();
        }
        return;
      }
      const e = event.event;
      switch (e.type) {
        case "tool":
          setNotice({ key: "notices.thinking" });
          return;
        case "card": {
          const id = answerItem();
          updateItem(id, (i) => ({ ...i, cards: [...i.cards, e.card] }));
          if (e.card.kind === "applied") say(t("announce.saved"));
          if (e.card.kind === "cancelled" && e.card.reason === "cancelled") say(t("announce.cancelled"));
          if (e.card.kind === "applied" || e.card.kind === "cancelled") {
            s.pending = null;
            setPending(null);
          }
          return;
        }
        case "navigate":
          if (r.current.pathname === s.turnPath) router.push(e.href);
          return;
        case "pending":
          s.pending = e.pending;
          setPending(e.pending);
          if (!e.pending.requiresTap || s.heardSent !== e.pending.id) say(e.pending.readback);
          s.heardSent = e.pending.id;
          return;
        case "say": {
          s.answerText = s.answerText ? `${s.answerText} ${e.text}` : e.text;
          const id = answerItem();
          const text = s.answerText;
          updateItem(id, (i) => ({ ...i, text }));
          setNotice((n) => (n?.key === "notices.thinking" ? null : n));
          // FR-037: each answer once; spoken answers get the short note instead.
          say(s.heardAudio ? t("announce.spoken") : e.text);
          if (!s.heardAudio && s.phase === "thinking") go(resting());
          return;
        }
        case "error":
          if (e.code === "not_found") {
            setNotice({ key: "notices.lost", tone: "error" });
            end("error");
          }
          return;
        case "done":
          setTurnsLeft(e.turnsLeft);
          if (!e.ended) return;
          // A goodbye is spoken first; a limit ends at once unless something plays.
          if (e.ended === "goodbye" || s.rtPlay?.playing) {
            s.endAfterSpeech = e.ended;
            window.clearTimeout(s.wait);
            s.wait = window.setTimeout(() => end(e.ended!), REALTIME_WAIT_MS);
          } else end(e.ended);
          return;
      }
    },
    [afterSpeech, answerItem, end, ensureStream, go, resting, router, say, t, toCascaded, updateItem],
  );

  /** 015: the member's words of a realtime turn (the relay already took the turn): a bubble, the earcon, thinking. */
  const realtimeTurn = useCallback(
    (text: string, item: string | null) => {
      const s = r.current;
      if (item) updateItem(item, (i) => ({ ...i, text, partial: false }));
      else addItem({ role: "member", text, cards: [] });
      if (s.audio) earcon(s.audio, "heard");
      s.turnPath = s.pathname;
      s.answer = null;
      s.answerText = "";
      go("thinking");
      window.clearTimeout(s.wait);
      s.wait = window.setTimeout(() => {
        if (r.current.phase === "thinking") go(resting());
      }, REALTIME_WAIT_MS);
    },
    [addItem, go, resting, updateItem],
  );

  const startListening = useCallback(
    async (mint: LiveMint, stream: MediaStream, run: number) => {
      const s = r.current;
      setSecondsLeft(mint.secondsLeft);
      const listen = await openListening(mint, s.audio!, stream, {
        ready: () => {
          setListening(true);
          if (s.phase === "connecting" || s.phase === "typed") go("listening");
        },
        partial: (text) => {
          if (!text.trim()) return;
          window.clearTimeout(s.silence);
          if (!partialItem.current) partialItem.current = addItem({ role: "member", text, partial: true, cards: [] });
          else updateItem(partialItem.current, (i) => ({ ...i, text }));
        },
        turn: (text) => {
          const item = partialItem.current;
          partialItem.current = null;
          if (s.engine === "realtime") realtimeTurn(text, item);
          else void s.send?.(text, "voice", item ?? undefined);
        },
        realtime: onRealtime,
        lost: (reason) => {
          setListening(false);
          s.listen = null;
          setNotice({ key: "notices.liveLost", values: { reason: t(`liveReasons.${liveReason(reason)}`) }, tone: "warning" });
          if (s.phase === "listening" || s.phase === "connecting") go("typed");
        },
        limit: () => {
          setListening(false);
          s.listen = null;
          setNotice({ key: "notices.liveLimit", tone: "warning" });
          if (s.phase === "listening") go("typed");
        },
        level: (value) => {
          if (s.phase === "listening") setLevel(value);
        },
      });
      if (s.run !== run) return listen.close();
      s.listen = listen;
    },
    [addItem, go, onRealtime, realtimeTurn, setLevel, t, updateItem],
  );

  /** The microphone and audio session, synchronously inside the tap (FR-002). */
  const takeMicrophone = () => {
    const s = r.current;
    if ("audioSession" in navigator) (navigator as Navigator & { audioSession: { type: string } }).audioSession.type = "play-and-record";
    const media = navigator.mediaDevices?.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }) ?? Promise.reject(new Error("unsupported"));
    micLock.take("assistant");
    void navigator.wakeLock
      ?.request("screen")
      .then((lock) => (s.wake = lock))
      .catch(() => undefined);
    return media;
  };

  const connectVoice = useCallback(
    async (opened: Pick<Opened, "live" | "liveRefusal">, media: Promise<MediaStream>) => {
      const s = r.current;
      const run = s.run;
      if (opened.live) {
        try {
          const stream = await media;
          if (s.run !== run) return stream.getTracks().forEach((track) => track.stop());
          s.stream = stream;
          s.stream.getAudioTracks().forEach((track) => (track.onended = () => end("hidden")));
          await startListening(opened.live, s.stream, run);
          return;
        } catch {
          if (s.run !== run) return;
          void post(`/api/voice/live/${opened.live.sessionId}/finish`, { text: "", audioSeconds: 0, end: "fallback" }, true).catch(() => undefined);
          setNotice({ key: "notices.liveRefused", values: { reason: t("liveReasons.microphone") }, tone: "warning" });
        }
      } else if (opened.liveRefusal) setNotice({ key: "notices.liveRefused", values: { reason: t(`liveReasons.${refusalReason(opened.liveRefusal)}`) }, tone: "warning" });
      void media.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
      micLock.release("assistant");
      s.mode = "typed";
      setMode("typed");
      go("typed");
    },
    [end, go, startListening, t],
  );

  /** Opens a conversation (FR-002, FR-027): voice from a tap, typed from ⌘K or the text field. */
  const start = useCallback(
    (wanted: "voice" | "typed") => {
      const s = r.current;
      if (s.phase !== "idle" && s.phase !== "ended") return setOpen(true);
      if (!navigator.onLine) {
        setOpen(true);
        return setNotice({ key: "offline" });
      }
      // Inside the gesture: the context that plays speech and the microphone request.
      s.audio ??= new AudioContext({ latencyHint: "interactive" });
      void s.audio.resume();
      const media = wanted === "voice" ? takeMicrophone() : null;
      setItems([]);
      setPending(null);
      setNotice(null);
      setTurnsLeft(null);
      setSecondsLeft(null);
      setOpen(true);
      s.mode = wanted;
      setMode(wanted);
      s.speakOn = speakPreference(wanted);
      setSpeakOn(s.speakOn);
      go("connecting");
      s.id = null;
      const run = (s.run += 1);
      const parent = parentOf(s.pathname);
      void (async () => {
        let opened: Opened | { ok: false; error: string };
        try {
          const response = await post("/api/assistant", { mode: wanted, ...(parent && { parentType: parent.type, parentId: parent.id }) });
          opened = (await response.json()) as typeof opened;
        } catch {
          opened = { ok: false, error: "unreachable" };
        }
        if (s.run !== run) {
          void media?.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
          if (opened.ok) void post(`/api/assistant/${opened.conversationId}/end`, { reason: "tap" }, true).catch(() => undefined);
          return;
        }
        if (!opened.ok) {
          void media?.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
          micLock.release("assistant");
          void s.wake?.release().catch(() => undefined);
          s.wake = null;
          const e = opened.error;
          setNotice(e === "assistant_no_key" ? { key: "notices.noKey", link: "integrations", tone: "error" } : { key: e === "assistant_used_up" ? "notices.usedUp" : e === "assistant_busy" ? "notices.busy" : e === "assistant_off" ? "notices.off" : "notices.failed", values: { code: e }, tone: "error" });
          s.id = null;
          go("idle");
          return;
        }
        s.id = opened.conversationId;
        setConversationId(opened.conversationId);
        s.engine = opened.engine ?? "cascaded";
        setEngine(s.engine);
        setFallback(null);
        s.endAfterSpeech = null;
        window.clearTimeout(s.wait);
        s.response = null;
        s.answer = null;
        s.answerText = "";
        s.sampleRate = opened.tts.available ? opened.tts.sampleRate : 24_000;
        s.ttsOk = opened.tts.available;
        // The realtime model speaks itself; text-to-speech matters only for the standard engine.
        setSpeech(opened.tts.available || s.engine === "realtime" ? { available: true } : { available: false, reason: opened.tts.reason });
        if (!opened.tts.available && s.speakOn && s.engine !== "realtime") setNotice({ key: "notices.ttsOff", values: { reason: t(`ttsReasons.${opened.tts.reason}`) }, tone: "warning" });
        setTurnsLeft(opened.turnsLeft);
        if (media) {
          go("connecting");
          await connectVoice(opened, media);
          if (s.run !== run) return;
          say(t(r.current.listen ? "announce.open" : "announce.openTyped"));
          // 015 (US4): the saved fast mode was unavailable: one notice, the conversation runs standard.
          if (opened.fallback) setFallback(opened.fallback);
        } else {
          go("typed");
          say(t("announce.openTyped"));
        }
      })();
    },
    [connectVoice, go, say, t],
  );

  /** "Mów" in a typed conversation: this tap opens the microphone and a new live session (FR-027, FR-031). */
  const switchToVoice = useCallback(() => {
    const s = r.current;
    if (!s.id || s.listen) return;
    s.audio ??= new AudioContext({ latencyHint: "interactive" });
    void s.audio.resume();
    const media = takeMicrophone();
    s.mode = "voice";
    setMode("voice");
    go("connecting");
    const { run } = s;
    void (async () => {
      let opened: Pick<Opened, "live" | "liveRefusal"> = { live: null, liveRefusal: { ok: false, error: "unreachable" } };
      try {
        const response = await post("/api/assistant", { mode: "voice", conversationId: s.id });
        const body = (await response.json()) as { ok: boolean; live?: LiveMint | null; liveRefusal?: LiveRefusal; error?: string };
        opened = body.ok ? { live: body.live ?? null, liveRefusal: body.liveRefusal } : { live: null, liveRefusal: { ok: false, error: body.error ?? "unreachable" } };
      } catch {
        // Unreachable: stays typed with the reason.
      }
      if (s.run !== run) return void media.then((stream) => stream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
      await connectVoice(opened, media);
    })();
  }, [connectVoice, go]);

  /** FR-007: stops speech within 200 ms, skips the turn's remaining sentences and listens again. */
  const interrupt = useCallback(() => {
    const s = r.current;
    if (s.phase !== "speaking") return;
    // 015 (FR-017): the relay cancels the response and cuts its history at what was heard.
    if (s.rtPlay?.playing && s.response) {
      const playedMs = Math.min(600_000, s.rtPlay.heardMs());
      s.rtPlay.stop();
      s.listen?.report({ type: "interrupt", responseId: s.response, playedMs });
    }
    s.playback?.stop();
    window.clearTimeout(s.reopen);
    s.listen?.gate(false);
    setLevel(0);
    // A read-back cut short is not heard: that change takes a tap. With speech switched off the card is read instead.
    if (s.pending && s.speakOn) s.heardSent = s.pending.id;
    if (s.endAfterSpeech) return end(s.endAfterSpeech);
    go(resting());
  }, [end, go, resting, setLevel]);

  const toggleSpeak = useCallback(() => {
    const s = r.current;
    s.speakOn = !s.speakOn;
    setSpeakOn(s.speakOn);
    rememberSpeak(s.mode ?? "typed", s.speakOn);
    if (!s.speakOn) interrupt();
  }, [interrupt]);

  const confirm = useCallback(
    async (pendingId: string) => {
      const s = r.current;
      if (!s.id) return { ok: false as const, error: "not_found" };
      const response = await post(`/api/assistant/${s.id}/confirm`, { pendingId }).catch(() => null);
      const body = ((await response?.json().catch(() => null)) ?? { ok: false, error: "unreachable" }) as { ok: boolean; card?: AssistantCard; error?: string };
      s.pending = null;
      setPending(null);
      const card: AssistantCard = body.ok && body.card ? body.card : { kind: "cancelled", pendingId, reason: body.error && /^[a-z_]+$/.test(body.error) ? body.error : "invalid" };
      setItems((list) => [...list, { id: `i${++s.seq}`, role: "assistant", text: "", cards: [card] }]);
      say(body.ok ? t("announce.saved") : t(`cards.cancelled.${["stale", "not_found", "expired", "not_pending"].includes(body.error ?? "") ? body.error : "invalid"}`));
      return body;
    },
    [say, t],
  );

  const cancel = useCallback(
    async (pendingId: string) => {
      const s = r.current;
      if (!s.id) return;
      await post(`/api/assistant/${s.id}/cancel`, { pendingId }).catch(() => null);
      s.pending = null;
      setPending(null);
      setItems((list) => [...list, { id: `i${++s.seq}`, role: "assistant", text: "", cards: [{ kind: "cancelled", pendingId, reason: "cancelled" }] }]);
      say(t("announce.cancelled"));
    },
    [say, t],
  );

  const undo = useCallback(async (token: string, conversationId: string) => {
    const response = await post(`/api/assistant/${conversationId}/undo`, { token }).catch(() => null);
    return ((await response?.json().catch(() => null)) ?? { ok: false, error: "unreachable" }) as { ok: boolean; error?: string };
  }, []);

  const close = useCallback(() => {
    void end("tap");
    setOpen(false);
  }, [end]);

  // FR-008 silence: 20 s in listening without words.
  useEffect(() => {
    const s = r.current;
    window.clearTimeout(s.silence);
    if (phase === "listening" && listening) s.silence = window.setTimeout(() => end("silence"), SILENCE_MS);
    return () => window.clearTimeout(s.silence);
  }, [phase, listening, items.length, end]);

  // FR-008 hidden and FR-035 offline; pagehide charges the session.
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden" && r.current.listen) end("hidden");
    };
    const offline = () => end("offline");
    const leaving = () => {
      const s = r.current;
      if (s.id && s.phase !== "ended") void post(`/api/assistant/${s.id}/end`, { reason: "hidden" }, true).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("offline", offline);
    window.addEventListener("pagehide", leaving);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pagehide", leaving);
    };
  }, [end]);

  // Sign-out ends it while the session still counts; leaving the signed-in pages any other way lets go of the microphone.
  useEffect(() => {
    const stop = () => end("tap");
    micUsers.add(stop);
    return () => void micUsers.delete(stop);
  }, [end]);
  useEffect(() => release, [release]);

  // The pending card rendered without speech: its voice window starts now (FR-026).
  useEffect(() => {
    if (pending && (!r.current.speakOn || !speech.available) && r.current.phase !== "thinking") reportHeard();
  }, [pending, speech.available, phase, reportHeard]);

  return {
    phase,
    mode,
    items,
    pending,
    notice,
    announce,
    turnsLeft,
    secondsLeft,
    speakOn,
    listening,
    open,
    busy,
    speech,
    engine,
    fallback,
    conversationId,
    attachOrb,
    start,
    sendTurn,
    switchToVoice,
    interrupt,
    end,
    close,
    confirm,
    cancel,
    undo,
    toggleSpeak,
    setNotice,
  };
}
export type Conversation = ReturnType<typeof useConversation>;
