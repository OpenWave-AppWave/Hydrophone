import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { createMember, expect, pipelineId, signIn, sql, stageId, tag, test, toast, wcagViolations } from "./fixtures";

const seedPerson = (first: string, email: string | null = null, companyId: string | null = null) =>
  sql(`insert into person (first_name, last_name, email, company_id) values ('${first}', 'Lead', ${email ? `'${email}'` : "null"}, ${companyId ? `'${companyId}'` : "null"}) returning id;`).trim();
const seedDeal = (title: string, personId: string | null) =>
  sql(`insert into deal (title, person_id, pipeline_id, stage_id, currency) values ('${title}', ${personId ? `'${personId}'` : "null"}, '${pipelineId("Sprzedaż")}', '${stageId("Lead")}', 'PLN') returning id;`).trim();
const seedCompany = (name: string, website: string | null = null) => sql(`insert into company (name, website) values ('${name}', ${website ? `'${website}'` : "null"}) returning id;`).trim();
/** The company name a connected app sent with the lead. */
const sentWith = (personId: string, dealId: string, company: string) =>
  sql(`insert into note (kind, body, person_id, received, origin_kind, origin_id, origin_name) values ('email', 'Dzień dobry', '${personId}', '${JSON.stringify({ type: "email", dealId, sentBy: null, company, subject: "x", from: "x", receivedAt: new Date().toISOString(), verified: true, truncated: false })}', 'connection', '${randomUUID()}', 'MailOcean');`);
const sheet = (page: Page) => page.getByRole("dialog", { name: "New company" });

test("a person's company is made on their page, prefilled, and goes to their open deal", async ({ page }) => {
  const t = tag().toLowerCase();
  await signIn(page, createMember("lead-company"));
  const person = seedPerson("Jan", `jan@acme-${t}.pl`);
  const deal = seedDeal(`Wdrożenie ${t}`, person);
  sentWith(person, deal, `ACME ${t}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/people/${person}`);
  const open = page.getByRole("button", { name: "Create company" });
  await open.press("Enter");
  await expect(sheet(page).getByText("Saving also links Jan Lead and 1 open deal.")).toBeVisible();
  await expect(sheet(page).getByLabel("Name")).toHaveValue(`ACME ${t}`);
  await expect(sheet(page).getByLabel("Website")).toHaveValue(`acme-${t}.pl`);
  expect(await wcagViolations(page)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await sheet(page).getByRole("button", { name: "Add company" }).click();
  await expect(toast(page, `Added and linked: ACME ${t}`)).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/people/${person}$`));
  await expect(page.getByRole("link", { name: `ACME ${t}` }).first()).toBeVisible();
  await expect(open).toHaveCount(0);
  await page.goto(`/deals/${deal}`);
  await expect(page.getByRole("link", { name: `ACME ${t}` }).first()).toBeVisible();
});

test("a company we have is offered first; a new one with its name is made only on purpose", async ({ page }) => {
  const t = tag().toLowerCase();
  await signIn(page, createMember("lead-similar"));
  const known = seedCompany(`Znana ${t}`, `https://www.znana-${t}.pl/kontakt`);
  const [ewa, jan] = [seedPerson("Ewa", `ewa@znana-${t}.pl`), seedPerson("Jan", `jan-${t}@gmail.com`)];
  await page.goto(`/people/${ewa}`);
  await page.getByRole("button", { name: "Create company" }).click();
  await sheet(page).getByRole("button", { name: `Link this one: Znana ${t}` }).click();
  await expect(toast(page, `Linked: Znana ${t}`)).toBeVisible();
  await expect(page.getByRole("link", { name: `Znana ${t}` }).first()).toHaveAttribute("href", `/companies/${known}`);

  await page.goto(`/people/${jan}`);
  await page.getByRole("button", { name: "Create company" }).click();
  await expect(sheet(page).getByLabel("Website")).toHaveValue("");
  await sheet(page).getByLabel("Name").fill(`znana ${t}`);
  await sheet(page).getByRole("button", { name: "Add company" }).click();
  await expect(sheet(page).getByRole("heading", { name: "This company may already be here" })).toBeVisible();
  expect(sql(`select count(*) from company where lower(name) = 'znana ${t}';`).trim()).toBe("1");
  // Another one we have: named too, though this is the second save.
  seedCompany(`Druga ${t}`);
  await sheet(page).getByLabel("Name").fill(`Druga ${t}`);
  await sheet(page).getByRole("button", { name: "Create anyway" }).click();
  await expect(sheet(page).getByRole("button", { name: `Link this one: Druga ${t}` })).toBeVisible();
  expect(sql(`select count(*) from company where name = 'Druga ${t}';`).trim()).toBe("1");
  await sheet(page).getByLabel("Name").fill(`znana ${t}`);
  await sheet(page).getByRole("button", { name: "Create anyway" }).click();
  await expect(sheet(page).getByRole("button", { name: `Link this one: Znana ${t}` })).toBeVisible();
  await sheet(page).getByRole("button", { name: "Create anyway" }).click();
  await expect(toast(page, `Added and linked: znana ${t}`)).toBeVisible();
  expect(sql(`select count(*) from company where lower(name) = 'znana ${t}';`).trim()).toBe("2");
});

test("a deal takes its contact's company; one made at a deal goes to the contact too", async ({ page }) => {
  const t = tag().toLowerCase();
  await signIn(page, createMember("lead-deal"));
  const theirs = seedCompany(`Kontaktu ${t}`);
  const first = seedDeal(`Pierwsza ${t}`, seedPerson("Ola", null, theirs));
  await page.goto(`/deals/${first}`);
  await expect(page.getByRole("button", { name: "Create company" })).toHaveCount(0);
  await page.getByRole("button", { name: `Link the contact's company: Kontaktu ${t}` }).click();
  await expect(toast(page, `Linked: Kontaktu ${t}`)).toBeVisible();

  const jan = seedPerson("Jan");
  await page.goto(`/deals/${seedDeal(`Druga ${t}`, jan)}`);
  await page.getByRole("button", { name: "Create company" }).click();
  await expect(sheet(page).getByText("Saving also links this deal and its contact, Jan Lead.")).toBeVisible();
  await sheet(page).getByLabel("Name").fill(`Nowa ${t}`);
  // Somebody else is faster: nothing is made.
  sql(`update person set company_id = '${theirs}' where id = '${jan}';`);
  await sheet(page).getByRole("button", { name: "Add company" }).click();
  await expect(sheet(page).getByRole("alert")).toHaveText("This person or deal has a company by now, or is gone. Refresh the page.");
  expect(sql(`select count(*) from company where name = 'Nowa ${t}';`).trim()).toBe("0");
  sql(`update person set company_id = null where id = '${jan}';`);
  await sheet(page).getByRole("button", { name: "Add company" }).click();
  await expect(toast(page, `Added and linked: Nowa ${t}`)).toBeVisible();
  await page.goto(`/people/${jan}`);
  await expect(page.getByRole("link", { name: `Nowa ${t}` }).first()).toBeVisible();
});
