import { StagePath } from "@/components/stage-path";
import { Badge } from "@/components/ui/badge";
import type { StageKind, StageOption } from "@/lib/crm-constants";
import { type StageTone, stageTone } from "./stage-tone";

/** Open stages on their stage colour (info without one), Won as success, Lost as neutral; the label is the stored name. */
export function StageBadge({ kind, label, tone }: { kind: StageKind; label: string; tone?: StageTone }) {
  return <Badge variant={kind === "won" ? "success" : kind === "lost" ? "neutral" : (tone ?? "info")}>{label}</Badge>;
}

/** Where the deal stands in its pipeline: the open stages and Won in order; a lost deal shows its Lost stage as the exit. */
export function DealStagePath({ stages, stageId, label }: { stages: StageOption[]; stageId: string; label: string }) {
  const open = stages.filter((s) => s.kind === "open").length;
  const steps = stages.filter((s) => s.kind !== "lost").map((s, i) => ({ key: s.id, label: s.name, tone: stageTone(s.kind, i, open) }));
  const lost = stages.find((s) => s.id === stageId && s.kind === "lost");
  if (steps.length === 0) return null;
  return <StagePath label={label} steps={steps} current={lost ? -1 : steps.findIndex((s) => s.key === stageId)} exit={lost && { label: lost.name, tone: "neutral" }} />;
}

/** The tone of one stage within its pipeline's stages. */
export function toneOf(stages: StageOption[], stageId: string): StageTone | undefined {
  const open = stages.filter((s) => s.kind === "open");
  const i = open.findIndex((s) => s.id === stageId);
  return i >= 0 ? stageTone("open", i, open.length) : undefined;
}
