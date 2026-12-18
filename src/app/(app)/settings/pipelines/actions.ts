"use server";

import { getTranslations } from "next-intl/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { MAX_PIPELINES, MAX_STAGES } from "@/lib/crm-constants";
import { stageNameInput } from "@/lib/crm-input";
import { withoutQueryValues } from "@/lib/db";
import { addStage, archivePipeline, createPipeline, deleteStage, type PipelineResult, renamePipeline, renameStage, reorderPipelines, reorderStages } from "@/lib/pipelines";
import { requireMember } from "@/lib/session";

// The board, the forms and every deal page show pipelines and stages: refresh them all.
const refresh = () => revalidatePath("/(app)", "layout");
const notFound = { ok: false, error: "not_found" } as const;
const id = z.uuid();
const optionalId = z.union([z.literal(""), z.uuid()]).transform((s) => s || null);

async function run<T extends object>(work: Promise<PipelineResult<T>>) {
  const result = await withoutQueryValues(work);
  if (result.ok) refresh();
  return result;
}
/** The trimmed name, or its first issue as a message code (`required`, `too_long`). */
function named(input: unknown) {
  const parsed = stageNameInput.safeParse(input);
  return parsed.success ? ({ ok: true, name: parsed.data } as const) : ({ ok: false, error: parsed.error.issues[0].message } as const);
}

/** New pipelines start with stages named in the member's language (US4-1). */
export async function createPipelineAction(name: unknown) {
  const { user } = await requireMember();
  const input = named(name);
  if (!input.ok) return input;
  const t = await getTranslations("settings.pipelines.defaults");
  return run(createPipeline(user.id, input.name, { open: t("open"), won: t("won"), lost: t("lost") }));
}

export async function renamePipelineAction(pipelineId: string, name: unknown) {
  const { user } = await requireMember();
  const input = named(name);
  if (!input.ok) return input;
  const target = id.safeParse(pipelineId);
  if (!target.success) return notFound;
  return run(renamePipeline(target.data, input.name, user.id));
}

export async function reorderPipelinesAction(ids: unknown) {
  const { user } = await requireMember();
  const parsed = z.array(id).max(MAX_PIPELINES).safeParse(ids);
  if (!parsed.success) return { ok: false, error: "invalid" } as const;
  return run(reorderPipelines(parsed.data, user.id));
}

/** `targetPipelineId`/`targetStageId`: where its deals go; empty when it holds none. */
export async function archivePipelineAction(pipelineId: string, targetPipelineId: string, targetStageId: string) {
  const { user } = await requireMember();
  const args = z.tuple([id, optionalId, optionalId]).safeParse([pipelineId, targetPipelineId, targetStageId]);
  if (!args.success) return notFound;
  const [source, targetPipeline, targetStage] = args.data;
  return run(archivePipeline(source, targetPipeline && targetStage ? { pipelineId: targetPipeline, stageId: targetStage } : null, user.id));
}

export async function addStageAction(pipelineId: string, name: unknown) {
  const { user } = await requireMember();
  const input = named(name);
  if (!input.ok) return input;
  const target = id.safeParse(pipelineId);
  if (!target.success) return notFound;
  return run(addStage(target.data, input.name, user.id));
}

export async function renameStageAction(stageId: string, name: unknown) {
  const { user } = await requireMember();
  const input = named(name);
  if (!input.ok) return input;
  const target = id.safeParse(stageId);
  if (!target.success) return notFound;
  return run(renameStage(target.data, input.name, user.id));
}

export async function reorderStagesAction(pipelineId: string, ids: unknown) {
  const { user } = await requireMember();
  const target = id.safeParse(pipelineId);
  const parsed = z.array(id).max(MAX_STAGES).safeParse(ids);
  if (!target.success || !parsed.success) return { ok: false, error: "invalid" } as const;
  return run(reorderStages(target.data, parsed.data, user.id));
}

/** `targetId`: where its deals go; empty when it holds none. */
export async function deleteStageAction(stageId: string, targetId: string) {
  const { user } = await requireMember();
  const args = z.tuple([id, optionalId]).safeParse([stageId, targetId]);
  if (!args.success) return notFound;
  return run(deleteStage(args.data[0], args.data[1], user.id));
}
