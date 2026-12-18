import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { CustomFieldDef } from "@/lib/crm-constants";
import type { CustomValues } from "@/lib/custom-fields";

/**
 * Stored custom values as text for the locale (FR-008, FR-014): money and numbers through Intl, dates medium, options
 * by label. Detail pages hide archived options; `history` (timeline) names them, and a purged one as deleted.
 */
export async function customFormatter() {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  return (f: CustomFieldDef, value: unknown, history = false): string | null => {
    if (value === null || value === undefined || value === "") return null;
    switch (f.type) {
      case "number":
        return format.number(Number(value), { maximumFractionDigits: 15 });
      case "money": {
        const money = value as { minor: number; currency: string };
        return format.number(money.minor / 100, { style: "currency", currency: money.currency });
      }
      case "date":
        return format.dateTime(new Date(`${value}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
      case "select":
      case "multi_select": {
        const labels = [value].flat().flatMap((id) => {
          const option = f.options.find((o) => o.id === id);
          if (option) return history || !option.archived ? [option.label] : [];
          return history ? [t("fields.deletedOption")] : [];
        });
        return labels.length ? format.list(labels) : null;
      }
      case "checkbox":
        return value === true ? t("fields.yes") : null;
      default:
        return String(value);
    }
  };
}

const link = "underline-offset-4 hover:underline";

/** `[label, value]` of the filled custom fields, in order, for a detail page's `details` list. */
export async function customDetails(fields: CustomFieldDef[], custom: CustomValues): Promise<[string, ReactNode][]> {
  const text = await customFormatter();
  return fields.flatMap((f): [string, ReactNode][] => {
    const shown = text(f, custom[f.id]);
    if (!shown) return [];
    const raw = String(custom[f.id]);
    // Only http(s) URLs are stored (the website rule), checked again so a link can never run script (SR-003).
    if (f.type === "url" && /^https?:\/\//i.test(raw)) {
      return [[f.label, <a key={f.id} href={raw} target="_blank" rel="noopener noreferrer" className={`font-medium text-brand-ink ${link}`}>{raw.replace(/^https?:\/\//i, "")}</a>]];
    }
    if (f.type === "email") return [[f.label, <a key={f.id} href={`mailto:${raw}`} className={link}>{raw}</a>]];
    if (f.type === "phone") return [[f.label, <a key={f.id} href={`tel:${raw.replace(/[^\d+]/g, "")}`} className={`tabular-nums ${link}`}>{raw}</a>]];
    if (f.type === "number" || f.type === "money" || f.type === "date") return [[f.label, <span key={f.id} className="tabular-nums">{shown}</span>]];
    return [[f.label, shown]];
  });
}
