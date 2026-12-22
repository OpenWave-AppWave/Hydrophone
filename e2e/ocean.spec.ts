import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, hitHeight, signIn, sql, test, wcagViolations } from "./fixtures";

const t = en.integrations.ocean;
const named = (text: string, name = "MailOcean") => text.replaceAll("{name}", name);
const fake = async (path: string, body?: object) => (await fetch(`http://127.0.0.1:3006/__ocean/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined)).json();

// 017 (US1)
test("two Ocean apps connect with a code from either side, talk and disconnect", async ({ page }) => {
  const member = createMember("ocean");
  sql("delete from external_ref; delete from app_connection; delete from connection_code");
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "MailOcean", exact: true });
  await expect(app.getByText(t.off)).toBeVisible();

  // The code made here, pasted in the other app.
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  await expect(app.getByRole("alert")).toHaveText(t.errors.invalid_address);
  await app.getByLabel(named(t.theirAddress)).fill("http://fake-ai:3006");
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  await expect(app.getByRole("textbox", { name: named(t.addressNamed) })).toHaveValue("http://web:3000");
  const code = await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue();
  expect(await fake("join", { app: "adtsunami", code })).toEqual({ status: 403, error: "wrong_app" });
  expect(await fake("join", { app: "mailocean", code })).toEqual({ status: 403, error: "code_invalid" });
  await app.getByRole("button", { name: `${t.makeAgain}: MailOcean` }).click();
  await expect(app.getByRole("textbox", { name: named(t.codeNamed) })).not.toHaveValue(code);
  expect(await fake("join", { app: "mailocean", code: await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue() })).toEqual({ status: 200, error: null });
  await page.reload();
  await expect(app.getByText(t.connected, { exact: true })).toBeVisible();
  await app.getByRole("button", { name: named(t.testNamed) }).click();
  await expect(page.getByText(named(t.tested)).first()).toBeVisible();

  // The other app disconnects.
  expect(await fake("emit", { type: "connection.closed", data: {} })).toEqual({ status: 200, body: { status: "applied", result: {} } });
  await page.reload();
  await expect(app.getByText(t.off)).toBeVisible();

  // A code from the other app, pasted here.
  const { address } = await fake("expect", { app: "mailocean", code: "ocp_from_the_other_app" });
  const connect = async (at: string, given: string) => {
    await app.getByLabel(named(t.theirAddress)).fill(at);
    await app.getByRole("form").getByLabel(t.theirCode, { exact: true }).fill(given);
    await app.getByRole("button", { name: named(t.connectNamed) }).click();
  };
  await connect("https://10.0.0.1", "ocp_x");
  await expect(app.getByRole("alert")).toHaveText(t.errors.address_not_allowed);
  await connect(address, "ocp_wrong");
  await expect(app.getByRole("alert")).toHaveText(t.errors.code_invalid);
  await connect(address, "ocp_from_the_other_app");
  await expect(page.getByText(named(t.connectedNow)).first()).toBeVisible();
  await expect(app.getByText(address)).toBeVisible();

  await app.getByRole("button", { name: named(t.disconnectNamed) }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.disconnect }).click();
  await expect(page.getByText(named(t.disconnected)).first()).toBeVisible();
  await expect(app.getByText(t.off)).toBeVisible();
  expect((await fake("events")).at(-1)).toMatchObject({ type: "connection.closed", origin: "hydrophone", data: {} });

  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "Ocean app connected" }).first()).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the Ocean apps card fits every width and passes axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await signIn(page, createMember("oceancard"));
    await page.goto("/integrations#ocean");
    // The app nobody connects in the other test.
    const app = page.getByRole("region", { name: "ADTsunami", exact: true });
    await app.getByLabel(named(t.theirAddress, "ADTsunami")).fill("https://ads.example.com");
    await app.getByRole("button", { name: `${t.make}: ADTsunami` }).click();
    await expect(app.getByRole("textbox", { name: named(t.codeNamed, "ADTsunami") })).toHaveValue(/^ocp_/);
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of [`${t.makeAgain}: ADTsunami`, named(t.connectNamed, "ADTsunami")]) expect(await hitHeight(app.getByRole("button", { name }))).toBeGreaterThanOrEqual(44);
    expect(await wcagViolations(page)).toEqual([]);
  });
}
