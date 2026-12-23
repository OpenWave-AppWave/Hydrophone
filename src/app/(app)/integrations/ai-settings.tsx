"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { Field } from "@/components/field";
import { FormMessage } from "@/components/form-message";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { AI_FUNCTIONS, type AiFunction, type AiFunctions, type AiProvider, SUGGESTED_MODELS, SUGGESTED_VOICES } from "@/lib/ai/models";
import { runLong } from "@/lib/run-long";
import { removeAiKeyAction, removeGusKeyAction, saveAiFunctionsAction } from "./actions";
import { Select } from "@/components/ui/select";

type KeyState = "connected" | "missing" | "unreadable";
const BADGE = { connected: "success", missing: "neutral", unreadable: "warning" } as const;
const PRICING: Record<AiProvider, string> = { openrouter: "https://openrouter.ai/models", elevenlabs: "https://elevenlabs.io/pricing/api" };
const TAP = "max-md:h-11";

export function KeyBadge({ state }: { state: KeyState }) {
  const t = useTranslations("integrations.ai.status");
  return <Badge variant={BADGE[state]}>{t(state)}</Badge>;
}

/**
 * A provider's key: checked by the server with a read-only call (GUS: a login, 013), then stored encrypted; only its
 * last four show.
 */
export function ProviderKeyForm({ provider, state, eu = false }: { provider: AiProvider | "gus"; state: KeyState; eu?: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [key, setKey] = useState("");
  const [own, setOwn] = useState("");
  const [region, setRegion] = useState(eu);
  const reason = useReason();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const gus = provider === "gus";
  const name = gus ? t("integrations.research.gus.name") : t(`integrations.ai.providers.${provider}`);
  const id = `ai-key-${provider}`;

  return (
    <form
      method="post"
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = gus ? await runLong("saveGusKey", key, own) : await runLong("saveAiKey", { provider, key, ...(provider === "elevenlabs" && { eu: region }) }, own);
          if (result.ok) {
            setKey("");
            setOwn("");
            toast({ title: t("integrations.ai.keySaved", { provider: name }) });
            return router.refresh();
          }
          const { error } = result;
          if (gus && (error === "invalid_key" || error === "registry_unavailable")) setError(t("integrations.ai.notSaved", { reason: t(`integrations.research.gus.errors.${error}`), code: error }));
          else setError((error in AI_ERRORS && error !== "rate_limited") || error.startsWith("http_") ? t("integrations.ai.notSaved", { reason: reason(error), code: error }) : t(`errors.${error as "ai_key_invalid" | "generic"}`));
        });
      }}
    >
      <Field
        id={id}
        type="password"
        label={t(state === "connected" ? "integrations.ai.newKey" : "integrations.ai.key")}
        help={t("integrations.ai.keyHelp")}
        required
        minLength={10}
        maxLength={300}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        className={TAP}
      />
      {provider === "elevenlabs" && (
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" checked={region} onChange={(e) => setRegion(e.target.checked)} className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[var(--brand-ink)] max-md:size-5" />
          {t("integrations.ai.eu")}
        </label>
      )}
      <Field id={`${id}-own`} type="password" label={t("team.ownPassword")} required maxLength={1024} value={own} onChange={(e) => setOwn(e.target.value)} autoComplete="current-password" className={TAP} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant={state === "connected" ? "secondary" : "default"} pending={pending} className={TAP}>
          {t(state === "connected" ? "integrations.ai.replaceKey" : "integrations.ai.saveKey")}
        </Button>
        {state !== "missing" && <RemoveKey provider={provider} name={name} disabled={pending} />}
      </div>
      {error && <FormMessage error={error} />}
    </form>
  );
}

