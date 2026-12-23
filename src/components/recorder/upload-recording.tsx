"use client";

import { Upload } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { MAX_RECORDING_BYTES, MAX_RECORDING_MS } from "@/lib/audio";
import { RECORDING_NOTICE_VERSION } from "@/lib/insights/schema";
import type { Subject } from "@/lib/queue";

// What phones and meeting tools call the allowed types (the server checks the bytes anyway, SR-007).
const ALIASES: Record<string, string> = { "audio/x-m4a": "audio/mp4", "audio/m4a": "audio/mp4", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav", "audio/mp3": "audio/mpeg", "audio/opus": "audio/ogg" };
const BY_EXTENSION: Record<string, string> = { m4a: "audio/mp4", mp4: "audio/mp4", mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", oga: "audio/ogg", webm: "audio/webm" };
const ALLOWED = new Set(["audio/mp4", "audio/mpeg", "audio/wav", "audio/ogg", "audio/webm"]);

export function audioType(file: File) {
  const declared = file.type.split(";")[0].trim().toLowerCase();
  const type = ALIASES[declared] ?? declared;
  if (ALLOWED.has(type)) return type;
  return BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? null;
}

/** The length from the file's metadata, 0 when the browser cannot tell (the transcription measures it then). */
function duration(file: File) {
  const { promise, resolve } = Promise.withResolvers<number>();
  const url = URL.createObjectURL(file);
  const audio = new Audio();
  const done = (ms: number) => {
    clearTimeout(timer);
    URL.revokeObjectURL(url);
    resolve(Number.isFinite(ms) ? Math.round(ms) : 0);
  };
  const timer = setTimeout(() => done(0), 5_000);
  audio.preload = "metadata";
  audio.onloadedmetadata = () => done(audio.duration * 1000);
  audio.onerror = () => done(0);
  audio.src = url;
  return promise;
}

/**
 * 012 (US3): a recording picked from the device (a phone's call recording, a meeting tool's export), checked here
 * first (type, 100 MB, 2 hours) and sent with upload progress to /api/recordings. Not queued offline: no resumable
 * uploads in v1, so a failure shows its reason and the member picks the file again.
 */
export function UploadRecording({ parent, told, onBusy, onDone }: { parent: Subject; told: boolean; onBusy: (busy: boolean) => void; onDone: () => void }) {
  const t = useTranslations("recordings.uploadDialog");
  const tRoot = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const id = useId();

  function choose(picked: File | null) {
    setFile(null);
    setError("");
    if (!picked) return;
    const type = audioType(picked);
    if (!type) return setError(tRoot("errors.audio_unsupported"));
    if (picked.size > MAX_RECORDING_BYTES) return setError(t(type === "audio/wav" ? "tooLargeWav" : "tooLarge"));
    setFile(picked);
  }

  async function send() {
    if (!file || !told || progress !== null) return;
    const type = audioType(file)!;
    setProgress(0);
    onBusy(true);
    const ms = await duration(file);
    if (ms > MAX_RECORDING_MS) {
      setProgress(null);
      onBusy(false);
      return setError(t("tooLong"));
    }
    const query = new URLSearchParams({ clientId: crypto.randomUUID(), parentType: parent.type, parentId: parent.id, durationMs: String(ms), recordedAt: String(file.lastModified || Date.now()), notice: String(RECORDING_NOTICE_VERSION) });
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/recordings?${query}`);
    xhr.setRequestHeader("Content-Type", type);
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress(Math.floor((e.loaded / e.total) * 100));
    const finished = Promise.withResolvers<{ status: number; error?: string }>();
    xhr.onload = () => {
      let error: string | undefined;
      try {
        error = (JSON.parse(xhr.responseText) as { error?: string }).error;
      } catch {}
      finished.resolve({ status: xhr.status, error });
    };
    xhr.onerror = xhr.onabort = () => finished.resolve({ status: 0 });
    xhr.send(file);
    const { status, error } = await finished.promise;
    setProgress(null);
    onBusy(false);
    if (status === 200 || status === 201) {
      toast({ title: t("uploaded") });
      router.refresh();
      return onDone();
    }
    const known = ["notice_required", "recording_too_large", "storage_full", "recording_quota", "audio_unsupported", "rate_limited", "not_found"];
    setError(error && known.includes(error) ? tRoot(`errors.${error}`) : t("failed"));
  }

  return (
    <form
      method="post"
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <Label htmlFor={id}>{t("file")}</Label>
      <input
        id={id}
        type="file"
        accept="audio/*,.m4a,.mp3,.wav,.ogg,.opus,.webm"
        disabled={!told || progress !== null}
        aria-describedby={`${id}-help${error ? ` ${id}-error` : ""}`}
        aria-invalid={error ? true : undefined}
        onChange={(e) => choose(e.target.files?.[0] ?? null)}
        className="w-full rounded-md border border-input bg-field p-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-secondary file:px-3 file:py-1.5 file:text-sm file:font-medium disabled:cursor-not-allowed disabled:opacity-50 max-md:min-h-11"
      />
      <p id={`${id}-help`} className="text-xs text-text-secondary">
        {t("help")}
      </p>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {progress !== null && (
        <div className="grid gap-1">
          <progress value={progress} max={100} className="h-2 w-full accent-[var(--brand-ink)]" aria-label={t("uploading", { percent: progress })} />
          <p aria-live="polite" className="text-xs text-text-secondary tabular-nums">
            {t("uploading", { percent: progress })}
          </p>
        </div>
      )}
      <Button type="submit" disabled={!told || !file} pending={progress !== null} className="justify-self-end max-md:h-11 max-md:w-full">
        {progress === null && <Upload aria-hidden="true" />}
        {t("send")}
      </Button>
    </form>
  );
}
