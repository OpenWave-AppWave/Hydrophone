import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { EmptyState } from "@/components/empty-state";
import { SectionTabs } from "@/components/section-tabs";
import { Badge } from "@/components/ui/badge";
import { CUSTOM_ENTITIES, MAX_AI_FIELDS, MAX_FIELDS } from "@/lib/crm-constants";
import { activeFields, archivedFields, archivedOptionRecords } from "@/lib/custom-fields";
import { withoutQueryValues } from "@/lib/db";
import { requireMember } from "@/lib/session";
import { ArchivedActions, FieldRowActions } from "./field-actions";
import { FieldDialog } from "./field-dialog";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings"))("tabs.fields") };
}

const ENTITY = z.enum(CUSTOM_ENTITIES).catch("person");

/** Settings → Fields (US1, US3): one tab per record type, its active fields in order, then the archived ones. */
export default async function FieldsPage({ searchParams }: PageProps<"/settings/fields">) {
  await requireMember();
  const { entity: param } = await searchParams;
  const entity = ENTITY.parse(Array.isArray(param) ? param[0] : param);
  // `optionCounts`: how many records hold each archived option, for its Delete permanently dialog.
  const [active, archived, optionCounts, t] = await Promise.all([
    withoutQueryValues(activeFields(entity)),
    withoutQueryValues(archivedFields(entity)),
    withoutQueryValues(archivedOptionRecords(entity)),
    getTranslations(),
  ]);
  const aiCount = active.filter((f) => f.aiFill).length;
  const name = t(`fields.entities.${entity}`);
  const tabs = CUSTOM_ENTITIES.map((e) => ({ href: `/settings/fields?entity=${e}`, label: t(`fields.entities.${e}`) }));

  return (
    <div className="grid gap-4">
      <SectionTabs label={t("fields.entitiesLabel")} tabs={tabs} current={`/settings/fields?entity=${entity}`} />
      <section aria-labelledby="fields-title" className="glass-dense grid gap-4 rounded-lg p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-0.5">
            <h2 id="fields-title" className="text-base font-semibold">
              {t("fields.activeTitle", { entity: name })}
            </h2>
            <p className="text-sm text-text-secondary tabular-nums">{t("fields.counts", { count: active.length, max: MAX_FIELDS, ai: aiCount, aiMax: MAX_AI_FIELDS })}</p>
          </div>
          {active.length < MAX_FIELDS && <FieldDialog entity={entity} aiCount={aiCount} optionCounts={{}} />}
        </div>
        {active.length === 0 ? (
          <EmptyState compact headingLevel={3} title={t("fields.empty", { entity: name })} description={t("fields.emptyBody")} />
        ) : (
          <ol className="grid divide-y divide-border">
            {active.map((f, i) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                <div className="grid min-w-0 gap-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{f.label}</span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{t(`fields.types.${f.type}`)}</Badge>
                    {f.aiFill && <Badge variant="info">{t("fields.aiBadge")}</Badge>}
                    {(f.type === "select" || f.type === "multi_select") && (
                      <span className="text-xs text-muted-foreground tabular-nums">{t("fields.optionCount", { count: f.options.filter((o) => !o.archived).length })}</span>
                    )}
                  </span>
                </div>
                <FieldRowActions id={f.id} label={f.label} first={i === 0} last={i === active.length - 1}>
                  <FieldDialog entity={entity} field={f} aiCount={aiCount} optionCounts={optionCounts} />
                </FieldRowActions>
              </li>
            ))}
          </ol>
        )}
      </section>
      {archived.length > 0 && (
        <section aria-labelledby="archived-title" className="glass-dense grid gap-3 rounded-lg p-5">
          <div className="grid gap-0.5">
            <h2 id="archived-title" className="flex items-baseline gap-2 text-base font-semibold">
              {t("fields.archivedTitle")}
              <span className="text-sm font-normal text-text-secondary tabular-nums">{archived.length}</span>
            </h2>
            <p className="text-sm text-text-secondary">{t("fields.archivedIntro")}</p>
          </div>
          <ul className="grid divide-y divide-border">
            {archived.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                <div className="grid min-w-0 gap-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{f.label}</span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline">{t(`fields.types.${f.type}`)}</Badge>
                    <span className="text-xs text-muted-foreground tabular-nums">{t("fields.records", { count: f.records })}</span>
                  </span>
                </div>
                <ArchivedActions id={f.id} label={f.label} records={f.records} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
