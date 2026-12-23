import { createMember, expect, newPassword, newUserPage, signIn, test, openSaved } from "./fixtures";
import { inbox, sql } from "./mail";

test("the mail server stops with the password of whoever set it, until somebody confirms it", async ({ page, browser }) => {
  test.setTimeout(90_000);
  sql("delete from app_setting where name = 'system_smtp'");
  const [setter, other] = [createMember("setter"), createMember("other")];
  await signIn(page, setter);
  await page.goto("/integrations");
  const smtp = page.getByRole("region", { name: "System mail (SMTP)" });
  const save = async (from: string) => {
    await openSaved(smtp);
    await smtp.getByLabel("SMTP server").fill("greenmail");
    await smtp.getByLabel("Port").fill("3465");
    await smtp.getByLabel("Login").fill("jan");
    await smtp.getByLabel("Password", { exact: true }).fill("greenmail-pass-123");
    await smtp.getByLabel("Sender address").fill(from);
    await smtp.getByLabel("Your Hydrophone password").fill(setter.password);
    await smtp.getByRole("button", { name: "Test and save" }).click();
    await expect(smtp.getByText(`<${from}>`)).toBeVisible({ timeout: 40_000 });
  };
  await save("no-reply@hydrophone.test");
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();
  // Another sender: the team hears of it through the server it had.
  await save("elsewhere@hydrophone.test");
  await expect.poll(async () => (await inbox(other.email).catch(() => [])).map((m) => m.subject), { timeout: 30_000 }).toContain("Hydrophone: the system mail server changed");
  await save("no-reply@hydrophone.test");
  await expect(smtp.locator("input")).toHaveCount(0);
  await expect(smtp.getByText("greenmail:3465")).toBeVisible();
  // The mailbox refuses the login now: a failed test says so, and nothing about saving.
  sql(`update app_setting set value = jsonb_set(value::jsonb, '{username}', '"nobody"')::text where name = 'system_smtp'`);
  await smtp.getByRole("button", { name: "Send me a test" }).click();
  await expect(smtp.getByRole("alert")).toHaveText(/^The test was not sent: wrong login or password/);
  // A password the server can no longer read (another ENCRYPTION_KEYS): said at once, and a new one is asked for.
  sql(`update app_setting set value = jsonb_set(value::jsonb, '{password}', '"k1:x"')::text where name = 'system_smtp'`);
  await page.reload();
  await expect(smtp.getByText(/^The saved password cannot be read/)).toBeVisible();
  await expect(smtp.getByRole("button", { name: "Send me a test" })).toHaveCount(0);
  await openSaved(smtp);
  await expect(smtp.getByLabel("SMTP server")).toHaveValue("greenmail");
  await expect(smtp.getByLabel("Password", { exact: true })).toHaveAttribute("required");
  await save("no-reply@hydrophone.test");
  await expect(smtp.getByText("Set up", { exact: true })).toBeVisible();

  await page.goto("/account");
  const chosen = newPassword();
  await page.getByLabel("Current password").fill(setter.password);
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed. Your other sessions and open invites have ended.")).toBeVisible();
  await expect(page.getByRole("link", { name: "Confirm it in Integrations" })).toBeVisible();

  const visitor = await newUserPage(browser);
  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("button", { name: "Sign in" })).toBeVisible();
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toHaveCount(0);

  const teammate = await newUserPage(browser);
  await signIn(teammate, other);
  await teammate.goto("/");
  await teammate.getByRole("link", { name: "System mail is stopped: confirm the server" }).click();
  const theirs = teammate.getByRole("region", { name: "System mail (SMTP)" });
  await expect(theirs.getByText("To confirm", { exact: true })).toBeVisible();
  const own = theirs.getByLabel("Your Hydrophone password").first();
  await own.fill("not-the-right-one");
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("The current password is wrong.")).toBeVisible();
  await own.fill(other.password);
  await theirs.getByRole("button", { name: "Confirm the server" }).click();
  await expect(theirs.getByText("Set up", { exact: true })).toBeVisible();

  await visitor.goto("/sign-in");
  await expect(visitor.getByRole("link", { name: "Forgot your password?" })).toBeVisible();
});
