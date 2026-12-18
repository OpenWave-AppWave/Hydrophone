import { Badge } from "@/components/ui/badge";
import type { StageKind } from "@/lib/crm-constants";

/** Open stages read as information, Won as success, Lost as neutral (the badge adds the dot); the label is the stored name. */
export function StageBadge({ kind, label }: { kind: StageKind; label: string }) {
  return <Badge variant={kind === "won" ? "success" : kind === "lost" ? "neutral" : "info"}>{label}</Badge>;
}
