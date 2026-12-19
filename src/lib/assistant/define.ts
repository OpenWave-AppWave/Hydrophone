import type { z } from "zod";
import type { PendingChange } from "@/lib/assistant/confirm";
import type { AssistantCard } from "@/lib/assistant/events";
import type { RefEntry, Refs } from "@/lib/assistant/refs";

/**
 * 014: what every tool module shares (kept apart from `tools.ts`, which imports them all, so no module cycle).
 */
export type ToolKind = "read" | "navigate" | "propose";
export type ToolCtx = { memberId: string; conversationId: string; locale: "pl" | "en"; now: Date; refs: Refs };
export type ToolResult = { data: unknown; card?: AssistantCard; href?: string; label?: string; pending?: PendingChange; invalid?: boolean };
export type AssistantTool<S extends z.ZodType = z.ZodType> = { name: string; kind: ToolKind; description: string; params: S; run(ctx: ToolCtx, args: z.output<S>): Promise<ToolResult> };

/** Keeps each tool's argument type inside its definition. */
export const defineTool = <S extends z.ZodType>(tool: AssistantTool<S>) => tool as unknown as AssistantTool;

const PATHS = { person: "/people/", company: "/companies/", deal: "/deals/", task: "/tasks/" } as const;
/** The page of a record shown by a tool (fixed route maps, ids only: SR-005). */
export const hrefFor = (entry: Pick<RefEntry, "type" | "id">) => `${PATHS[entry.type as keyof typeof PATHS] ?? "/"}${entry.id}`;
