import type { ProposalKind } from "@/lib/extraction/schema";
import type { KeyedProposal } from "@/lib/live/prompt";

/** 011: what the live panel shows of a proposal during speech: its key, kind and values (read-only, FR-011). */
export type LiveProposalView = { key: string; kind: ProposalKind; targetId: string | null; values: Record<string, string>; labels: Record<string, string> };

export const proposalViews = (proposals: KeyedProposal[]): LiveProposalView[] =>
  proposals.map((p) => ({ key: p.key, kind: p.kind, targetId: p.targetId, values: p.payload.values, labels: p.payload.labels ?? {} }));
