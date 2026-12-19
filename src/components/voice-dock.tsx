"use client";

import { Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useSyncExternalStore } from "react";
import { AssistantPanel } from "@/components/assistant/assistant-panel";
import { useConversation } from "@/components/assistant/conversation";
import { useMicOwner } from "@/components/mic-lock";
import { VoiceControls } from "@/components/recorder/recorder";
import { Button } from "@/components/ui/button";

const subscribeOnline = (listener: () => void) => {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
};

/** ⌘K/Ctrl+K never fires while typing (FR-001). */
export function typingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

/**
 * 014 (FR-001): the voice dock on every signed-in page: the Assistant button left of Record (a 48 px round button on
 * phones, labelled top-bar buttons from `lg`) and the assistant's panel. The two share the microphone: whichever holds it
 * disables the other. ⌘K / Ctrl+K opens the assistant typed. Hidden entirely when the assistant is off.
 */
export function VoiceDock({ memberId, assistant }: { memberId: string; assistant: boolean }) {
  const t = useTranslations("assistant");
  const c = useConversation();
  const owner = useMicOwner();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

  useEffect(() => {
    if (!assistant) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "k" || event.altKey || event.shiftKey) return;
      if (typingTarget(event.target)) return;
      event.preventDefault();
      c.start("typed");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [assistant, c]);

  const recording = owner === "record";
  const title = !online ? t("offline") : recording ? t("busyRecording") : t("button");
  return (
    <div className="pointer-events-none fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 flex items-center gap-2 lg:top-2.5 lg:right-6 lg:bottom-auto [&>*]:pointer-events-auto">
      {assistant && <AssistantPanel c={c} />}
      {assistant && (
        <Button
          type="button"
          variant="secondary"
          onClick={() => c.start("voice")}
          disabled={!online || recording}
          aria-label={t("button")}
          title={title}
          aria-describedby={!online || recording ? "assistant-button-why" : undefined}
          data-assistant-button=""
          className="glass-float size-12 rounded-full shadow-lg lg:h-9 lg:w-auto lg:px-3 lg:shadow-none [&_svg:not([class*='size-'])]:size-5 lg:[&_svg:not([class*='size-'])]:size-4"
        >
          <Sparkles aria-hidden="true" />
          <span className="max-lg:sr-only">{t("button")}</span>
        </Button>
      )}
      {assistant && (!online || recording) && (
        <span id="assistant-button-why" className="sr-only">
          {title}
        </span>
      )}
      <VoiceControls memberId={memberId} blocked={owner === "assistant"} />
    </div>
  );
}
