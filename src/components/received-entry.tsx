import { AudioLines, Mail, Megaphone } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Facts } from "@/components/facts";
import { FoldedText } from "@/components/folded-text";
import { type RecordingFile, ReceivedRecording } from "@/components/received-recording";
import { TimelineEntry } from "@/components/timeline-list";
import { Badge } from "@/components/ui/badge";
import { DeleteEntry } from "@/components/voice-note-actions";
import type { Received } from "@/lib/received";

/** 017 (FR-015 to FR-019): an email, an ad lead or a recording another app sent. Everything in it is outside text, shown as text. */
export async function ReceivedEntry({ id, createdAt, time, app, received, body, file }: { id: string; createdAt: Date; time: string; app: string; received: Received; body: string | null; file: RecordingFile }) {
  const [t, format] = await Promise.all([getTranslations("received"), getFormatter()]);
  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const fact = (key: "subject" | "from" | "receivedAt" | "campaign" | "adset" | "ad" | "form" | "platform" | "company" | "amount" | "writer" | "createdAt", value: ReactNode, wide = false) => (value ? [{ key, label: t(`fields.${key}`), value, wide }] : []);
  const writer = received.type === "recording" ? [] : fact("writer", received.writer);
  const items =
    received.type === "recording"
      ? []
      : received.type === "email"
        ? [...writer, ...fact("subject", received.subject, true), ...fact("from", received.from), ...fact("receivedAt", when(received.receivedAt)), ...fact("company", received.company), ...fact("amount", received.amount)]
        : [
            ...writer,
            ...fact("campaign", received.campaign),
            ...fact("adset", received.adset),
            ...fact("ad", received.ad),
            ...fact("form", received.form),
            ...fact("platform", received.platform),
            ...fact("company", received.company),
            ...fact("amount", received.amount),
            ...fact("createdAt", when(received.createdAt)),
            ...received.answers.map((a, i) => ({ key: `answer-${i}`, label: <span className="[overflow-wrap:anywhere]">{a.question}</span>, value: a.answer || "—", wide: true })),
          ];
  const Icon = { email: Mail, ad_lead: Megaphone, recording: AudioLines }[received.type];
  return (
    <TimelineEntry
      id={`note-${id}`}
      at={createdAt.toISOString()}
      time={time}
      marker="contact"
      className="scroll-mt-20 target:outline-2 target:outline-offset-4 target:outline-brand-ink"
      action={<DeleteEntry kind="received" id={id} label={t("deleteFrom", { app, date: time })} />}
      title={
        <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium">
            <Icon aria-hidden="true" className="mr-1.5 inline size-3.5 align-[-0.125rem] text-text-secondary" />
            {t(received.type === "recording" ? "recording.label" : received.type)}
          </span>
          <span className="text-text-secondary [overflow-wrap:anywhere]">{received.sentBy ? t("sentBy", { app, name: received.sentBy }) : app}</span>
          {received.type === "email" && !received.verified && <Badge variant="warning">{t("unverified")}</Badge>}
          {received.type === "ad_lead" && received.organic && <Badge variant="neutral">{t("organic")}</Badge>}
        </span>
      }
    >
      {received.type === "recording" ? <ReceivedRecording id={id} app={app} facts={received} body={body} file={file} /> : <Facts items={items} />}
      {received.type === "email" && body && (
        <div className="surface-panel max-w-[68ch] px-4 py-3 text-sm leading-[1.375rem] whitespace-pre-wrap [overflow-wrap:anywhere]">
          <FoldedText text={body} />
        </div>
      )}
      {received.type === "email" && received.truncated && <p className="text-xs text-text-secondary">{t("truncated", { app })}</p>}
    </TimelineEntry>
  );
}
