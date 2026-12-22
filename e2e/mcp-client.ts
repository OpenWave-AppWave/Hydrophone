import type { APIRequestContext } from "@playwright/test";

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "e2e", version: "1" } };
export type Era = "2025-11-25" | "2026-07-28";

/** One request to /api/mcp as clients of both generations of the protocol send it. */
export async function rpc(request: APIRequestContext, key: string, era: Era, method: string, params: { name?: string } & Record<string, unknown> = {}) {
  const modern = era === "2026-07-28";
  const response = await request.post("/api/mcp", {
    data: { jsonrpc: "2.0", id: 1, method, params: modern ? { ...params, _meta: META } : params },
    headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", "mcp-protocol-version": era, ...(modern && { "mcp-method": method, ...(params.name && { "mcp-name": params.name }) }) },
  });
  return { status: response.status(), body: response.ok() ? JSON.parse((await response.text()).replace(/^[\s\S]*?^data: /m, "")) : null };
}

/** A tool's answer as the assistant reads it. */
export async function callTool(request: APIRequestContext, key: string, name: string, args: object) {
  const { body } = await rpc(request, key, "2026-07-28", "tools/call", { name, arguments: args });
  return JSON.parse(body.result.content[0].text);
}
