import type { Page } from "@playwright/test";
import { createMember, expect, hitHeight, signIn, tag, test, toast, wcagViolations, fillOwnPassword } from "./fixtures";
import { callTool } from "./mcp-client";

async function assistantKey(page: Page, name: string) {
  await page.goto("/integrations");
  const card = page.getByRole("region", { name: "API and MCP", exact: true });
  await card.getByLabel("Name").fill(name);
  await card.getByLabel("For an AI assistant (MCP)").check();
  await card.getByLabel("Propose changes").check();
  await fillOwnPassword(page, card);
  await card.getByRole("button", { name: "Create key" }).click();
  return card.getByLabel("New API key").inputValue();
}
const card = (page: Page, url: string) => page.locator(`[data-waiting="${new URL(url).searchParams.get("p")}"]`);

// 017 (US7): what an AI client proposes waits until a member confirms it, corrected or not.
test("a member corrects and confirms one proposal and dismisses another", async ({ page, request }) => {
  const t = tag();
  await signIn(page, createMember("proposals"));
  const key = await assistantKey(page, `Claude ${t}`);
  const person = await callTool(request, key, "propose_person", { name: `Ewa Proponowana${t}`, email: `prop.${t}@example.com` });
  expect(person.status).toBe("pending");

  await page.goto(person.url);
  // Its link shows it before other tests' proposals.
  const first = card(page, person.url);
  await expect(first).toContainText(`AI: Claude ${t}`);
  await expect(first).toContainText("New person");
  await expect(first.getByLabel("First name")).toHaveValue("Ewa");
  await expect(page.getByRole("link", { name: /To confirm/ }).first()).toContainText(/\d+ proposals? waiting/);
  await first.getByLabel("Job title").fill("Dyrektorka");
  await first.getByLabel("Email").fill("to nie adres");
  await first.getByRole("button", { name: "Confirm" }).click();
  await expect(first.getByText("Enter a valid email")).toBeVisible();
  await first.getByLabel("Email").fill(`prop.${t}@example.com`);
  await first.getByRole("button", { name: "Confirm" }).click();
  await expect(toast(page, "Saved in the CRM")).toBeVisible();
  await expect(first).toHaveCount(0);

  const { items } = await callTool(request, key, "find_people", { email: `prop.${t}@example.com` });
  const note = await callTool(request, key, "propose_note", { aboutType: "person", aboutId: items[0].id, text: `Rozmowa z ${items[0].name}` });
  await page.goto(note.url);
  // The member reads the name behind the token.
  await expect(card(page, note.url).getByRole("textbox")).toHaveValue(`Rozmowa z Ewa Proponowana${t}`);
  await card(page, note.url).getByRole("button", { name: "Dismiss" }).click();
  await expect(toast(page, "Proposal dismissed")).toBeVisible();
  await expect(card(page, note.url)).toHaveCount(0);

  await page.goto(`/people/${items[0].id}`);
  await expect(page.getByText("Dyrektorka").first()).toBeVisible();
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline).toContainText(new RegExp(`Created AI: Claude ${t}`));
  await expect(timeline).not.toContainText("Rozmowa z");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`To confirm fits every width and passes axe (${colorScheme})`, async ({ page, request }) => {
    await page.emulateMedia({ colorScheme });
    await signIn(page, createMember("propview"));
    const key = await assistantKey(page, "bardzodlugaetykietabezspacji".repeat(3).slice(0, 60));
    const deal = await callTool(request, key, "propose_deal", { title: "bardzodlugitytulbezspacji".repeat(8).slice(0, 200), amountMinor: 1_000_00 });
    await page.goto(deal.url);
    const own = card(page, deal.url);
    await expect(own).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ["Confirm", "Dismiss"]) expect(await hitHeight(own.getByRole("button", { name }))).toBeGreaterThanOrEqual(44);
    expect(await wcagViolations(page)).toEqual([]);
    await own.getByRole("button", { name: "Dismiss" }).click();
    await expect(own).toHaveCount(0);
  });
}
