import { expect, test } from "@playwright/test";

test("without a connection a page opens the offline page instead of the browser's error", async ({ page, context }) => {
  await page.goto("/sign-in");
  await page.evaluate(() => navigator.serviceWorker.ready);
  // The worker controls pages loaded after it activated.
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await context.setOffline(true);
  await page.goto("/team");
  await expect(page.getByRole("heading", { name: "You are offline" })).toBeVisible();
  await context.setOffline(false);
});

test("the service worker never answers for signed-in pages from its cache", async ({ page }) => {
  await page.goto("/sign-in");
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cached = await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (k) => (await caches.open(k)).keys()))).flat().map((r) => new URL(r.url).pathname));
  expect(cached).toContain("/offline");
  expect(cached.filter((path) => path !== "/offline" && path !== "/icon.svg" && !path.startsWith("/_next/static/"))).toEqual([]);
});
