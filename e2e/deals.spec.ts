import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, pipelineId, signIn, sql, stageId, tag, test, toast } from "./fixtures";

// The board filtered to the member's own deals (009's URL form; the old `?owner=me` link redirects here).
const MINE = `/deals?view=all&f=${Buffer.from(JSON.stringify([{ field: "ownerId", op: "any_of", value: ["me"] }])).toString("base64url")}`;
const card = (page: Page, title: string) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name: title, exact: true }) });
const column = (page: Page, stage: string) => page.getByRole("region", { name: new RegExp(`^${stage}`) });

async function addDeal(page: Page, title: string, fields: { amount?: string; currency?: string } = {}) {
  await page.goto("/deals/new");
  await page.getByLabel("Title").fill(title);
  if (fields.amount) await page.getByLabel("Amount").fill(fields.amount);
  if (fields.currency) await page.getByLabel("Currency").selectOption(fields.currency);
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  return page.url().split("/").pop()!;
}

test("a deal from a company page: prefilled company, contact, amount in both languages, listed on company and person", async ({ page, browser }) => {
  const member = createMember("deals");
  await signIn(page, member);
  const t = tag();
  const companyId = sql(`insert into company (name) values ('Acme ${t}') returning id;`).trim();
  sql(`insert into person (first_name, last_name, company_id) values ('Łukasz', 'Nowak${t}', '${companyId}');`);
  sql(`insert into person (first_name, last_name) values ('Obcy', 'Spoza${t}');`);
  await page.goto(`/companies/${companyId}`);
  await page.getByRole("region", { name: /Deals/ }).getByRole("link", { name: "Add deal" }).click();
  await expect(page.getByLabel("Company", { exact: true })).toHaveAttribute("data-value", companyId);
  await expect(page.getByLabel("Company", { exact: true })).toHaveValue(`Acme ${t}`);
  await expect(page.getByLabel("Owner").locator("option:checked")).toHaveText(member.name);

  const title = `Wdrożenie CRM ${t}`;
  await page.getByLabel("Title").fill(title);
  await page.getByLabel("Amount").fill("24 000,50");
  // The picked company narrows the people to its own.
  const contact = page.getByRole("combobox", { name: "Contact person" });
  const contacts = page.getByRole("listbox", { name: "Contact person" });
  await contact.fill(`Spoza${t}`);
  await expect(page.getByRole("status").filter({ hasText: "No matches." })).toHaveCount(1);
  await expect(contacts.getByRole("option")).toHaveText(["No contact person"]);
  await contact.fill(`Nowak${t}`);
  await contacts.getByRole("option", { name: `Łukasz Nowak${t}` }).click();
  await expect(contact).toHaveValue(`Łukasz Nowak${t}`);
  await page.getByLabel("Expected close").fill("2027-01-31");
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(toast(page, `${title} added`)).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
  const details = page.getByRole("region", { name: "Details" });
  await expect(details).toContainText("PLN 24,000.50");
  await expect(details).toContainText("Jan 31, 2027");
  await expect(details.getByLabel("Stage")).toHaveValue(stageId("Lead"));
  await expect(page.getByRole("region", { name: "Timeline" }).getByText("Created in Lead")).toBeVisible();
  const dealUrl = page.url();

  await details.getByRole("link", { name: `Łukasz Nowak${t}` }).click();
  await expect(page.getByRole("region", { name: /Deals/ }).getByRole("link", { name: new RegExp(title) })).toContainText("PLN 24,000.50");
  await page.goto(`/companies/${companyId}`);
  await expect(page.getByRole("region", { name: /Deals/ }).getByRole("link", { name: new RegExp(title) })).toBeVisible();

  // A member's language is set by their first sign-in, so the Polish view needs one who signs in from Polish.
  const polish = await newUserPage(browser, { locale: "pl-PL" });
  await signIn(polish, createMember("dealspl"));
  await polish.goto(dealUrl);
  await expect(polish.getByRole("region", { name: "Szczegóły" })).toContainText("24 000,50 zł");
});

