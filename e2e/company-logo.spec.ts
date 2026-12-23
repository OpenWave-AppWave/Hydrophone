import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, signIn, sql, tag, test, toast, wcagViolations } from "./fixtures";

const SITE = "http://fake-ai:3006/__site";
const seedCompany = (name: string, website: string | null) => sql(`insert into company (name, website) values ('${name}', ${website ? `'${website}'` : "null"}) returning id;`).trim();
const logo = (page: Page, id: string) => page.locator(`main img[src^="/api/companies/${id}/logo"]`);
/** The colour in the middle of the shown logo: tells which image it is, and that the browser drew it. */
const colour = (page: Page, id: string) =>
  logo(page, id)
    .first()
    .evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: 10, height: 10 });
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0, 10, 10);
      return [...context.getImageData(5, 5, 1, 1).data.slice(0, 3)].join();
    });
const MARK = "0,170,119";
const HEADER = "204,0,51";

test("a company shows the logo of its website by itself, wherever its name stands", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const t = tag();
  await signIn(page, createMember("logo"));
  const id = seedCompany(`Logo ${t}`, null);
  await page.goto(`/companies/${id}`);
  await expect(logo(page, id)).toHaveCount(0);
  await page.getByRole("button", { name: "Add Website" }).click();
  await page.getByRole("textbox", { name: "Website" }).fill(`${SITE}/mark`);
  await page.keyboard.press("Enter");
  // The page looks for it: no reload.
  await expect(logo(page, id)).toBeVisible({ timeout: 45_000 });
  expect(await colour(page, id)).toBe(MARK);
  expect(await wcagViolations(page)).toEqual([]);

  const person = sql(`insert into person (first_name, last_name, company_id) values ('Jan', '${t}', '${id}') returning id;`).trim();
  for (const path of [`/companies?q=${t}`, `/people/${person}`]) {
    await page.goto(path);
    await expect(logo(page, id).first()).toBeVisible();
  }
  const address = (await logo(page, id).first().getAttribute("src"))!;
  const file = await page.request.get(address);
  expect(file.headers()).toMatchObject({ "content-type": "image/svg+xml", "x-content-type-options": "nosniff", "content-security-policy": expect.stringContaining("sandbox") });
  const visitor = await newUserPage(browser);
  expect((await visitor.request.get(address, { maxRedirects: 0 })).status()).toBe(401);
});

test("a member's logo stays, removing it leaves the letter, and the website's can come back", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page, createMember("logo-own"));
  const id = seedCompany(`Własne ${tag()}`, `${SITE}/header`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/companies/${id}`);
  await expect(page.getByText("Looking for the logo on the company's website…")).toBeVisible();
  await expect(logo(page, id)).toBeVisible({ timeout: 90_000 });
  expect(await colour(page, id)).toBe(HEADER);

  const file = page.locator('input[type="file"]');
  await file.setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: Buffer.from("not an image at all, only words") });
  await expect(toast(page, "We cannot show this file as a logo. Upload a PNG, JPG, WebP, GIF, SVG or ICO.")).toBeVisible();
  await file.setInputFiles({ name: "big.png", mimeType: "image/png", buffer: Buffer.alloc(500_001) });
  await expect(toast(page, "The file is too large. A logo can have up to 500 KB.")).toBeVisible();
  await file.setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1" fill="#0000ff"/></svg>') });
  await expect(toast(page, "Logo saved")).toBeVisible();
  await expect.poll(() => colour(page, id)).toBe("0,0,255");
  sql(`update company set website = '${SITE}/mark' where id = '${id}';`);
  await page.getByRole("button", { name: "Remove the logo" }).click();
  await expect(toast(page, "Logo removed")).toBeVisible();
  await expect(logo(page, id)).toHaveCount(0);
  await page.getByRole("button", { name: "Fetch from the website" }).click();
  await expect(logo(page, id)).toBeVisible({ timeout: 45_000 });
  expect(await colour(page, id)).toBe(MARK);
});
