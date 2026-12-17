import { expect, test } from "@playwright/test";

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
