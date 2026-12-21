import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { StageBadge, toneOf } from "@/app/(app)/deals/stage-badge";
import { MAX_STAGES } from "@/lib/crm-constants";
import { withoutQueryValues } from "@/lib/db";
import { activePipelines } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";
import { addStageAction, deleteStageAction, renameStageAction, reorderStagesAction } from "../actions";
import { DeleteStageDialog, MoveButtons, NameDialog } from "../controls";

const load = async (id: string) => (await withoutQueryValues(activePipelines())).find((p) => p.id === id);

export async function generateMetadata({ params }: PageProps<"/settings/pipelines/[id]">): Promise<Metadata> {
  await requireMember();
  const found = await load((await params).id);
  return { title: found?.name ?? (await getTranslations("settings"))("tabs.pipelines") };
}

/**
 * One pipeline's stages (US4, US5): open ones in board order with Up/Down, then won and lost (rename only). Delete asks
 * where the stage's deals go.
 */
export default async function PipelineStagesPage({ params }: PageProps<"/settings/pipelines/[id]">) {
  await requireMember();
  const [found, t] = await Promise.all([load((await params).id), getTranslations()]);
  if (!found) notFound();
  const open = found.stages.filter((s) => s.kind === "open");
  const openIds = open.map((s) => s.id);
  return (
    <div className="grid gap-4">
      <Link href="/settings/pipelines" className="inline-flex items-center gap-1.5 justify-self-start text-sm font-medium text-brand-ink underline-offset-4 hover:underline max-md:min-h-11">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t("settings.pipelines.back")}
      </Link>
      <section aria-labelledby="stages-title" className="surface-panel grid gap-4 rounded-lg p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-0.5">
            <h2 id="stages-title" className="text-base font-medium [overflow-wrap:anywhere]">
              {t("settings.pipelines.stagesTitle", { name: found.name })}
            </h2>
            <p className="text-sm text-text-secondary">{t("settings.pipelines.stagesIntro")}</p>
            <p className="text-sm text-text-secondary tabular-nums">{t("settings.pipelines.stagesCount", { count: found.stages.length, max: MAX_STAGES })}</p>
          </div>
          {found.stages.length < MAX_STAGES && (
            <NameDialog
              add
              label={t("settings.pipelines.addStage")}
              title={t("settings.pipelines.addStageTitle", { name: found.name })}
              description={t("settings.pipelines.addStageBody")}
              submit={t("settings.pipelines.addStage")}
              action={addStageAction.bind(null, found.id)}
              done="stageAdded"
            />
          )}
        </div>
        <ol className="grid divide-y divide-border">
          {found.stages.map((s) => {
            const index = openIds.indexOf(s.id);
            return (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2.5">
                <div className="grid min-w-0 gap-1">
                  <span className="font-medium [overflow-wrap:anywhere]">{s.name}</span>
                  <span className="flex flex-wrap items-center gap-1.5">
                    <StageBadge kind={s.kind} tone={toneOf(found.stages, s.id)} label={t(`settings.pipelines.kinds.${s.kind}`)} />
                    <span className="text-xs text-muted-foreground tabular-nums">{t("settings.pipelines.dealCount", { count: s.deals })}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-end gap-1">
                  {index >= 0 && <MoveButtons ids={openIds} index={index} name={s.name} action={reorderStagesAction.bind(null, found.id)} />}
                  <NameDialog
                    label={t("settings.pipelines.rename")}
                    title={t("settings.pipelines.renameTitle", { name: s.name })}
                    initial={s.name}
                    submit={t("settings.pipelines.save")}
                    action={renameStageAction.bind(null, s.id)}
                    done="renamed"
                  />
                  {index >= 0 && open.length > 1 && (
                    <DeleteStageDialog stage={{ name: s.name, deals: s.deals }} targets={found.stages.filter((o) => o.id !== s.id)} action={deleteStageAction.bind(null, s.id)} />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
