import { expect, test } from "@playwright/test";
import { createMember, signIn } from "./fixtures";

// Environment-agnostic: also runs read-only against production (BASE_URL).
test("health reports the database as up", async ({ request }) => {
  const response = await request.get("/api/health");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ ok: true, db: "up" });
});

test("sign-in page renders and the app requires a session", async ({ page }) => {
  await page.goto("/team");
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fteam$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("the app is installable: the page links a manifest with its icons", async ({ page, request }) => {
  await page.goto("/sign-in");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await request.get(href ?? "")).json();
  expect(manifest).toMatchObject({ name: "Hydrophone", display: "standalone", start_url: "/" });
  for (const icon of manifest.icons) expect((await request.get(icon.src)).status(), icon.src).toBe(200);
});

test("Settings → Fields renders for a member", async ({ page }) => {
  // Seeds a member through the local CLI: not against another target.
  test.skip(Boolean(process.env.BASE_URL), "needs the local stack");
  await signIn(page, createMember("smoke"));
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings\/fields$/);
  await expect(page.getByRole("heading", { level: 1, name: "CRM settings" })).toBeVisible();
  await expect(page.getByRole("link", { name: "People", exact: true }).and(page.locator("[aria-current=page]"))).toBeVisible();
});
