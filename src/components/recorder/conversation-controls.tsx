"use client";

import { Mic, Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useToast } from "@/components/toast";
import { AlertDialogAction } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import type { Subject } from "@/lib/queue";
import { type Conversation, ConversationRecorder, type Ended, startConversation, WARN_MS } from "./conversation-recorder";
import { NoticeDialog } from "./notice-dialog";
import { refusal } from "./recorder";
import { UploadRecording } from "./upload-recording";

/**
 * 012 (US3): "Record a conversation" and "Upload a recording" on a deal or person page. Both open the notice first;
 * nothing records or uploads until the member ticks it (FR-009). Start closes the notice once: the button is gone as
 * soon as it is pressed, so a second press while the dialog closes does nothing.
 */
export function ConversationControls({ parent, memberId, retentionDays }: { parent: Subject; memberId: string; retentionDays: number | null }) {
  const t = useTranslations("recordings");
  const tVoice = useTranslations("voice");
  const toast = useToast();
  const router = useRouter();
  const [mode, setMode] = useState<"record" | "upload" | null>(null);
  const [told, setTold] = useState(false);
  const [busy, setBusy] = useState(false);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [status, setStatus] = useState("");

  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => void (gone.current = true);
  }, []);

  const open = (next: "record" | "upload") => {
    setTold(false);
    setMode(next);
  };

  const announce = (message: string, error = false) => {
    setStatus(message);
    toast({ title: message, variant: error ? "error" : undefined });
  };

  function ended(how: Ended) {
    setConversation(null);
    setElapsed(0);
    if (how.kind === "discarded") return announce(t("recorder.discarded"));
    if (how.kind === "device_full") return announce(t("recorder.deviceFull"), true);
    if (how.kind === "refused") return announce(refusal(tVoice, how.error), true);
    announce(t(how.kind === "uploaded" ? "recorder.saved" : "recorder.savedOffline"));
    if (how.kind === "uploaded") router.refresh();
  }

  async function start() {
    setMode(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return announce(tVoice("unsupported"), true);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (error) {
      const denied = error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError");
      return announce(tVoice(denied ? "denied" : "noMicrophone"), true);
    }
    // The page was left while the browser asked.
    if (gone.current) return stream.getTracks().forEach((track) => track.stop());
    let warned = false;
    const tick = (ms: number) => {
      setElapsed(ms);
      if (ms >= WARN_MS && !warned) {
        warned = true;
        setStatus(t("recorder.warn"));
      }
    };
    setConversation(await startConversation({ stream, parent, memberId, tick, ended }));
    setStatus(t("recorder.started"));
  }

  return (
    <>
      {conversation ? (
        <ConversationRecorder conversation={conversation} elapsed={elapsed} />
      ) : (
        <>
          <Button type="button" variant="secondary" onClick={() => open("record")} className="max-md:h-11">
            <Mic aria-hidden="true" />
            {t("record")}
          </Button>
          <Button type="button" variant="secondary" onClick={() => open("upload")} className="max-md:h-11">
            <Upload aria-hidden="true" />
            {t("upload")}
          </Button>
        </>
      )}
      {/* A div: the voice recorder's own announcement is the page's one polite paragraph (live-voice e2e). */}
      <div aria-live="polite" className="sr-only">
        {status}
      </div>
      <NoticeDialog
        open={mode !== null}
        onOpenChange={(next) => !next && !busy && setMode(null)}
        retentionDays={retentionDays}
        told={told}
        onTold={setTold}
        busy={busy}
        actions={
          mode === "record" && (
            <AlertDialogAction disabled={!told} onClick={() => void start()} className="max-md:h-11">
              <Mic aria-hidden="true" />
              {t("notice.start")}
            </AlertDialogAction>
          )
        }
      >
        {mode === "upload" && <UploadRecording parent={parent} told={told} onBusy={setBusy} onDone={() => setMode(null)} />}
      </NoticeDialog>
    </>
  );
}
