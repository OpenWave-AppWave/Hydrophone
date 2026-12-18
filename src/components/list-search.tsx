import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LiveFilterForm } from "@/components/live-filter-form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MAX } from "@/lib/crm-input";

// The view and its overrides (009) stay while the search changes.
const KEEP = ["view", "f", "sort", "cols", "layout", "pipeline"];

/** The one live search field of a list page (`?q=`, debounced, in the URL). */
export function ListSearch({ label, help, q }: { label: string; help: string; q?: string }) {
  return (
    <LiveFilterForm aria-label={label} keep={KEEP}>
      <div className="grid gap-1.5">
        <Label htmlFor="list-q">{label}</Label>
        <Input id="list-q" name="q" type="search" defaultValue={q} maxLength={MAX.name} aria-describedby="list-q-help" aria-keyshortcuts="/" className="w-full max-md:h-11 sm:w-80" />
        <p id="list-q-help" className="text-xs text-muted-foreground">
          {help}
        </p>
      </div>
    </LiveFilterForm>
  );
}

/** Previous / next under a list; keeps the search and any other filters in `params`. */
export async function Pager({ path, q, params, page, pages }: { path: string; q?: string; params?: Record<string, string>; page: number; pages: number }) {
  if (pages <= 1) return null;
  const t = await getTranslations("pagination");
  const href = (to: number) => `${path}?${new URLSearchParams({ ...params, ...(q && { q }), ...(to > 1 && { page: String(to) }) })}`;
  const link = "inline-flex items-center rounded-md px-2 font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11";
  return (
    <nav aria-label={t("label")} className="flex items-center justify-between gap-3 text-sm">
      {page > 1 ? (
        <Link href={href(page - 1)} className={link}>
          {t("previous")}
        </Link>
      ) : (
        <span />
      )}
      <span className="text-text-secondary tabular-nums">{t("page", { page, pages })}</span>
      {page < pages ? (
        <Link href={href(page + 1)} className={link}>
          {t("next")}
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
