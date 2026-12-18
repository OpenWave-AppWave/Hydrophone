import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { MAX_PIPELINES } from "@/lib/crm-constants";
import { withoutQueryValues } from "@/lib/db";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { archivePipelineAction, createPipelineAction, renamePipelineAction, reorderPipelinesAction } from "./actions";
import { ArchivePipelineDialog, MoveButtons, NameDialog } from "./controls";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("settings"))("tabs.pipelines") };
}

/** Settings → Pipelines (US4, US5): the active pipelines in board-switcher order, each with its stages and deals. */
export default async function PipelinesPage() {
  await requireMember();
  const [pipelines, t] = await Promise.all([withoutQueryValues(activePipelines()), getTranslations()]);
  const ids = pipelines.map((p) => p.id);
  return (
    <section aria-labelledby="pipelines-title" className="glass-dense grid gap-4 rounded-lg p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-0.5">
          <h2 id="pipelines-title" className="text-base font-semibold">
            {t("settings.pipelines.title")}
          </h2>
          <p className="text-sm text-text-secondary">{t("pageHeader.pipelines")}</p>
          <p className="text-sm text-text-secondary tabular-nums">{t("settings.pipelines.count", { count: pipelines.length, max: MAX_PIPELINES })}</p>
        </div>
        {pipelines.length < MAX_PIPELINES && (
          <NameDialog
            add
            label={t("settings.pipelines.add")}
            title={t("settings.pipelines.addTitle")}
            description={t("settings.pipelines.addBody")}
            submit={t("settings.pipelines.add")}
            action={createPipelineAction}
            done="created"
          />
        )}
      </div>
      <ol className="grid divide-y divide-border">
        {pipelines.map((p, i) => {
          const deals = p.stages.reduce((sum, s) => sum + s.deals, 0);
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
              <div className="grid min-w-0 gap-0.5">
                <Link href={`/settings/pipelines/${p.id}`} className="font-medium [overflow-wrap:anywhere] text-brand-ink underline-offset-4 hover:underline max-md:py-2">
                  {p.name}
                </Link>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {t("settings.pipelines.stageCount", { count: p.stages.length })} · {t("settings.pipelines.dealCount", { count: deals })}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1">
                <MoveButtons ids={ids} index={i} name={p.name} action={reorderPipelinesAction} />
                <Link
                  href={`/settings/pipelines/${p.id}`}
                  aria-label={t("settings.pipelines.stagesNamed", { name: p.name })}
                  className="inline-flex h-8 items-center rounded-md px-3 text-sm font-medium hover:bg-accent max-md:h-11"
                >
                  {t("settings.pipelines.stages")}
                </Link>
                <NameDialog
                  label={t("settings.pipelines.rename")}
                  title={t("settings.pipelines.renameTitle", { name: p.name })}
                  initial={p.name}
                  submit={t("settings.pipelines.save")}
                  action={renamePipelineAction.bind(null, p.id)}
                  done="renamed"
                />
                <ArchivePipelineDialog
                  pipeline={{ name: p.name, deals }}
                  targets={pipelines.filter((o) => o.id !== p.id).map((o) => ({ id: o.id, name: o.name, stages: o.stages }))}
                  action={archivePipelineAction.bind(null, p.id)}
                />
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
