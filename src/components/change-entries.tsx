import { Mic, Pencil } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import type { ReactNode } from "react";
import type { voiceChangesFor } from "@/lib/extraction/read";
import type { FormType } from "@/lib/extraction/context";
import { valueFormatter } from "@/lib/field-text";

export type ChangeRow = Awaited<ReturnType<typeof voiceChangesFor>>[number];
export type ChangeGroup = { kind: "voice_change"; id: string; createdAt: Date; rows: ChangeRow[] };

// Fields whose changes are shown, by record type (FR-019): voice, assistant and inline ones.
const FIELD_LABELS: Record<FormType, Record<string, string>> = {
  person: { firstName: "people.fields.firstName", lastName: "people.fields.lastName", email: "people.fields.email", phone: "people.fields.phone", title: "people.fields.title", companyId: "people.fields.company" },
  company: { name: "companies.fields.name", website: "companies.fields.website", phone: "companies.fields.phone", city: "companies.fields.city", description: "views.fields.company.description" },
  deal: { title: "deals.fields.title", amountMinor: "deals.fields.amount", currency: "deals.fields.currency", stageId: "deals.fields.stage", expectedClose: "deals.fields.expectedClose", companyId: "deals.fields.company", personId: "deals.fields.person", ownerId: "deals.fields.owner", lostReason: "deals.fields.lostReason" },
  task: { title: "tasks.fields.title", dueDate: "tasks.fields.dueDate", dueTime: "tasks.fields.dueTime", assigneeId: "tasks.fields.assignee", personId: "views.fields.task.personId", companyId: "views.fields.task.companyId", dealId: "views.fields.task.dealId", doneAt: "views.fields.task.doneAt" },
};

/** One entry per save or confirm: its rows share the source, the note, the actor and the transaction time. */
export function changeGroups(rows: ChangeRow[]): ChangeGroup[] {
  const groups = new Map<string, ChangeGroup>();
  for (const row of rows) {
    const key = `${row.source}:${row.noteId}:${row.actorId}:${row.createdAt.getTime()}`;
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
  return function changeEntry(entry: ChangeGroup, when: ReactNode) {
    const first = entry.rows[0];
    const created = entry.rows.some((r) => r.field === null);
    const fields = entry.rows.filter((r) => r.field && (labels[r.field] || r.field.startsWith("cf:")));
    const home = first.notePersonId ? `/people/${first.notePersonId}` : first.noteCompanyId ? `/companies/${first.noteCompanyId}` : first.noteDealId ? `/deals/${first.noteDealId}` : null;
    // 014: "Changed by the assistant · confirmed by voice/tap" (FR-023); 016: "Edited".
    const title =
      first.source === "inline"
        ? t("voice.changes.inlineChanged")
        : first.source === "assistant"
          ? `${t(created ? "voice.changes.assistantCreated" : "voice.changes.assistantChanged")} · ${t(first.confirmedVia === "voice" ? "voice.changes.viaVoice" : "voice.changes.viaTap")}`
          : t(created ? "voice.changes.created" : "voice.changes.changed");
    const Icon = first.source === "inline" ? Pencil : Mic;
    const label = (field: string) => (field.startsWith("cf:") ? (show.label(field) ?? t("fields.deleted")) : t(labels[field]));
    return (
      <li key={entry.id} className="flex items-start gap-3 px-3 py-1">
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-text-secondary">
          <Icon className="size-3.5" />
        </span>
        <div className="grid min-w-0 gap-0.5 text-sm">
          <p className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <span className="font-medium">
              {home && !home.endsWith(recordId) ? (
                <Link href={home} className="text-brand-ink underline-offset-4 hover:underline">
                  {title}
                </Link>
              ) : (
                title
              )}
            </span>
            <span className="text-text-secondary">{first.actorName ?? t("notes.unknownAuthor")}</span>
            {when}
          </p>
          {fields.length > 0 && (
            <ul className="grid gap-0.5 text-text-secondary">
              {fields.map((r) => (
                <li key={r.id} className="[overflow-wrap:anywhere]">
                  {t("voice.changes.field", { field: label(r.field!), before: show(r.field!, r.before, first.currency), after: show(r.field!, r.after, first.currency) })}
                </li>
              ))}
            </ul>
          )}
        </div>
      </li>
    );
  };
}