function RemoveKey({ provider, name, disabled }: { provider: AiProvider | "gus"; name: string; disabled: boolean }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" className={`text-destructive ${TAP}`} disabled={disabled}>
          {t("integrations.ai.remove")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("integrations.ai.removeTitle", { provider: name })}</AlertDialogTitle>
          <AlertDialogDescription>{provider === "gus" ? t("integrations.research.gus.removeBody") : t("integrations.ai.removeBody", { provider: name })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>{t("common.cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending}
            onClick={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const result = provider === "gus" ? await removeGusKeyAction() : await removeAiKeyAction(provider);
                toast(result.ok ? { title: t("integrations.ai.removed", { provider: name }) } : { variant: "error", title: t(`errors.${result.error}`) });
                router.refresh();
              });
            }}
          >
            {t("integrations.ai.remove")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const AI_ERRORS = { invalid_key: 1, quota_exceeded: 1, no_zdr_endpoint: 1, unreachable: 1, timeout: 1, model_not_found: 1, voice_not_found: 1, rate_limited: 1, bad_response: 1, not_configured: 1, unreadable: 1, voice_required: 1 };

/** The sentence for an error code from the providers; codes like `http_402` share one. */
function useReason() {
  const t = useTranslations("integrations.ai.errors");
  return (code: string) => t(code in AI_ERRORS ? (code as keyof typeof AI_ERRORS) : "http");
}

type TestState = { error?: string; success?: string; audio?: string };

/** Provider, model (and voice) per function, each with a Test that runs the values on the form. */
export function FunctionsForm({ saved, keys }: { saved: AiFunctions; keys: Record<AiProvider, KeyState> }) {
  const t = useTranslations();
  const toast = useToast();
  const router = useRouter();
  const [values, setValues] = useState<AiFunctions>(saved);
  const [tests, setTests] = useState<Partial<Record<AiFunction, TestState>>>({});
  const [testing, setTesting] = useState<AiFunction>();
  const reason = useReason();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  // Test audio lives only in this tab: object URLs are released when replaced or when the page goes.
  useEffect(() => () => void (tests.tts?.audio && URL.revokeObjectURL(tests.tts.audio)), [tests.tts?.audio]);

  const update = (fn: AiFunction, change: Partial<AiFunctions["tts"]>) => setValues({ ...values, [fn]: { ...values[fn], ...change } });

  async function test(fn: AiFunction) {
    setTesting(fn);
    setTests((all) => ({ ...all, [fn]: {} }));
    const result = await runLong("testAi", { fn, choice: values[fn] } as Parameters<typeof runLong<"testAi">>[1]);
    setTesting(undefined);
    let state: TestState;
    if (!result.ok) {
      const { error } = result;
      state = { error: error in AI_ERRORS || error.startsWith("http_") ? t("integrations.ai.functions.failed", { reason: reason(error), code: error }) : t(`errors.${error as "ai_model_invalid" | "generic"}`) };
    } else {
      const seconds = (result.ms / 1000).toFixed(1);
      const audio = result.audio && URL.createObjectURL(new Blob([Uint8Array.from(atob(result.audio), (c) => c.charCodeAt(0))], { type: "audio/wav" }));
      state = audio ? { success: t("integrations.ai.functions.spoken", { seconds }), audio } : { success: t("integrations.ai.functions.answer", { text: result.text ?? "", seconds }) };
    }
    setTests((all) => ({ ...all, [fn]: state }));
  }

  return (
    <form
      method="post"
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        startTransition(async () => {
          setError(undefined);
          const result = await saveAiFunctionsAction(values);
          if (!result.ok) return setError(t(`errors.${result.error}`));
          toast({ title: t("integrations.ai.functions.saved") });
          router.refresh();
        });
      }}
    >
      {AI_FUNCTIONS.map((fn) => {
        const choice = values[fn];
        const offered = Object.keys(SUGGESTED_MODELS[fn]) as AiProvider[];
        const state = tests[fn];
        const ready = keys[choice.provider] === "connected";
        return (
          <fieldset key={fn} className="grid gap-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
            <legend className="contents">
              <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {t(`integrations.ai.functions.${fn}`)}
                {!ready && <Badge variant="neutral">{t("integrations.ai.functions.notConfigured")}</Badge>}
              </span>
            </legend>
            <div className="grid items-start gap-3 sm:grid-cols-[11rem_1fr]">
              <div className="grid gap-1.5">
                <Label htmlFor={`ai-${fn}-provider`}>{t("integrations.ai.functions.provider")}</Label>
                <Select
                  id={`ai-${fn}-provider`}
                  value={choice.provider}
                  aria-describedby={`ai-${fn}-provider-help`}
                  onValueChange={(v) => {
                    const provider = v as AiProvider;
                    update(fn, { provider, model: SUGGESTED_MODELS[fn][provider]?.[0] ?? "" } as Partial<AiFunctions["tts"]>);
                  }}
                  options={offered.map((p) => ({ value: p, label: t(`integrations.ai.providers.${p}`), disabled: keys[p] !== "connected" }))}
                  className={`w-full ${TAP}`}
                />
                <p id={`ai-${fn}-provider-help`} className="text-xs text-muted-foreground">
                  {offered
                    .filter((p) => keys[p] !== "connected")
                    .map((p) => t("integrations.ai.functions.connectFirst", { provider: t(`integrations.ai.providers.${p}`) }))
                    .join(" ")}{" "}
                  <a href={PRICING[choice.provider]} target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                    {t("integrations.ai.functions.pricing")}
                  </a>
                </p>
              </div>
              <div className={fn === "tts" ? "grid items-start gap-3 sm:grid-cols-2" : "grid"}>
                <Field
                  id={`ai-${fn}-model`}
                  label={t("integrations.ai.functions.model")}
                  help={fn === "llm" ? t("integrations.ai.functions.llmHelp") : fn === "stt" ? t("integrations.ai.functions.sttHelp") : fn === "assistant" ? t("integrations.ai.functions.assistantHelp") : undefined}
                  list={`ai-${fn}-models`}
                  required
                  maxLength={120}
                  pattern="[\w.:\/\-]{1,120}"
                  spellCheck={false}
                  autoComplete="off"
                  value={choice.model}
                  onChange={(e) => update(fn, { model: e.target.value })}
                  className={TAP}
                />
                <datalist id={`ai-${fn}-models`}>
                  {SUGGESTED_MODELS[fn][choice.provider]?.map((m) => <option key={m} value={m} />)}
                </datalist>
                {fn === "tts" && (
                  <Field
                    id="ai-tts-voice"
                    label={t("integrations.ai.functions.voice")}
                    help={t(values.tts.provider === "openrouter" ? "integrations.ai.functions.voiceHelpOpenrouter" : "integrations.ai.functions.voiceHelp")}
                    list="ai-tts-voices"
                    maxLength={120}
                    pattern={values.tts.provider === "openrouter" ? "[\w.:\-]{1,120}" : "[\w\-]{1,120}"}
                    spellCheck={false}
                    autoComplete="off"
                    value={values.tts.voice}
                    onChange={(e) => update("tts", { voice: e.target.value })}
                    className={TAP}
                  />
                )}
                {fn === "tts" && (
                  <datalist id="ai-tts-voices">
                    {SUGGESTED_VOICES[values.tts.model]?.map((v) => <option key={v} value={v} />)}
                  </datalist>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="button" variant="secondary" size="sm" pending={testing === fn} disabled={Boolean(testing) || !ready} onClick={() => test(fn)} className={TAP}>
                {t("integrations.ai.functions.test")}
              </Button>
              {state && (state.error || state.success) && <FormMessage error={state.error} success={state.success} className="min-w-0 [overflow-wrap:anywhere]" />}
            </div>
            {fn === "tts" && state?.audio && (
              <audio controls src={state.audio} aria-label={t("integrations.ai.functions.sample")} className="w-full max-w-sm" />
            )}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        <Button type="submit" pending={pending} className={TAP}>
          {t("integrations.ai.functions.save")}
        </Button>
      </div>
      {error && <FormMessage error={error} />}
    </form>
  );
}
