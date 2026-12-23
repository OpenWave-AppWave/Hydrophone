import { AudioLines, Building2, KeyRound, Mail, Mic, Radio, Sparkles, Waves } from "lucide-react";
import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page-header";
import { AI_PROVIDERS } from "@/lib/ai/models";
import { aiConfig, providerStatus } from "@/lib/ai/settings";
import { realtimeStatus } from "@/lib/assistant/realtime-gate";
import { assistantSetting } from "@/lib/assistant/settings";
import { CONNECTED_APPS } from "@/db/schema";
import { listConnections } from "@/lib/connect/connections";
import { listKeys } from "@/lib/connect/keys";
import { listGrants, oauthPossible } from "@/lib/oauth-grants";
import { withoutQueryValues } from "@/lib/db";
import { HISTORY_UNVERIFIED, liveMinutes, liveVoiceSetting, zdrAllowed } from "@/lib/live/settings";
import { researchStatus } from "@/lib/research/settings";
import { requireMember } from "@/lib/session";
import { smtpStatus } from "@/lib/system-mail";
import { recordingRetention } from "@/lib/voice-notes";
import { FunctionsForm, KeyBadge, NotWorking, ProviderKey } from "./ai-settings";
import { ApiKeys } from "./api-keys";
import { AssistantForm } from "./assistant-form";
import { LiveVoiceForm } from "./live-voice-form";
import { McpSection } from "./mcp-section";
import { OceanSection } from "./ocean-section";
import { WebResearchForm } from "./research-settings";
import { RetentionForm } from "./retention-form";
import { Smtp, SmtpConfirm } from "./smtp-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("integrations"))("title") };
}

