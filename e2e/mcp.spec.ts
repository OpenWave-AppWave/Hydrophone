import type { APIRequestContext } from "@playwright/test";
import { createMember, expect, hitHeight, signIn, tag, test, wcagViolations } from "./fixtures";

const META = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {}, "io.modelcontextprotocol/clientInfo": { name: "e2e", version: "1" } };
/** One request as clients of both generations of the protocol send it. */
async function rpc(request: APIRequestContext, key: string, era: "2025-11-25" | "2026-07-28", method: string, params: { name?: string } & Record<string, unknown> = {}) {
  const modern = era === "2026-07-28";
  const response = await request.post("/api/mcp", {
    data: { jsonrpc: "2.0", id: 1, method, params: modern ? { ...params, _meta: META } : params },
    headers: { authorization: `Bearer ${key}`, accept: "application/json, text/event-stream", "mcp-protocol-version": era, ...(modern && { "mcp-method": method, ...(params.name && { "mcp-name": params.name }) }) },
  });
  return { status: response.status(), body: response.ok() ? JSON.parse((await response.text()).replace(/^[\s\S]*?^data: /m, "")) : null };
}

// 017 (US6): an AI client reads the CRM with tokens for people; a member turns them back into names.
test("an AI assistant reads with its own key and a member decodes its tokens", async ({ page, request }) => {
  const t = tag();
  await signIn(page, createMember("mcp"));
  await page.goto("/integrations");
  const card = page.getByRole("region", { name: "API and MCP", exact: true });
  const makeKey = async (kind: string, name: string) => {
    await card.getByLabel("Name").fill(name);
    await card.getByLabel(kind).check();
    await card.getByRole("button", { name: "Create key" }).click();
    await expect(card.getByRole("listitem").filter({ hasText: name })).toBeVisible();
    return card.getByLabel("New API key").inputValue();
  };
  const apiKey = await makeKey("For a tool (API)", `Tool ${t}`);
  await page.reload();
  await card.getByLabel("For an AI assistant (MCP)").check();
  // An assistant can only propose; real personal data is not on offer.
  await expect(card.getByLabel("Propose changes")).toBeVisible();
  await expect(card.getByLabel("Personal data")).toHaveCount(0);
  const key = await makeKey("For an AI assistant (MCP)", `Claude ${t}`);
  await expect(card.getByRole("listitem").filter({ hasText: `Claude ${t}` })).toContainText("AI assistant (MCP)");
  await expect(card.getByLabel("Command for Claude Code")).toHaveValue(/^claude mcp add --transport http hydrophone http.*\/api\/mcp --header "Authorization: Bearer YOUR_KEY"$/);

  const email = `mcp.${t}@example.com`;
  await page.goto("/people/new");
  await page.getByLabel("First name").fill("Ewa");
  await page.getByLabel("Last name").fill(`Tokenowa ${t}`);
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Ewa Tokenowa ${t}` })).toBeVisible();

  let token = "";
  for (const era of ["2025-11-25", "2026-07-28"] as const) {
    const list = await rpc(request, key, era, "tools/list");
    expect(list.body.result.tools.map((tool: { name: string }) => tool.name), era).toContain("get_timeline");
    const found = await rpc(request, key, era, "tools/call", { name: "find_people", arguments: { email } });
    const text = found.body.result.content[0].text;
    expect(text).not.toMatch(new RegExp(`Tokenowa|${email}`));
    token = JSON.parse(text).items[0].name;
    expect(token).toMatch(/^\[OSOBA_[0-9A-Z]{6}\]$/);
  }
  // The two kinds of key do not open each other's door.
  expect((await rpc(request, apiKey, "2025-11-25", "tools/list")).status).toBe(401);
  expect((await request.get("/api/v1/people", { headers: { authorization: `Bearer ${key}` } })).status()).toBe(401);

  await page.goto("/integrations");
  await card.getByLabel("Text with tokens").fill(`Call ${token} and [OSOBA_000000].`);
  await card.getByRole("button", { name: "Decode" }).click();
  await expect(card.getByText(`Call Ewa Tokenowa ${t} and [OSOBA_000000].`)).toBeVisible();
  await expect(card.getByText("1 token no longer stands for anyone", { exact: false })).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the AI assistant part and Decode fit every width and pass axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await signIn(page, createMember("mcpcard"));
    await page.goto("/integrations");
    const card = page.getByRole("region", { name: "API and MCP", exact: true });
    await card.getByLabel("For an AI assistant (MCP)").check();
    await card.getByLabel("Text with tokens").fill(`[OSOBA_000000] ${"bardzodlugisłowobezspacji".repeat(20)}`);
    await card.getByRole("button", { name: "Decode" }).click();
    await expect(card.getByText("no longer stands", { exact: false })).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await hitHeight(card.getByRole("button", { name: "Decode" }))).toBeGreaterThanOrEqual(44);
    expect(await wcagViolations(page)).toEqual([]);
  });
}
