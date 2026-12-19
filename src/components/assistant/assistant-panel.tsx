"use client";

import { cn } from "cn";
import { Mic, Send, Volume2, VolumeOff, X } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PendingCard } from "./cards";
import { type Conversation, MAX_TYPED } from "./conversation";

/**
 * 014 (FR-003, FR-036–FR-038, FR-040): the assistant's non-modal panel: a bottom sheet above the buttons below `lg`, under
 * the top bar from `lg`. Header (orb as the interrupt/end button, state text, mic dot, "Czytaj odpowiedzi", close), the
 * conversation (member bubbles right on `bg-accent`, assistant bubbles left on Dense, cards under their bubble), the
 * pending card pinned above the input, and the input row. One polite live region; bubbles and cards are not live.
 */
const MEETING_PAGE = /^\/(people|companies|deals)\/[0-9a-f-]{36}/;

export function AssistantPanel({ c }: { c: Conversation }) {
  const t = useTranslations("assistant");
  const pathname = usePathname();
  const [text, setText] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  const endButton = useRef<HTMLButtonElement>(null);
  const { attachOrb } = c;
  const active = c.phase !== "ended" && c.phase !== "idle";
  const state = c.phase === "listening" && c.pending ? "confirming" : c.phase;

  // FR-036: focus on open: "Zakończ" for voice, the text field for typed.
  const opened = c.open && c.mode;
  useEffect(() => {
    if (!opened) return;
    if (c.mode === "voice") endButton.current?.focus();
    else input.current?.focus();
  }, [opened, c.mode]);

  // A confirmed or cancelled pending card takes its focused button with it: focus returns to the same place as on open.
  const pendingId = c.pending?.id;
  const hadPending = useRef(false);
  useEffect(() => {
    const had = hadPending.current;
    hadPending.current = pendingId !== undefined;
    if (!had || pendingId !== undefined) return;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (c.mode === "voice") endButton.current?.focus();
    else input.current?.focus();
  }, [pendingId, c.mode]);

  // The newest bubble stays in view unless the member scrolled up.
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [c.items]);

  if (!c.open) return null;
  const speaking = c.phase === "speaking";
  const stateText = t(`state.${c.phase === "idle" ? "ended" : state}` as "state.listening");
  const send = () => {
    const value = text.trim();
    if (!value || value.length > MAX_TYPED) return;
    setText("");
    if (!active) return;
    void c.sendTurn(value, "typed");
  };
  const chip = (key: "morning" | "meeting") =>
    active && (
      <Button type="button" variant="secondary" size="sm" className="rounded-full max-md:h-11" onClick={() => void c.sendTurn(t(`chipPrompts.${key}`), "typed")}>
        {t(`chips.${key}`)}
      </Button>
    );

  return (
    <div
      role="region"
      aria-label={t("region")}
      data-assistant-panel=""
      data-state={state}
      onKeyDown={(event) => {
        // FR-007: Esc interrupts speech, or ends the conversation while listening.
        if (event.key !== "Escape") return;
        if (speaking) c.interrupt();
        else if (active) c.end("tap");
        else c.close();
      }}
      className="glass-float pointer-events-auto fixed inset-x-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-40 grid max-h-[min(70dvh,40rem)] animate-enter grid-rows-[auto_minmax(0,1fr)_auto] gap-3 rounded-xl p-3 sm:p-4 lg:top-14 lg:right-6 lg:bottom-auto lg:left-auto lg:w-[26rem]"
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          ref={attachOrb}
          onClick={() => (speaking ? c.interrupt() : active ? c.end("tap") : undefined)}
          disabled={!active}
          aria-label={speaking ? t("orb.interrupt") : t("orb.end")}
          className="grid size-11 shrink-0 place-items-center rounded-full disabled:opacity-50"
        >
          {active && (
            <>
              <span aria-hidden="true" className="voice-orb size-8" data-speaker={speaking ? "assistant" : "member"} data-state={c.phase} />
              <span aria-hidden="true" className="voice-level w-8" data-speaker={speaking ? "assistant" : "member"} data-state={c.phase} />
            </>
          )}
        </button>
        <div className="grid min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm leading-tight font-medium text-pretty">
            {c.listening && c.phase === "listening" && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-destructive" title={t("micOn")} />}
            {c.listening && c.phase === "listening" && <span className="sr-only">{t("micOn")}</span>}
            {stateText}
            {/* 015 (FR-025): the only difference the realtime engine makes to the panel. */}
            {c.engine === "realtime" && (
              <Badge variant="neutral" className="ml-1">
                {t("engine.fast")}
              </Badge>
            )}
          </p>
          {c.speakOn && c.speech.available && <p className="truncate text-xs text-text-secondary">{t("spokenAloud")}</p>}
        </div>
        <Button
          type="button"
          role="switch"
          aria-checked={c.speakOn}
          aria-label={t("read")}
          title={t("read")}
          variant="ghost"
          size="icon"
          onClick={c.toggleSpeak}
          disabled={!c.speech.available && !c.speakOn}
          className="shrink-0 rounded-full max-md:size-11"
        >
          {c.speakOn ? <Volume2 aria-hidden="true" /> : <VolumeOff aria-hidden="true" />}
        </Button>
        {active ? (
          <Button ref={endButton} type="button" variant="secondary" size="sm" onClick={() => c.end("tap")} className="shrink-0 max-md:h-11">
            {t("end")}
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="icon" aria-label={t("close")} title={t("close")} onClick={c.close} className="shrink-0 rounded-full max-md:size-11">
            <X aria-hidden="true" />
          </Button>
        )}
      </div>

      <div className="grid min-h-0 content-start gap-2 overflow-y-auto">
        {c.fallback && (
          <p className="text-sm text-warning" data-notice="fallback.notice">
            {t("fallback.notice", { reason: t(`fallback.reasons.${c.fallback}`) })}
          </p>
        )}
        {c.notice && (
          <p className={cn("text-sm", c.notice.tone === "error" ? "text-destructive" : c.notice.tone === "warning" ? "text-warning" : "text-text-secondary")} data-notice={c.notice.key}>
            {c.notice.key === "offline" ? t("offline") : t(c.notice.key as "notices.lost", c.notice.values as never)}
            {c.notice.link === "integrations" && (
              <>
                {" "}
                <Link href="/integrations" className="font-medium text-brand-ink underline-offset-4 hover:underline">
                  {t("notices.noKeyLink")}
                </Link>
              </>
            )}
          </p>
        )}
        {c.turnsLeft !== null && c.turnsLeft < 10 && active && <p className="text-xs text-text-secondary">{t("notices.turnsLeft", { count: c.turnsLeft })}</p>}
        {c.secondsLeft !== null && c.secondsLeft < 120 && c.listening && <p className="text-xs text-text-secondary">{t("notices.minutesLeft", { seconds: c.secondsLeft })}</p>}
        <ol
          ref={list}
          aria-label={t("region")}
          tabIndex={0}
          onScroll={(event) => {
            const el = event.currentTarget;
            stick.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 8;
          }}
          className="grid min-h-0 content-start gap-2 overflow-y-auto"
        >
          {c.items.length === 0 && (
            <li className="grid gap-2 text-sm text-text-secondary">
              <p>{t("empty")}</p>
              <div className="flex flex-wrap gap-2">
                {chip("morning")}
                {MEETING_PAGE.test(pathname) && chip("meeting")}
              </div>
            </li>
          )}
          {c.items.map((item) => (
            <li key={item.id} className={cn("grid gap-2", item.role === "member" ? "justify-items-end" : "justify-items-start")} data-role={item.role}>
              {item.text && (
                <p
                  className={cn(
                    "max-w-[85%] animate-pop rounded-lg px-3 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]",
                    item.role === "member" ? "bg-accent text-foreground" : "border border-border bg-dense-solid text-foreground",
                  )}
                >
                  <span className="sr-only">{item.role === "member" ? t("you") : t("assistant")}: </span>
                  <span className={cn(item.partial && "text-partial")}>{item.text}</span>
                </p>
              )}
              {item.cards.map((card, i) => (
                <div key={i} className="w-full">
                  <Card card={card} onUndo={(token) => c.undo(token, c.conversationId ?? "")} />
                </div>
              ))}
            </li>
          ))}
        </ol>
      </div>

      <div className="grid gap-2">
        {c.pending && <PendingCard pending={c.pending} focus={c.mode === "typed" || !c.listening} onConfirm={() => c.confirm(c.pending!.id)} onCancel={() => void c.cancel(c.pending!.id)} />}
        {active && (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            {!c.listening && c.phase !== "connecting" && (
              <Button type="button" variant="secondary" size="icon" aria-label={t("speak")} title={t("speak")} onClick={c.switchToVoice} className="shrink-0 rounded-full max-md:size-11">
                <Mic aria-hidden="true" />
              </Button>
            )}
            <input
              ref={input}
              value={text}
              onChange={(event) => setText(event.target.value)}
              maxLength={MAX_TYPED}
              placeholder={t("input")}
              aria-label={t("inputLabel")}
              aria-describedby={text.length >= 400 ? "assistant-counter" : undefined}
              className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11"
            />
            {text.length >= 400 && (
              <span id="assistant-counter" className="shrink-0 text-xs text-text-secondary tabular-nums">
                {t("counter", { count: text.length })}
              </span>
            )}
            <Button type="submit" size="icon" aria-label={t("send")} title={t("send")} disabled={!text.trim()} className="shrink-0 rounded-full max-md:size-11">
              <Send aria-hidden="true" />
            </Button>
          </form>
        )}
        {!active && c.phase === "ended" && (
          <Button type="button" variant="secondary" onClick={() => c.start(c.mode ?? "typed")} className="justify-self-start max-md:h-11">
            {t("newConversation")}
          </Button>
        )}
      </div>
      <p aria-live="polite" className="sr-only" data-assistant-announce="">
        {c.announce}
      </p>
    </div>
  );
}
