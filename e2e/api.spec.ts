import { createMember, expect, hitHeight, signIn, tag, test, toast, wcagViolations, fillOwnPassword } from "./fixtures";

// 017 (US5): a key made in Integrations works at once, names itself in the history and stops when revoked.
test("an API key is shown once, writes under its own name and can be revoked", async ({ page, request }) => {
  const t = tag();
  await signIn(page, createMember("apikeys"));
  await page.goto("/integrations");
  const card = page.getByRole("region", { name: "API and MCP", exact: true });
  await card.getByLabel("Name").fill(`ERP ${t}`);
  await card.getByLabel("Add and change").check();
  await fillOwnPassword(page, card);
  await card.getByRole("button", { name: "Create key" }).click();
  const key = await card.getByLabel("New API key").inputValue();
  expect(key).toMatch(/^ocn_hydrophone_/);
  const row = card.getByRole("listitem").filter({ hasText: `ERP ${t}` });
  await expect(row).toContainText("Read · Add and change");
  await expect(row).toContainText("never used");

  const call = (method: "get" | "post", path: string, data?: object) => request[method](`/api/v1${path}`, { data, headers: { authorization: `Bearer ${key}`, "idempotency-key": `${t}-1` } });
  const created = await call("post", "/people", { firstName: "Ewa", lastName: `Zapi ${t}` });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  // Without pii:read the answer has no name.
  expect(await (await call("get", `/people/${id}`)).json()).not.toHaveProperty("firstName");
  expect((await request.get("/api/v1/openapi.json")).status()).toBe(200);
  // No key: the API answers itself, not the sign-in redirect.
  const refused = await request.get("/api/v1/people");
  expect([refused.status(), refused.headers()["www-authenticate"]]).toEqual([401, "Bearer"]);

  await page.goto(`/people/${id}`);
  await expect(page.getByRole("region", { name: "Timeline" })).toContainText(`Created API: ERP ${t}`);
  await page.goto("/account");
  await expect(page.getByText("You made 1 working API key and connected 0 AI assistants.")).toBeVisible();
  await page.getByRole("link", { name: "Check them" }).click();
  await expect(row).toContainText("last used");
  // The key is not shown again.
  await expect(card.getByLabel("New API key")).toHaveCount(0);

  await row.getByRole("button", { name: `Revoke key ERP ${t}` }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Revoke key" }).click();
  await expect(toast(page, "Key revoked")).toBeVisible();
  await expect(row).toHaveCount(0);
  expect((await call("get", "/pipelines")).status()).toBe(401);
  await page.goto("/team");
  await expect(page.getByRole("cell", { name: "API key revoked" }).first()).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the API card fits every width and passes axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await signIn(page, createMember("apicard"));
    await page.goto("/integrations");
    const card = page.getByRole("region", { name: "API and MCP", exact: true });
    await card.getByLabel("Name").fill("bardzodlugaetykietabezspacji".repeat(3).slice(0, 60));
    await fillOwnPassword(page, card);
    await card.getByRole("button", { name: "Create key" }).click();
    await expect(card.getByLabel("New API key")).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await hitHeight(card.getByRole("button", { name: /^Revoke key/ }).first())).toBeGreaterThanOrEqual(44);
    expect(await wcagViolations(page)).toEqual([]);
  });
}
