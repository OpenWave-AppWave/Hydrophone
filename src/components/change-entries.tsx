import { Mic, Pencil, Plug } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { TimelineEntry } from "@/components/timeline-list";
import type { voiceChangesFor } from "@/lib/extraction/read";
import type { FormType } from "@/lib/extraction/context";
import { valueFormatter } from "@/lib/field-text";

export type ChangeRow = Awaited<ReturnType<typeof voiceChangesFor>>[number];
type Translate = Awaited<ReturnType<typeof getTranslations<never>>>;

/** Who did it: the member, or the key, app or AI client it came from (017), with the member who confirmed when there is one. */
export function whoDid(t: Translate, { originKind, originName }: Pick<ChangeRow, "originKind" | "originName">, member: string | null) {
  if (!originKind) return member ?? t("notes.unknownAuthor");
  const origin = originKind === "connection" ? originName! : t(`origin.${originKind}`, { name: originName! });
  return member ? `${origin} · ${member}` : origin;
}

export type ChangeGroup = { kind: "voice_change"; id: string; createdAt: Date; rows: ChangeRow[] };

// Fields whose changes are shown, by record type (FR-019): voice, assistant and inline ones.
const FIELD_LABELS: Record<FormType, Record<string, string>> = {
  person: { firstName: "people.fields.firstName", lastName: "people.fields.lastName", email: "people.fields.email", phone: "people.fields.phone", title: "people.fields.title", companyId: "people.fields.company" },
  company: { name: "companies.fields.name", website: "companies.fields.website", phone: "companies.fields.phone", city: "companies.fields.city", description: "views.fields.company.description" },
  deal: { title: "deals.fields.title", amountMinor: "deals.fields.amount", currency: "deals.fields.currency", stageId: "deals.fields.stage", expectedClose: "deals.fields.expectedClose", companyId: "deals.fields.company", personId: "deals.fields.person", ownerId: "deals.fields.owner", lostReason: "deals.fields.lostReason" },
  task: { title: "tasks.fields.title", dueDate: "tasks.fields.dueDate", dueTime: "tasks.fields.dueTime", assigneeId: "tasks.fields.assignee", personId: "views.fields.task.personId", companyId: "views.fields.task.companyId", dealId: "views.fields.task.dealId", doneAt: "views.fields.task.doneAt" },
};

/** One entry per save or confirm: its rows share the source, the note, the actor, the origin and the transaction time. */
export function changeGroups(rows: ChangeRow[]): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  for (const row of rows) {
    const key = `${row.source}:${row.noteId}:${row.actorId}:${row.originId}:${row.createdAt.getTime()}`;
    const group = groups.get(key) ?? { kind: "voice_change" as const, id: row.id, createdAt: row.createdAt, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * Renders a record's change entries (FR-019): "Changed by voice note", "Changed by the assistant · confirmed by …" and
 * "Edited", each with the member, the time and one "Field: before → after" line per field, values as the page shows
 * them (linked records and members by their current names).
 */
export async function changeRenderer(type: FormType, recordId: string, rows: ChangeRow[]) {
  const t = await getTranslations();
  const show = await valueFormatter(type, rows.flatMap((r) => [{ field: r.field, value: r.before }, { field: r.field, value: r.after }]));
  const labels = FIELD_LABELS[type];
  return function changeEntry(entry: ChangeGroup, time: string) {
    const first = entry.rows[0];
    const created = entry.rows.some((r) => r.field === null);
    const fields = entry.rows.filter((r) => r.field && (labels[r.field] || r.field.startsWith("cf:")));
    const home = first.notePersonId ? `/people/${first.notePersonId}` : first.noteCompanyId ? `/companies/${first.noteCompanyId}` : first.noteDealId ? `/deals/${first.noteDealId}` : null;
    // 014: "Changed by the assistant · confirmed by voice/tap" (FR-023); 016: "Edited"; 017: "Created" or "Edited" by a key, app or AI client.
    const title = first.originKind
      ? t(created ? "origin.created" : "voice.changes.inlineChanged")
      : first.source === "inline"
        ? t("voice.changes.inlineChanged")
        : first.source === "assistant"
          ? `${t(created ? "voice.changes.assistantCreated" : "voice.changes.assistantChanged")} · ${t(first.confirmedVia === "voice" ? "voice.changes.viaVoice" : "voice.changes.viaTap")}`
          : t(created ? "voice.changes.created" : "voice.changes.changed");
    const Icon = first.originKind ? Plug : first.source === "inline" ? Pencil : Mic;
    const label = (field: string) => (field.startsWith("cf:") ? (show.label(field) ?? t("fields.deleted")) : t(labels[field]));
    return (
      <TimelineEntry
        key={entry.id}
        at={entry.createdAt.toISOString()}
        time={time}
        marker="system"
        title={
          <>
            <Icon aria-hidden="true" className="mr-1.5 inline size-3.5 align-[-0.125rem] text-text-secondary" />
            <span className="font-medium">
              {home && !home.endsWith(recordId) ? (
                <Link href={home} className="text-brand-ink underline-offset-4 hover:underline">
                  {title}
                </Link>
              ) : (
                title
              )}
            </span>{" "}
            <span className="text-text-secondary [overflow-wrap:anywhere]">{whoDid(t, first, first.actorName)}</span>
          </>
        }
      >
        {fields.length > 0 && (
          <ul className="grid gap-0.5 text-sm text-text-secondary">
            {fields.map((r) => (
              <li key={r.id} className="[overflow-wrap:anywhere]">
                {t("voice.changes.field", { field: label(r.field!), before: show(r.field!, r.before, first.currency), after: show(r.field!, r.after, first.currency) })}
              </li>
            ))}
          </ul>
        )}
      </TimelineEntry>
    );
  };
}
