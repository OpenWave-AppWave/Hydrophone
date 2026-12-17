import { Badge } from "@/components/ui/badge";

/** Open stages read as information, Won as success, Lost as neutral (the badge adds the dot). */
export function StageBadge({ stage, label }: { stage: string; label: string }) {
  return (
    <Badge variant={stage === "won" ? "success" : stage === "lost" ? "neutral" : "info"}>
      {label}
    </Badge>
  );
}