export default async function IntegrationsPage() {
  await requireMember();
  const [smtp, ai, retention, live, { stt, tts }, research, assistant, realtime, keys, assistants, connections, t, tAll, format] = await Promise.all([
    smtpStatus(),
    providerStatus(),
    recordingRetention(),
    liveVoiceSetting(),
    aiConfig(),
    researchStatus(),
    assistantSetting(),
    realtimeStatus(),
    withoutQueryValues(listKeys()),
    withoutQueryValues(listGrants()),
    withoutQueryValues(listConnections()),
    getTranslations("integrations"),
    getTranslations(),
    getFormatter(),
  ]);
  // 011: the live path follows the speech function's provider (FR-001, FR-028); its gate notice names the failed check.
  const path = !stt.key ? null : stt.provider === "elevenlabs" ? "elevenlabs" : "relay";
  const zdr = path === "relay" && stt.key ? await zdrAllowed(stt.key) : null;
  const usd = (value: number) => format.number(value, { style: "currency", currency: "USD" });
  const changed = (by: string | null | undefined, at: Date) => t("changed", { name: by ?? t("system"), date: format.dateTime(at, { dateStyle: "medium", timeStyle: "short" }) });
  return (
    <div className="grid w-full max-w-work grid-cols-1 gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      <section aria-labelledby="ocean-title" id="ocean" className="surface-panel grid scroll-mt-20 gap-5 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <Waves aria-hidden className="size-6 text-text-secondary" />
            <h2 id="ocean-title" className="text-base font-medium">
              {t("ocean.title")}
            </h2>
          </div>
          <p className="max-w-prose text-sm text-text-secondary">{t("ocean.intro")}</p>
        </div>
        <OceanSection apps={CONNECTED_APPS} connections={connections} />
      </section>
      <section id="mail" aria-labelledby="mail-title" className="surface-panel grid scroll-mt-20 gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Mail aria-hidden className="size-6 text-text-secondary" />
            <h2 id="mail-title" className="text-base font-medium">
              {t("smtp.title")}
            </h2>
            <span className={smtp ? `inline-flex items-center gap-1.5 text-xs font-medium ${smtp.trusted && smtp.readable ? "text-success" : "text-warning"}` : "text-xs text-text-secondary"}>
              {smtp && <span aria-hidden className="size-1.5 bg-current" />}
              {!smtp ? t("smtp.off") : !smtp.readable ? t("smtp.broken") : smtp.trusted ? t("smtp.on") : t("smtp.confirm.badge")}
            </span>
          </div>
          <p className="text-sm text-text-secondary">{t("smtp.intro")}</p>
        </div>
        {smtp?.readable && !smtp.trusted && <SmtpConfirm host={smtp.host} seen={smtp.updatedAt.toISOString()} />}
        <Smtp readable={smtp?.readable !== false} trusted={smtp?.trusted === true} saved={smtp && { host: smtp.host, port: smtp.port, username: smtp.username, fromEmail: smtp.fromEmail, fromName: smtp.fromName }}>
          {smtp && (
            <div className="grid gap-0.5 text-sm [overflow-wrap:anywhere]">
              <p className="font-medium">
                {smtp.host}:{smtp.port}
              </p>
              <p className="text-text-secondary">
                {t("smtp.fields.username")}: {smtp.username}
              </p>
              <p className="text-text-secondary">
                {t("smtp.fields.fromEmail")}: {smtp.fromName} &lt;{smtp.fromEmail}&gt;
              </p>
              <p className="text-xs text-muted-foreground">{changed(smtp.updatedBy, smtp.updatedAt)}</p>
              {!smtp.readable && <NotWorking>{t("smtp.unreadable")}</NotWorking>}
            </div>
          )}
        </Smtp>
      </section>
      <section aria-labelledby="ai-title" className="surface-panel grid gap-5 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <AudioLines aria-hidden className="size-6 text-text-secondary" />
            <h2 id="ai-title" className="text-base font-medium">
              {t("ai.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("ai.intro")}</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          {AI_PROVIDERS.map((provider) => {
            const status = ai[provider];
            return (
              <div key={provider} aria-labelledby={`ai-${provider}-title`} role="group" className="grid content-start gap-3 rounded-md border border-border p-4">
                <div className="grid gap-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <h3 id={`ai-${provider}-title`} className="text-sm font-medium">
                      {t(`ai.providers.${provider}`)}
                    </h3>
                    <KeyBadge state={status.state} last4={status.last4} />
                  </div>
                  <p className="text-xs text-text-secondary">{t(`ai.providerIntro.${provider}`)}</p>
                </div>
                <ProviderKey provider={provider} state={status.state} eu={status.eu}>
                  <div className="grid gap-1 text-sm">
                    {status.usage !== undefined && (
                      <p className="text-text-secondary tabular-nums">
                        {status.limit == null ? t("ai.creditNoLimit", { usage: usd(status.usage) }) : t("ai.credit", { limit: usd(status.limit), usage: usd(status.usage) })}
                      </p>
                    )}
                    {status.eu && <p className="text-text-secondary">{t("ai.euOn")}</p>}
                    {status.updatedAt && <p className="text-xs text-muted-foreground">{changed(status.updatedBy, status.updatedAt)}</p>}
                    {status.state === "unreadable" && <NotWorking>{t("ai.unreadable")}</NotWorking>}
                  </div>
                </ProviderKey>
              </div>
            );
          })}
        </div>
        <div className="grid gap-4">
          <div className="grid gap-1">
            <h3 className="text-sm font-medium">{t("ai.functions.title")}</h3>
            <p className="text-xs text-text-secondary">{t("ai.functions.intro")}</p>
          </div>
          <FunctionsForm saved={ai.functions} keys={{ openrouter: ai.openrouter.state, elevenlabs: ai.elevenlabs.state }} />
        </div>
      </section>
      <section aria-labelledby="research-title" className="surface-panel grid gap-5 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <Building2 aria-hidden className="size-6 text-text-secondary" />
            <h2 id="research-title" className="text-base font-medium">
              {t("research.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("research.intro")}</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div aria-labelledby="research-gus-title" role="group" className="grid content-start gap-3 rounded-md border border-border p-4">
            <div className="grid gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h3 id="research-gus-title" className="text-sm font-medium">
                  {t("research.gus.name")}
                </h3>
                <KeyBadge state={research.gus.state} last4={research.gus.last4} />
              </div>
              <p className="text-xs text-text-secondary">{t("research.gus.intro")}</p>
            </div>
            <ProviderKey provider="gus" state={research.gus.state}>
              <div className="grid gap-1">
                {research.gus.updatedAt && <p className="text-xs text-muted-foreground">{changed(research.gus.updatedBy, research.gus.updatedAt)}</p>}
                {research.gus.state === "unreadable" && <NotWorking>{t("ai.unreadable")}</NotWorking>}
              </div>
            </ProviderKey>
          </div>
          <div className="grid content-start gap-3">
            <WebResearchForm webSearch={research.webSearch} />
            {research.updatedAt && <p className="text-xs text-muted-foreground">{changed(research.updatedBy, research.updatedAt)}</p>}
          </div>
        </div>
      </section>
      <section aria-labelledby="recordings-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <Mic aria-hidden className="size-6 text-text-secondary" />
            <h2 id="recordings-title" className="text-base font-medium">
              {t("recordings.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("recordings.intro")}</p>
        </div>
        {retention.updatedAt && <p className="text-xs text-muted-foreground">{changed(retention.updatedBy, retention.updatedAt)}</p>}
        <RetentionForm days={retention.days} />
      </section>
      <section aria-labelledby="live-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <Radio aria-hidden className="size-6 text-text-secondary" />
            <h2 id="live-title" className="text-base font-medium">
              {t("live.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("live.intro")}</p>
        </div>
        <div className="grid gap-1.5 text-sm">
          <p>{t(path === "elevenlabs" ? "live.pathA" : path === "relay" ? "live.pathB" : "live.pathNone")}</p>
          {path === "relay" && <p className="text-text-secondary">{t("live.alpha")}</p>}
          {path === "elevenlabs" && HISTORY_UNVERIFIED && <p className="text-warning">{t("live.historyNotice")}</p>}
          {path === "relay" && <p className={zdr ? "text-text-secondary" : "text-warning"}>{t(zdr ? "live.zdrOk" : "live.zdrNotice")}</p>}
          {path === "relay" && <p className="text-text-secondary">{t("live.balance")}</p>}
          <p className="text-text-secondary">{t("live.retention")}</p>
          {live.minutesPerDay === null && path && <p className="text-xs text-muted-foreground">{t("live.default", { minutes: liveMinutes(live, path) })}</p>}
        </div>
        {live.updatedAt && <p className="text-xs text-muted-foreground">{changed(live.updatedBy, live.updatedAt)}</p>}
        <LiveVoiceForm minutes={path ? liveMinutes(live, path) : (live.minutesPerDay ?? 0)} allowNonZdr={live.allowNonZdr} showOptIn={path === "relay" && (!zdr || live.allowNonZdr)} />
      </section>
      <section aria-labelledby="assistant-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <Sparkles aria-hidden className="size-6 text-text-secondary" />
            <h2 id="assistant-title" className="text-base font-medium">
              {t("assistant.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">{t("assistant.intro")}</p>
        </div>
        <div className="grid gap-1.5 text-sm">
          <p className="text-text-secondary">{t("assistant.minutes")}</p>
          <p className="text-text-secondary">{t("assistant.cost")}</p>
          <p className="text-text-secondary">{t("assistant.privacy")}</p>
          {tts.provider === "elevenlabs" && <p className="text-warning">{t("assistant.historyNotice")}</p>}
        </div>
        {/* 015 (FR-026, US4): what the fast mode means before it is chosen, and how it went. */}
        <div className="grid gap-1.5 text-sm" data-assistant-engine-status="">
          <p className="text-text-secondary">{t("assistant.engine.alpha")}</p>
          <p className="text-text-secondary">{t("assistant.engine.cost")}</p>
          <p className="text-text-secondary">{t("assistant.engine.balance")}</p>
          <p className="text-text-secondary">{t("assistant.engine.region")}</p>
          <p className="text-text-secondary">{t("assistant.engine.typed")}</p>
          {realtime.paused && <p className="text-warning">{t("assistant.engine.paused")}</p>}
          {realtime.lastFallback && (
            <p className="text-xs text-muted-foreground">
              {t("assistant.engine.lastFallback", {
                reason: tAll(`assistant.fallback.reasons.${realtime.lastFallback.reason}`),
                date: format.dateTime(realtime.lastFallback.at, { dateStyle: "medium", timeStyle: "short" }),
              })}
            </p>
          )}
        </div>
        {assistant.updatedAt && <p className="text-xs text-muted-foreground">{changed(assistant.updatedBy, assistant.updatedAt)}</p>}
        <AssistantForm turns={assistant.turnsPerDay} engine={assistant.engine} unavailable={realtime.reason} />
      </section>
      <section aria-labelledby="api-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <div className="grid gap-1.5">
          <div className="flex items-center gap-3">
            <KeyRound aria-hidden className="size-6 text-text-secondary" />
            <h2 id="api-title" className="text-base font-medium">
              {t("api.title")}
            </h2>
          </div>
          <p className="text-sm text-text-secondary">
            {t.rich("api.intro", { link: (chunks) => <a href="/api/v1/openapi.json" className="font-medium text-brand-ink underline-offset-4 hover:underline">{chunks}</a> })}
          </p>
        </div>
        <ApiKeys keys={keys} />
        <McpSection signIn={oauthPossible()} assistants={assistants} address={new URL("/api/mcp", process.env.BETTER_AUTH_URL).href} />
      </section>
    </div>
  );
}
