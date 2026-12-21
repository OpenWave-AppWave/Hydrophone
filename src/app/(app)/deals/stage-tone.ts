import type { StageKind } from "@/lib/crm-constants";

export type StageTone = "stage1" | "stage2" | "stage3" | "stage4" | "stage5" | "stage6";

/**
 * A deal stage on the Ocean stage ramp (DESIGN.md v3): open stages spread over stage1…stage5 in board order, Won is
 * always stage6 (the success hue); a pipeline may hold up to 30 stages, so neighbours can share a step.
 */
export function stageTone(kind: StageKind, index: number, openCount: number): StageTone {
  if (kind === "won") return "stage6";
  const step = openCount <= 1 ? 0 : Math.round((Math.min(index, openCount - 1) * 4) / (openCount - 1));
  return `stage${step + 1}` as StageTone;
}

/** The 8 px square that marks a stage (a board column, a timeline move) in its ramp colour; Lost stays muted. */
export const STAGE_MARK: Record<StageTone | "lost", string> = {
  stage1: "bg-stage-1",
  stage2: "bg-stage-2",
  stage3: "bg-stage-3",
  stage4: "bg-stage-4",
  stage5: "bg-stage-5",
  stage6: "bg-stage-6",
  lost: "bg-muted-foreground",
};
