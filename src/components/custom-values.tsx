import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { CustomFieldDef } from "@/lib/crm-constants";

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

/** A filled custom value as a detail page shows it (016: the display of its inline field); null when empty. */
export function customDisplay(text: (f: CustomFieldDef, value: unknown) => string | null, f: CustomFieldDef, value: unknown): ReactNode {
  const shown = text(f, value);
  if (!shown) return null;
  const raw = String(value);
  // Only http(s) URLs are stored (the website rule), checked again so a link can never run script (SR-003).
  if (f.type === "url" && /^https?:\/\//i.test(raw)) {
    return <a href={raw} target="_blank" rel="noopener noreferrer" className={`font-medium text-brand-ink ${link}`}>{raw.replace(/^https?:\/\//i, "")}</a>;
  }
  if (f.type === "email") return <a href={`mailto:${raw}`} className={link}>{raw}</a>;
  if (f.type === "phone") return <a href={`tel:${raw.replace(/[^\d+]/g, "")}`} className={`tabular-nums ${link}`}>{raw}</a>;
  if (f.type === "number" || f.type === "money" || f.type === "date") return <span className="tabular-nums">{shown}</span>;
  return shown;
}
