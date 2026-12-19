import { z } from "zod";
import { type ChatTool, jsonSchemaFor } from "@/lib/ai/chat";
import { BRIEF_TOOLS } from "@/lib/assistant/briefs";
import { PROPOSE_TOOLS } from "@/lib/assistant/changes";
import type { AssistantTool, ToolCtx, ToolKind, ToolResult } from "@/lib/assistant/define";
import { isInternalPath } from "@/lib/assistant/events";
import { NAV_TOOLS } from "@/lib/assistant/nav";
import { READ_TOOLS } from "@/lib/assistant/reads";
import { plain } from "@/lib/extraction/schema";

/**
 * 014 (FR-015, SR-003, SR-004): the assistant's tool layer, shared with 015. An allow-list of typed tools, each with a
 * strict zod schema whose JSON Schema the model sees. `runTool` validates the arguments and runs the tool; it does not
 * count, bind or record anything: callers go through `loop.ts`'s `callTool` (the contract 015 uses).
 */
export { isInternalPath };
export type { AssistantTool, ToolCtx, ToolKind, ToolResult } from "@/lib/assistant/define";

export const TOOLS: readonly AssistantTool[] = [...READ_TOOLS, ...BRIEF_TOOLS, ...NAV_TOOLS, ...PROPOSE_TOOLS];
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
export const toolKind = (name: string) => BY_NAME.get(name)?.kind;

export const TOOL_DEFINITIONS: { name: string; description: string; parameters: unknown }[] = TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: jsonSchemaFor(t.params) }));
export const chatTools = (): ChatTool[] => TOOL_DEFINITIONS.map((fn) => ({ type: "function", function: fn }));

export const MAX_ARGUMENTS = 4_000;

/** Validates and runs one call; refused calls are results the model can read, never exceptions. */
export async function runTool(ctx: ToolCtx, name: string, rawArgs: string): Promise<ToolResult & { kind?: ToolKind }> {
  const tool = BY_NAME.get(name);
  if (!tool) return { data: { error: "unknown_tool" } };
  if (rawArgs.length > MAX_ARGUMENTS) return { data: { error: "invalid_arguments", issues: "too long" }, invalid: true, kind: tool.kind };
  let value: unknown;
  try {
    value = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { data: { error: "invalid_arguments", issues: "not JSON" }, invalid: true, kind: tool.kind };
  }
  const parsed = tool.params.safeParse(value);
  // Paths and messages only, never the values (SR-013).
  if (!parsed.success) return { data: { error: "invalid_arguments", issues: z.prettifyError(parsed.error).slice(0, 1_000) }, invalid: true, kind: tool.kind };
  return { ...(await tool.run(ctx, parsed.data)), kind: tool.kind };
}

const TOOL_MESSAGE_MAX = 6_000;
const clean = (value: unknown): unknown =>
  typeof value === "string" ? plain(value) : Array.isArray(value) ? value.map(clean) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)])) : value;

/** SR-004: tool data as one untrusted block, strings without `<`/`>`, at most 6 000 characters. */
export function toolMessage(data: unknown) {
  const json = JSON.stringify(clean(data)) ?? "null";
  return `<tool_data untrusted="true">${json.length > TOOL_MESSAGE_MAX ? `${json.slice(0, TOOL_MESSAGE_MAX)}…` : json}</tool_data>`;
}
