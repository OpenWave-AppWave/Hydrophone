import { inArray } from "drizzle-orm";
import { getFormatter, getTranslations } from "next-intl/server";
import { company, deal, person, user } from "@/db/schema";
import { customFormatter } from "@/components/custom-values";
import { allFields } from "@/lib/custom-fields";
import { db, withoutQueryValues } from "@/lib/db";
import type { FormType } from "@/lib/extraction/context";
import { nameSql } from "@/lib/people";
import { stageLabels } from "@/lib/pipelines";

const NAMED = { companyId: "company", personId: "person", dealId: "deal", ownerId: "member", assigneeId: "member" } as const;
type Kind = (typeof NAMED)[keyof typeof NAMED];

async function names(kind: Kind, ids: string[]): Promise<[string, string][]> {
  if (!ids.length) return [];
  const rows =
    kind === "company"
      ? await db.select({ id: company.id, name: company.name }).from(company).where(inArray(company.id, ids))
      : kind === "person"
        ? await db.select({ id: person.id, name: nameSql.mapWith(String) }).from(person).where(inArray(person.id, ids))
        : kind === "deal"
          ? await db.select({ id: deal.id, name: deal.title }).from(deal).where(inArray(deal.id, ids))
          : await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, ids));
  return rows.map((r) => [r.id, r.name]);
}

/**
 * 016 (FR-019): stored values of a record's fields as the page shows them: money, dates and numbers formatted, options
 * by label, stages, linked records and members by their current names; "—" when empty or gone. `values`: what will be
 * shown, so the names are read once per kind. `label` names a custom field.
 */
export async function valueFormatter(type: FormType, values: { field: string | null; value: unknown }[]) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const ids: Record<Kind, Set<string>> = { company: new Set(), person: new Set(), deal: new Set(), member: new Set() };
  for (const { field, value } of values) if (field && field in NAMED && typeof value === "string" && value) ids[NAMED[field as keyof typeof NAMED]].add(value);
  const custom = values.some((v) => v.field?.startsWith("cf:"));
  const [named, customDefs, customText, stages] = await Promise.all([
    withoutQueryValues(Promise.all((Object.keys(ids) as Kind[]).map(async (k) => [k, new Map(await names(k, [...ids[k]]))] as const))).then((e) => Object.fromEntries(e) as Record<Kind, Map<string, string>>),
    custom ? allFields(type) : [],
    custom ? customFormatter() : null,
    type === "deal" && values.some((v) => v.field === "stageId") ? withoutQueryValues(stageLabels()) : new Map(),
  ]);
  const show = (field: string, value: unknown, currency?: string | null): string => {
    if (field.startsWith("cf:")) {
      const def = customDefs.find((d) => `cf:${d.id}` === field);
      return (def && customText?.(def, value, true)) || "—";
    }
    if (value === null || value === undefined || value === "") return "—";
    if (field in NAMED) return named[NAMED[field as keyof typeof NAMED]].get(String(value)) ?? "—";
    if (field === "stageId") {
      const found = stages.get(String(value));
      return !found ? "—" : found.archived ? t("deals.archivedSuffix", { name: found.name }) : found.name;
    }
    if (field === "amountMinor") return format.number(Number(value) / 100, { style: "currency", currency: currency ?? "PLN" });
    if (field === "expectedClose" || field === "dueDate") return format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
    if (field === "dueTime") return String(value).slice(0, 5);
    if (field === "doneAt") return format.dateTime(new Date(String(value)), { dateStyle: "medium", timeStyle: "short" });
    return String(value);
  };
  // A custom field's current label, archived ones too; undefined once purged.
  return Object.assign(show, { label: (field: string) => customDefs.find((d) => `cf:${d.id}` === field)?.label });
}

/** A unit's stored value as one line of text (the conflict message, FR-014). */
export async function fieldText(type: FormType, columns: string[], raw: Record<string, unknown>) {
  const value = (c: string) => (c.startsWith("cf:") ? (raw.custom as Record<string, unknown>)[c.slice(3)] : raw[c]);
  const show = await valueFormatter(type, columns.map((field) => ({ field, value: value(field) })));
  // The amount carries its currency; the name is one line.
  const parts = columns.filter((c) => !(c === "currency" && columns.includes("amountMinor"))).map((c) => show(c, value(c), raw.currency as string | null));
  return parts.filter((p) => p !== "—").join(" ") || "—";
}
