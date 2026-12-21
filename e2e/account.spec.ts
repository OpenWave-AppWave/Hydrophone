import { createMember, expect, expectSignedIn, newPassword, newUserPage, signIn, signOut, test } from "./fixtures";

test("changing the password requires the current one and ends other sessions", async ({ page, browser }) => {
  const member = createMember("pwchange");
  await signIn(page, member);
  const otherDevice = await newUserPage(browser);
  await signIn(otherDevice, member);
  await expectSignedIn(otherDevice, member.name);

  await page.goto("/account");
  const chosen = newPassword();
  await page.getByLabel("Current password").fill("not-the-current-one");
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("The current password is wrong.")).toBeVisible();

  await page.getByLabel("Current password").fill(member.password);
  await page.getByLabel("New password", { exact: true }).fill(chosen);
  await page.getByLabel("Repeat new password").fill(chosen);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed. Your other sessions have ended.")).toBeVisible();

  await otherDevice.reload();
  await expect(otherDevice).toHaveURL(/\/sign-in/);
  await signOut(page);
  await signIn(page, { email: member.email, password: chosen });
  await expectSignedIn(page, member.name);
});

test("the chosen language follows the member to a new session", async ({ page, browser }) => {
  const member = createMember("lang");
  await signIn(page, member);
  await page.goto("/account");
  // The language picker is the design system's Select (a Radix listbox), not a native <select>.
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "Polski" }).click();
  await expect(page.getByRole("heading", { name: "Konto" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Konto" })).toBeVisible();

  const elsewhere = await newUserPage(browser, { locale: "en-US" });
  await signIn(elsewhere, member);
  await expect(elsewhere.getByRole("heading", { level: 1, name: "Pulpit" })).toBeVisible();
});