test("a title alone: Lead, mine, no amount; bad amounts and a contact from another company are refused", async ({ page }) => {
  const member = createMember("dealform");
  await signIn(page, member);
  const t = tag();
  await page.goto("/deals/new");
  await page.getByLabel("Title").fill(`Solo ${t}`);
  for (const bad of ["-5", "1,234", "1000000001"]) {
    await page.getByLabel("Amount").fill(bad);
    await page.getByRole("button", { name: "Add deal" }).click();
    await expect(page.getByText(/Enter an amount from 0 to 1 000 000 000/)).toBeVisible();
    await expect(page.getByLabel("Amount")).toHaveAttribute("aria-invalid", "true");
  }
  await page.getByLabel("Amount").fill("");
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Solo ${t}` })).toBeVisible();
  const details = page.getByRole("region", { name: "Details" });
  await expect(details.getByLabel("Stage")).toHaveValue(stageId("Lead"));
  await expect(details).toContainText(member.name);
  await expect(details).toContainText("AmountNot given");

  // The company select narrows the people, so a mismatch takes a company deleted from under the open form.
  const a = sql(`insert into company (name) values ('Firma A ${t}') returning id;`).trim();
  const b = sql(`insert into company (name) values ('Firma B ${t}') returning id;`).trim();
  const personId = sql(`insert into person (first_name, company_id) values ('Ewa${t}', '${a}') returning id;`).trim();
  await page.goto(`/deals/new?company=${a}&person=${personId}`);
  await page.getByLabel("Title").fill(`Mismatch ${t}`);
  sql(`update person set company_id = '${b}' where id = '${personId}';`);
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(page.getByText("This person does not work at the picked company.")).toBeVisible();
  await expect(page).toHaveURL(/\/deals\/new/);
});

test("the board moves a deal by select and by drag, with Undo, history and totals; Lost asks why; a refused move rolls back", async ({ page }) => {
  const member = createMember("board");
  await signIn(page, member);
  const t = tag();
  const title = `Board deal ${t}`;
  const id = await addDeal(page, title, { amount: "1000", currency: "EUR" });
  const other = `Other deal ${t}`;
  await addDeal(page, other, { amount: "500" });
  await page.goto(MINE);
  await expect(column(page, "Lead")).toContainText("€1,000.00");
  await expect(column(page, "Lead")).toContainText("PLN 500.00");

  // Keyboard path: the card's stage select. Stage names are the seeded Polish ones in every language (008).
  await card(page, title).getByLabel(`Stage of ${title}`).selectOption("Oferta");
  await expect(column(page, "Oferta").getByRole("link", { name: title })).toBeVisible();
  await expect(toast(page, `${title} moved to Oferta`)).toBeVisible();
  await expect(column(page, "Oferta")).toContainText("€1,000.00");
  await expect(column(page, "Lead")).not.toContainText("€");
  await page.getByRole("listitem").filter({ hasText: `${title} moved to Oferta` }).getByRole("button", { name: "Undo" }).click();
  await expect(column(page, "Lead").getByRole("link", { name: title })).toBeVisible();
  await expect(toast(page, `${title} moved back to Lead`)).toBeVisible();

  // Mouse drag.
  // Near its left edge: the column sits partly beyond a 1280 px viewport, and scrolling mid-drag would lose the drop.
  await card(page, title).dragTo(column(page, "Negocjacje"), { targetPosition: { x: 40, y: 20 } });
  await expect(column(page, "Negocjacje").getByRole("link", { name: title })).toBeVisible();
  await expect(toast(page, `${title} moved to Negocjacje`)).toBeVisible();
  await page.reload();
  await expect(column(page, "Negocjacje").getByRole("link", { name: title })).toBeVisible();

  // Won closes the deal; Lost asks for a reason.
  await card(page, title).getByLabel(`Stage of ${title}`).selectOption("Wygrana");
  await expect(column(page, "Wygrana").getByRole("link", { name: title })).toBeVisible();
  await card(page, other).getByLabel(`Stage of ${other}`).selectOption("Przegrana");
  const dialog = page.getByRole("alertdialog", { name: `Mark ${other} as lost?` });
  await dialog.getByLabel("Reason lost").fill("Budget cut");
  await dialog.getByRole("button", { name: "Mark as lost" }).click();
  await expect(column(page, "Przegrana").getByRole("link", { name: other })).toBeVisible();

  await page.goto(`/deals/${id}`);
  const details = page.getByRole("region", { name: "Details" });
  await expect(details).toContainText("Closed");
  const timeline = page.getByRole("region", { name: "Timeline" });
  for (const line of ["Lead → Oferta", "Oferta → Lead", "Lead → Negocjacje", "Negocjacje → Wygrana"]) await expect(timeline).toContainText(line);
  await expect(timeline).toContainText(member.name);

  // Deleted meanwhile: the move is refused and the card returns.
  await page.goto(MINE);
  const otherId = sql(`select id from deal where title = '${other}';`).trim();
  sql(`delete from deal where id = '${otherId}';`);
  await card(page, other).getByLabel(`Stage of ${other}`).selectOption("Lead");
  await expect(toast(page, "Not found. Reload the page.")).toBeVisible();
  await expect(card(page, other)).toHaveCount(0);

  // Back to an open stage reopens the deal.
  await page.goto(`/deals/${id}`);
  await page.getByRole("region", { name: "Details" }).getByLabel("Stage").selectOption("Lead");
  await expect(toast(page, `${title} moved to Lead`)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Timeline" }).getByText("Wygrana → Lead")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Details" })).not.toContainText("Closed");
});

test("Owner is me filters board and list through the Filters sheet; the list searches title or company, live and in the URL", async ({ page }) => {
  const member = createMember("dealfilter");
  const colleague = createMember("colleague");
  await signIn(page, member);
  const t = tag();
  await addDeal(page, `Mój ${t}`);
  const colleagueId = sql(`select id from "user" where email = '${colleague.email}';`).trim();
  const companyId = sql(`insert into company (name) values ('ACME ${t}') returning id;`).trim();
  sql(`insert into deal (title, owner_id, company_id, pipeline_id, stage_id) values ('Cudzy ${t}', '${colleagueId}', '${companyId}', '${pipelineId()}', '${stageId("Kwalifikacja")}');`);

  await page.goto("/deals");
  // The board opens on the first pipeline, "Sprzedaż", and new deals from it start there.
  await expect(page.getByRole("link", { name: "Add deal" })).toHaveAttribute("href", `/deals/new?pipeline=${pipelineId()}`);
  await expect(page.getByRole("link", { name: `Cudzy ${t}` })).toBeVisible();
  await page.getByRole("button", { name: "Filters" }).click();
  const dialog = page.getByRole("dialog", { name: "Filters" });
  await dialog.getByRole("button", { name: "Add condition" }).click();
  await dialog.getByLabel("Field of condition 1").selectOption({ label: "Owner" });
  await dialog.getByRole("group", { name: "Values of condition 1" }).getByLabel("Me", { exact: true }).check();
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/f=/);
  await expect(page.getByRole("link", { name: `Cudzy ${t}` })).toHaveCount(0);
  await expect(page.getByRole("link", { name: `Mój ${t}` })).toBeVisible();

  await page.getByRole("link", { name: "List" }).click();
  await expect(page).toHaveURL(/layout=list.*f=|f=.*layout=list/);
  await expect(page.getByRole("link", { name: `Mój ${t}` })).toBeVisible();
  await page.getByRole("link", { name: /^Remove filter: Owner/ }).click();
  await expect(page).not.toHaveURL(/f=/);
  await page.getByRole("searchbox", { name: "Search deals" }).fill(`acme ${t}`);
  await expect(page).toHaveURL(/q=acme.*layout=list|layout=list.*q=acme/);
  await expect(page.getByText("1 deal", { exact: true })).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(`Cudzy ${t}`) });
  await expect(row).toContainText("Kwalifikacja");
  await expect(row).toContainText("Sprzedaż");
  await page.getByRole("searchbox", { name: "Search deals" }).fill(`nothing ${t}`);
  await expect(page).toHaveURL(/q=nothing/);
  await expect(page.getByText("No deals match these filters")).toBeVisible();
});


test("deleting a deal names it and removes it with its notes", async ({ page }) => {
  await signIn(page, createMember("dealdel"));
  const t = tag();
  const title = `Do usunięcia ${t}`;
  const id = await addDeal(page, title);
  await page.getByLabel("New note").fill(`Deal note ${t}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.getByRole("region", { name: "Timeline" }).getByText(`Deal note ${t}`)).toBeVisible();
  await page.getByRole("button", { name: "Delete deal" }).click();
  await page.getByRole("alertdialog", { name: `Delete ${title}?` }).getByRole("button", { name: "Delete deal" }).click();
  await expect(toast(page, `${title} deleted`)).toBeVisible();
  await expect(page).toHaveURL(/\/deals$/);
  expect(sql(`select count(*) from note where deal_id = '${id}';`).trim()).toBe("0");
});
