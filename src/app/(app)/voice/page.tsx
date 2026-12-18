import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import Link from "next/link";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { VoiceNote } from "@/components/voice-note";
import { RefreshWhileTranscribing } from "@/components/voice-note-actions";
import { aiConfig } from "@/lib/ai/settings";
import { companyOptions } from "@/lib/companies";
import { fullName } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { dealOptions } from "@/lib/deals";
import { personOptions } from "@/lib/people";
import { requireMember } from "@/lib/session";
import { voiceInbox } from "@/lib/voice-notes";
import { AssignForm } from "./assign-form";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("voice"))("inbox.title") };
}

/** Voice notes recorded outside a record's page (to assign) and those whose transcription failed (to retry). */
export default async function VoiceInboxPage() {
  await requireMember();
  const [notes, people, companies, deals, t, format] = await Promise.all([
    withoutQueryValues(voiceInbox()),
    withoutQueryValues(personOptions()),
    withoutQueryValues(companyOptions()),
    withoutQueryValues(dealOptions()),
    getTranslations(),
    getFormatter(),
  ]);
  const options = {
    person: people.map((p) => ({ id: p.id, label: fullName(p) })),
    company: companies.map((c) => ({ id: c.id, label: c.name })),
    deal: deals.map((d) => ({ id: d.id, label: d.title })),
  };
  const canSuggest = notes.some((n) => n.extractionStatus === "none" && n.body) && Boolean((await aiConfig()).llm.key);
  const now = new Date();
  return (
    <div className="grid grid-cols-1 gap-6">
      <PageHeader title={t("voice.inbox.title")} description={t("voice.inbox.intro")} />
      {notes.length === 0 ? (
        <EmptyState title={t("voice.inbox.empty")} description={t("voice.inbox.emptyBody")} />
      ) : (
        <section aria-label={t("voice.inbox.title")} className="glass-dense grid grid-cols-1 gap-3 rounded-lg p-5">
          {notes.some((n) => n.transcriptStatus === "pending" || n.extractionStatus === "pending") && <RefreshWhileTranscribing />}
          <ol className="grid grid-cols-1 gap-3">
            {notes.map((note) => {
              const full = format.dateTime(note.createdAt, { dateStyle: "medium", timeStyle: "short" });
              const when = (
                <time dateTime={note.createdAt.toISOString()} title={full} className="text-xs text-muted-foreground tabular-nums">
                  {format.relativeTime(note.createdAt, now)}
                </time>
              );
              // A failed note that already has its record links to it; an unassigned one gets the assign form.
              const record = note.personId
                ? { href: `/people/${note.personId}`, name: note.personName ?? "" }
                : note.companyId
                  ? { href: `/companies/${note.companyId}`, name: note.companyName ?? "" }
                  : note.dealId
                    ? { href: `/deals/${note.dealId}`, name: note.dealTitle ?? "" }
                    : null;
              return (
                <VoiceNote key={note.id} note={note} when={when} whenFull={full} options={options} canSuggest={canSuggest}>
                  {record ? (
                    <p className="text-xs text-text-secondary">
                      {t.rich("voice.inbox.on", {
                        name: record.name,
                        link: (chunks) => (
                          <Link href={record.href} className="font-medium text-brand-ink underline-offset-4 hover:underline">
                            {chunks}
                          </Link>
                        ),
                      })}
                    </p>
                  ) : (
                    <AssignForm noteId={note.id} options={options} />
                  )}
                </VoiceNote>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}
