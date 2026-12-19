import { createMember, expect, signIn, sql, tag, test, toast } from "./fixtures";

async function addCompany(page: import("@playwright/test").Page, fields: { name: string; website?: string; city?: string }) {
  await page.goto("/companies/new");
  await page.getByLabel("Name").fill(fields.name);
  if (fields.website) await page.getByLabel("Website").fill(fields.website);
  if (fields.city) await page.getByLabel("City").fill(fields.city);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: fields.name })).toBeVisible();
  return page.url();
}

async function pickCompany(page: import("@playwright/test").Page, name: string) {
  await page.getByLabel("Company").fill(name);
  await page.getByRole("listbox", { name: "Company" }).getByRole("option", { name, exact: true }).click();
  await expect(page.getByLabel("Company")).toHaveValue(name);
}

async function addPerson(page: import("@playwright/test").Page, firstName: string, company?: string) {
  await page.goto("/people/new");
  await page.getByLabel("First name").fill(firstName);
  if (company) await pickCompany(page, company);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("heading", { level: 1, name: firstName })).toBeVisible();
  return page.url();
}

test("a person linked to a company: both pages link to each other, notes stay on their own timeline", async ({ page }) => {
  await signIn(page, createMember("companies"));
  const t = tag();
  const acme = `Acme sp. z o.o. ${t}`;
  const companyUrl = await addCompany(page, { name: acme, website: "acme.pl", city: `Gdańsk${t}` });
  const website = page.getByRole("link", { name: "acme.pl" });
  await expect(website).toHaveAttribute("href", "https://acme.pl");
  await expect(website).toHaveAttribute("rel", "noopener noreferrer");

  await addPerson(page, `Jan${t}`, acme);
  await page.getByRole("link", { name: acme }).first().click();
  await expect(page).toHaveURL(companyUrl);
  const people = page.getByRole("region", { name: /People/ });
  await expect(people.getByRole("link", { name: `Jan${t}` })).toBeVisible();

  await page.getByLabel("New note").fill(`Company note ${t}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("region", { name: "Timeline" }).getByText(`Company note ${t}`)).toBeVisible();
  await people.getByRole("link", { name: `Jan${t}` }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Jan${t}` })).toBeVisible();
  await expect(page.getByText(`Company note ${t}`)).toHaveCount(0);

  await page.goto("/companies");
  await page.getByRole("searchbox", { name: "Search companies" }).fill(`gdańsk${t}`);
  await expect(page).toHaveURL(/\?q=/);
  const row = page.getByRole("row", { name: new RegExp(acme) });
  await expect(row).toBeVisible();
  await expect(row.getByRole("cell").nth(4)).toHaveText("1");
  await expect(page.getByText("1 company", { exact: true })).toBeVisible();
});

test("deleting a company keeps its people, unlinked", async ({ page }) => {
  await signIn(page, createMember("companydel"));
  const t = tag();
  const name = `Zamknięta ${t}`;
  const companyUrl = await addCompany(page, { name });
  const people = [];
  for (const first of ["Ola", "Ela", "Iza"]) people.push(await addPerson(page, `${first}${t}`, name));
  await page.goto(companyUrl);
  await page.getByRole("button", { name: "Delete company" }).click();
  await page.getByRole("alertdialog", { name: `Delete ${name}?` }).getByRole("button", { name: "Delete company" }).click();
  await expect(toast(page, `${name} deleted`)).toBeVisible();
  await expect(page).toHaveURL(/\/companies$/);
  for (const url of people) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.getByRole("link", { name })).toHaveCount(0);
  }
  await page.goto(companyUrl);
  await expect(page.getByText("This page could not be found.")).toBeVisible();
});

test("websites must be http(s); a company deleted while the form is open cannot be picked", async ({ page }) => {
  await signIn(page, createMember("companyval"));
  const t = tag();
  await page.goto("/companies/new");
  await page.getByLabel("Name").fill(`Zła ${t}`);
  await page.getByLabel("Website").fill("javascript:alert(1)");
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByText("Enter a web address such as acme.pl or https://acme.pl.")).toBeVisible();
  await expect(page.getByLabel("Website")).toHaveAttribute("aria-invalid", "true");

  const gone = `Znikająca ${t}`;
  const companyUrl = await addCompany(page, { name: gone });
  await page.goto("/people/new");
  await page.getByLabel("First name").fill(`Kasia${t}`);
  await pickCompany(page, gone);
  sql(`delete from company where id = '${companyUrl.split("/").pop()}';`);
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByText("This company no longer exists. Pick another one.")).toBeVisible();
  await expect(page).toHaveURL(/\/people\/new$/);
});
