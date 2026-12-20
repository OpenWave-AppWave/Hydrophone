import { getLocale, getTranslations } from "next-intl/server";
import type { ComponentProps, ReactNode } from "react";
import { CrmField } from "@/components/crm-field";
import { customDisplay, customFormatter } from "@/components/custom-values";
import { CURRENCIES, CUSTOM_MAX } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import { activeFields } from "@/lib/custom-fields";
import { formValues } from "@/lib/extraction/context";
import { type InlineType, unitFor } from "@/lib/inline-edit";
import { activeMembers } from "@/lib/team";

/** Unit labels (the record pages' own field labels). */
const LABELS: Record<InlineType, Record<string, string>> = {
  person: { name: "views.fields.person.name", email: "people.fields.email", phone: "people.fields.phone", title: "people.fields.title", companyId: "people.fields.company" },
  company: { name: "companies.fields.name", website: "companies.fields.website", phone: "companies.fields.phone", city: "companies.fields.city", description: "views.fields.company.description" },
  deal: { title: "deals.fields.title", amount: "deals.fields.amount", ownerId: "deals.fields.owner", companyId: "deals.fields.company", personId: "deals.fields.person", expectedClose: "deals.fields.expectedClose", lostReason: "deals.fields.lostReason" },
  task: { title: "tasks.fields.title", due: "views.fields.task.dueDate", assigneeId: "tasks.fields.assignee", record: "tasks.fields.link" },
};
const MAXES: Record<string, number> = { name: MAX.name, email: MAX.email, phone: MAX.phone, city: MAX.city, website: MAX.website, description: MAX.description, lostReason: MAX.lostReason };
const EMPTY_CHOICE: Record<string, string> = { "person:companyId": "people.fields.noCompany", "deal:companyId": "deals.fields.noCompany", "deal:personId": "deals.fields.noPerson", "deal:ownerId": "deals.fields.noOwner", "task:assigneeId": "tasks.unassigned", "task:record": "tasks.fields.noLink" };
const LINK_KINDS = ["email", "phone", "url", "record"];

export type Extra = { currentLabel?: string; scope?: string; variant?: "detail" | "cell"; editHref?: string; focusFallback?: string };

/**
 * 016: what a record type's inline fields need on the server, once per page: `props` gives a field's `CrmField` props
 * for a row (null when the field is not inline-editable), `loaded` from the same `formValues` the save compares (SE-2).
 */
export async function inlineKit(type: InlineType) {
  const [t, locale, fields, members] = await Promise.all([getTranslations(), getLocale(), activeFields(type), type === "deal" || type === "task" ? activeMembers() : []]);
  const decimal = locale === "pl" ? "," : ".";
  const props = (row: Record<string, unknown> & { id: string }, field: string, display: ReactNode, extra: Extra = {}): ComponentProps<typeof CrmField> | null => {
    const unit = unitFor(type, field, fields);
    if (!unit) return null;
    const form = formValues(type, row, fields);
    const loaded = Object.fromEntries(unit.keys.map((k) => [k, form[k] ?? ""]));
    const first = loaded[unit.keys[0]];
    const f = unit.customField;
    let options: { value: string; label: string }[] = [];
    if (f && (f.type === "select" || f.type === "multi_select")) {
      const held = new Set(first.split(","));
      options = f.options.filter((o) => !o.archived || held.has(o.id)).map((o) => ({ value: o.id, label: o.archived ? t("fields.archivedOption", { label: o.label }) : o.label }));
    }
    if (unit.kind === "member") {
      // A deactivated current owner or assignee stays selectable, so saving it unchanged keeps them.
      options = members.map((m) => ({ value: m.id, label: m.name }));
      if (first && !members.some((m) => m.id === first)) options.push({ value: first, label: extra.currentLabel ?? first });
    }
    const labelKey = LABELS[type][field];
    return {
      type,
      id: row.id,
      field,
      label: f ? f.label : t(labelKey),
      kind: unit.kind,
      loaded,
      display,
      empty: unit.kind === "money" || unit.kind === "due" ? !first : unit.keys.every((k) => !loaded[k]),
      link: LINK_KINDS.includes(unit.kind),
      options,
      currencies: CURRENCIES,
      emptyChoice: EMPTY_CHOICE[`${type}:${field}`] ? t(EMPTY_CHOICE[`${type}:${field}`]) : f?.type === "select" ? t("fields.noValue") : undefined,
      keyLabels:
        field === "name" && type === "person"
          ? { firstName: t("people.fields.firstName"), lastName: t("people.fields.lastName") }
          : unit.kind === "due"
            ? { dueDate: t("tasks.fields.dueDate"), dueTime: t("tasks.fields.dueTime") }
            : unit.kind === "money"
              ? { [unit.keys[1]]: t("fields.currencyOf", { label: f ? f.label : t(labelKey) }) }
              : undefined,
      max: f ? (f.type === "text" ? CUSTOM_MAX.text : f.type === "phone" ? MAX.phone : f.type === "url" ? MAX.website : f.type === "email" ? MAX.email : undefined) : field === "title" ? (type === "task" ? MAX.task : MAX.title) : MAXES[field],
      decimal,
      ...extra,
    };
  };
  return { t, fields, props };
}

export type DetailItem = { field: string; display: ReactNode; extra?: Extra } | { label: string; value: ReactNode };

/**
 * A record page's details (FR-001, FR-025): inline fields and read-only rows in the given order, then every active
 * custom field of the record type in field order; empty inline fields show "Add…".
 */
export async function InlineDetails({
  type,
  row,
  items,
  editHref,
  title,
  children,
}: {
  type: InlineType;
  row: Record<string, unknown> & { id: string; custom: Record<string, unknown> };
  items: DetailItem[];
  editHref: string;
  title: string;
  /** Shown above the list (the deal's stage control). */
  children?: ReactNode;
}) {
  const [{ t, fields, props }, text] = await Promise.all([inlineKit(type), customFormatter()]);
  const all: DetailItem[] = [...items, ...fields.map((f) => ({ field: `cf:${f.id}`, display: customDisplay(text, f, row.custom[f.id]) }))];
  return (
    <section aria-labelledby="details-title" className="glass-dense grid gap-3 rounded-lg p-5">
      <h2 id="details-title" className="text-base font-semibold">
        {title}
      </h2>
      {children}
      <dl className="grid gap-3 text-sm">
        {all.map((item) => {
          if ("label" in item) {
            return (
              <div key={item.label} className="grid gap-0.5">
                <dt className="text-xs text-muted-foreground">{item.label}</dt>
                <dd className="[overflow-wrap:anywhere]">{item.value || <span className="text-muted-foreground">{t("people.none")}</span>}</dd>
              </div>
            );
          }
          const p = props(row, item.field, item.display, { editHref, ...item.extra });
          if (!p) return null;
          return (
            <div key={item.field} className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">{p.label}</dt>
              <dd className="min-w-0">
                <CrmField key={`${type}:${row.id}:${item.field}`} {...p} />
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
