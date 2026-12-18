import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { createMember, expect, type Member, newUserPage, pipelineId, signIn, sql, stageId, tag, test, toast } from "./fixtures";

const memberId = (m: Member) => `(select id from "user" where email = '${m.email}')`;
const warsawDay = (offset = 0) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date(Date.now() + offset * 86_400_000));
const sheet = (page: Page, name: string) => page.getByRole("dialog", { name });
/** The list's rows (the panel is labelled by its count). */
const rows = (page: Page, panel: RegExp) => page.getByRole("region", { name: panel }).locator("tbody tr");
const names = (page: Page, panel: RegExp, t: string) => rows(page, panel).filter({ hasText: t }).getByRole("link").filter({ hasText: t });
const filtersOf = (page: Page) => {
  const f = new URL(page.url()).searchParams.get("f");
  return f && JSON.parse(Buffer.from(f, "base64url").toString("utf8"));
};

async function addCondition(page: Page, n: number, field: string, op: string) {
  const dialog = sheet(page, "Filters");
  await dialog.getByRole("button", { name: "Add condition" }).click();
  await dialog.getByLabel(`Field of condition ${n}`).selectOption({ label: field });
  await dialog.getByLabel(`Condition ${n}`, { exact: true }).selectOption({ label: op });
  return dialog;
}

/** A company select field "Industry <t>" with three options; removed after the spec (the per-list field cap). */
function industryField(t: string) {
  const options = { logistics: randomUUID(), retail: randomUUID(), other: randomUUID() };
  const json = JSON.stringify([
    { id: options.logistics, label: "Logistics", archived: false },
    { id: options.retail, label: "Retail", archived: false },
    { id: options.other, label: "Other", archived: false },
  ]);
  const id = sql(`insert into custom_field (entity, label, type, options, position) values ('company', 'Industry ${t}', 'select', '${json}', 30000) returning id;`).trim();
  return { id, options };
}

test("US1: filters, columns and sort on companies live in the URL and survive a reload; bad input and bad links are refused", async ({ page }) => {
  const member = createMember("views");
  await signIn(page, member);
  const t = tag();
  const industry = industryField(t);
  const company = (name: string, city: string, option: string) =>
    sql(`insert into company (name, city, custom, created_by_id) values ('${name} ${t}', '${city}', '{"${industry.id}": "${option}"}', ${memberId(member)});`);
  company("Bravo", "Kraków", industry.options.logistics);
  company("Alfa", "Kraków", industry.options.logistics);
  company("Retailer", "Kraków", industry.options.retail);
  company("Gdańsk", "Gdańsk", industry.options.logistics);

  try {
    await page.goto(`/companies?q=${t}`);
    await page.getByRole("button", { name: "Filters" }).click();
    const dialog = await addCondition(page, 1, "City", "contains");
    await dialog.getByLabel("Value of condition 1").fill("Krak");
    await addCondition(page, 2, `Industry ${t}`, "is any of");
    await dialog.getByRole("group", { name: "Values of condition 2" }).getByLabel("Logistics").check();
    await dialog.getByRole("group", { name: "Values of condition 2" }).getByLabel("Retail").check();
    await dialog.getByRole("button", { name: "Apply filters" }).click();
    await expect(page).toHaveURL(/f=/);
    await expect(page.getByRole("heading", { name: "3 companies" })).toBeVisible();
    // Narrow to Logistics with the chip's sheet again.
    await page.getByRole("button", { name: "Filters (2)" }).click();
    await sheet(page, "Filters").getByRole("group", { name: "Values of condition 2" }).getByLabel("Retail").uncheck();
    await sheet(page, "Filters").getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByRole("heading", { name: "2 companies" })).toBeVisible();
    await expect(page.getByRole("list", { name: "Active filters" })).toContainText(`Industry ${t} is any of Logistics`);

    await page.getByRole("button", { name: "Columns" }).click();
    await sheet(page, "Columns and sort").getByRole("checkbox", { name: `Industry ${t}` }).check();
    await sheet(page, "Columns and sort").getByLabel("Sort by").selectOption({ label: "Name" });
    await sheet(page, "Columns and sort").getByLabel("Direction").selectOption("asc");
    await sheet(page, "Columns and sort").getByRole("button", { name: "Apply" }).click();
    await expect(page).toHaveURL(/cols=/);
    const panel = /^\d+ compan/;
    await expect(names(page, panel, t)).toHaveText([`Alfa ${t}`, `Bravo ${t}`]);
    await expect(page.getByRole("columnheader", { name: `Industry ${t}` })).toBeVisible();
    await expect(rows(page, panel).filter({ hasText: `Alfa ${t}` })).toContainText("Logistics");
    await expect(page.getByRole("button", { name: /^View: All companies/ })).toContainText("Modified");

    // Header sort toggles; a reload keeps everything.
    await page.getByRole("link", { name: "Name, sort descending" }).click();
    await expect(names(page, panel, t)).toHaveText([`Bravo ${t}`, `Alfa ${t}`]);
    await page.reload();
    await expect(names(page, panel, t)).toHaveText([`Bravo ${t}`, `Alfa ${t}`]);
    await expect(page.getByRole("columnheader", { name: /Name/ })).toHaveAttribute("aria-sort", "descending");

    // A value that does not fit the type: inline error, the URL stays.
    const before = page.url();
    await page.getByRole("button", { name: "Filters (2)" }).click();
    const again = await addCondition(page, 3, "People", "is at least");
    await again.getByLabel("Value of condition 3").fill("ten");
    await again.getByRole("button", { name: "Apply filters" }).click();
    await expect(again.getByText("Enter a number.")).toBeVisible();
    await expect(again.getByLabel("Value of condition 3")).toHaveAttribute("aria-invalid", "true");
    expect(page.url()).toBe(before);
    await page.keyboard.press("Escape");

    // A broken or tampered link: the overrides are ignored with a notice (A1).
    const evil = Buffer.from(JSON.stringify([{ field: "1=1); drop table person;--", op: "eq", value: "x" }])).toString("base64url");
    await page.goto(`/companies?q=${t}&f=${evil}`);
    await expect(page.getByRole("main").getByText("The link's filters could not be read.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "4 companies" })).toBeVisible();
    await page.goto(`/companies?q=${t}&f=%%%`);
    await expect(page.getByRole("main").getByText("The link's filters could not be read.")).toBeVisible();
  } finally {
    sql(`delete from company where name like '% ${t}'; delete from custom_field where id = '${industry.id}';`);
  }
});

test("US1: deals by pipeline, stage kind and amount (no amount last); tasks due before today; old links keep working", async ({ page }) => {
  const member = createMember("viewdeals");
  await signIn(page, member);
  const t = tag();
  const me = memberId(member);
  const partners = sql(`insert into pipeline (name, position) values ('Partnerships ${t}', 900) returning id;`).trim();
  const [pOpen, pWon] = ["Open", "Won"].map((name, i) => sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${partners}', '${name}', ${i}, '${["open", "won"][i]}') returning id;`).trim());
  sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${partners}', 'Lost', 2, 'lost');`);
  const deal = (title: string, pipeline: string, stage: string, amount: number | null) =>
    sql(`insert into deal (title, amount_minor, owner_id, pipeline_id, stage_id, closed_at) values ('${title} ${t}', ${amount ?? "null"}, ${me}, '${pipeline}', '${stage}', ${stage === pWon ? "now()" : "null"});`);
  deal("Small", partners, pOpen, 100_000);
  deal("Unpriced", partners, pOpen, null);
  deal("Large", partners, pOpen, 5_000_000);
  deal("Closed", partners, pWon, 9_000_000);
  deal("Elsewhere", pipelineId(), stageId("Lead"), 7_000_000);

  try {
    await page.goto(`/deals?layout=list&q=${t}`);
    await page.getByRole("button", { name: "Filters" }).click();
    const dialog = await addCondition(page, 1, "Pipeline", "is any of");
    await dialog.getByRole("group", { name: "Values of condition 1" }).getByLabel(`Partnerships ${t}`).check();
    await addCondition(page, 2, "Stage kind", "is any of");
    await dialog.getByRole("group", { name: "Values of condition 2" }).getByLabel("Open").check();
    await dialog.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByRole("heading", { name: "3 deals" })).toBeVisible();
    await page.getByRole("link", { name: "Amount, sort ascending" }).click();
    await page.getByRole("link", { name: "Amount, sort descending" }).click();
    await expect(names(page, /^\d+ deals?$/, t)).toHaveText([`Large ${t}`, `Small ${t}`, `Unpriced ${t}`]);

    // 008's links from Settings: a pipeline and a stage on the list become filters.
    await page.goto(`/deals?layout=list&pipeline=${partners}&stage=${pOpen}`);
    await expect(page).toHaveURL(/view=all/);
    expect(filtersOf(page)).toEqual([
      { field: "stageId", op: "any_of", value: [pOpen] },
      { field: "pipelineId", op: "any_of", value: [partners] },
    ]);
    await expect(page.getByRole("heading", { name: "3 deals" })).toBeVisible();

    // An old bookmark: the list of my deals.
    await page.goto(`/deals?view=list&owner=me&q=${t}`);
    await expect(page).toHaveURL(/layout=list/);
    await expect(page.getByRole("heading", { name: "5 deals" })).toBeVisible();
  } finally {
    sql(`delete from deal where pipeline_id = '${partners}'; delete from deal where title = 'Elsewhere ${t}'; delete from pipeline_stage where pipeline_id = '${partners}'; delete from pipeline where id = '${partners}';`);
  }

  sql(`insert into task (title, due_date, assignee_id) values ('Late ${t}', '${warsawDay(-2)}', ${me}), ('Soon ${t}', '${warsawDay(2)}', ${me}), ('Undated ${t}', null, ${me});`);
  sql(`insert into task (title, due_date, assignee_id) values ('Theirs late ${t}', '${warsawDay(-2)}', null);`);
  await page.goto("/tasks");
  const tasks = /^\d+ tasks?$/;
  await expect(names(page, tasks, t)).toHaveText([`Late ${t}`, `Soon ${t}`, `Undated ${t}`]);
  await page.getByRole("button", { name: "Filters (2)" }).click();
  const dialog = await addCondition(page, 3, "Due", "is before");
  await dialog.getByLabel("Kind of day for Value of condition 3").selectOption({ label: "Today" });
  await dialog.getByRole("button", { name: "Apply filters" }).click();
  await expect(names(page, tasks, t)).toHaveText([`Late ${t}`]);
  await expect(page.getByRole("list", { name: "Active filters" })).toContainText("Assigned to is any of Me");
  // The old `?due=overdue` shows the same records.
  await page.goto("/tasks?due=overdue");
  await expect(page).toHaveURL(/f=/);
  await expect(names(page, tasks, t)).toHaveText([`Late ${t}`]);
});

/** Saves the current list configuration as a view. */
async function saveAs(page: Page, name: string, team: boolean) {
  await page.getByRole("button", { name: /^Save as (view|new)$/ }).click();
  const dialog = sheet(page, "Save as view");
  await dialog.getByLabel("Name").fill(name);
  if (team) await dialog.getByLabel("Whole team").check();
  await dialog.getByRole("button", { name: "Save view" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/view=[0-9a-f-]{36}/);
  return new URL(page.url()).searchParams.get("view")!;
}
const picker = (page: Page) => page.getByRole("button", { name: /^View: / });
async function pick(page: Page, name: string | RegExp) {
  await picker(page).click();
  await sheet(page, "Views").getByRole("link", { name }).click();
}
const manage = async (page: Page, name: string, item: string) => {
  await page.getByRole("button", { name: `Actions for ${name}` }).click();
  await page.getByRole("menuitem", { name: item }).click();
};
const cityFilter = (city: string) => Buffer.from(JSON.stringify([{ field: "city", op: "contains", value: city }])).toString("base64url");

test("US2–US4: shared and personal views, Modified and Save, stale saves, names, rename, duplicate, delete with Undo, defaults", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const a = createMember("viewa");
  const b = createMember("viewb");
  await signIn(page, a);
  const other = await newUserPage(browser);
  await signIn(other, b);
  const t = tag();
  for (const [name, city] of [
    ["Krakus", `Kraków${t}`],
    ["Gdańszczanin", `Gdańsk${t}`],
  ])
    sql(`insert into company (name, city) values ('${name} ${t}', '${city}');`);

  // A saves a shared view; B opens it from the picker (US2-1, SC-002).
  await page.goto(`/companies?f=${cityFilter(`Kraków${t}`)}`);
  const shared = `Kraków ${t}`;
  const sharedId = await saveAs(page, shared, true);
  await expect(toast(page, `${shared} saved as a view`)).toBeVisible();
  await expect(picker(page)).toHaveText(new RegExp(shared));
  await other.goto("/companies");
  await pick(other, new RegExp(`^${shared}`));
  await expect(other).toHaveURL(new RegExp(`view=${sharedId}`));
  await expect(other.getByRole("heading", { name: "1 company" })).toBeVisible();

  // A's personal view stays A's.
  await page.goto(`/companies?f=${cityFilter(`Gdańsk${t}`)}`);
  const personalId = await saveAs(page, `Mine ${t}`, false);
  await other.goto("/companies");
  await picker(other).click();
  await expect(sheet(other, "Views").getByRole("link", { name: new RegExp(`Mine ${t}`) })).toHaveCount(0);
  await other.keyboard.press("Escape");
  await other.goto(`/companies?view=${personalId}`);
  await expect(other.getByRole("main").getByText("This view does not exist or is not shared.")).toBeVisible();
  await expect(picker(other)).toHaveText(/All companies/);

  // Duplicate name in the shared scope (US2-5).
  await page.goto(`/companies?f=${cityFilter("x")}`);
  await page.getByRole("button", { name: "Save as view" }).click();
  await sheet(page, "Save as view").getByLabel("Name").fill(shared.toUpperCase());
  await sheet(page, "Save as view").getByLabel("Whole team").check();
  await sheet(page, "Save as view").getByRole("button", { name: "Save view" }).click();
  await expect(sheet(page, "Save as view").getByText("A view with this name already exists.")).toBeVisible();
  await page.keyboard.press("Escape");

  // B changes the shared view (Modified → Save); A sees "Updated by B" (US2-2, US2-3). A stale save from a second page is refused (US2-4).
  const stale = await newUserPage(browser);
  await signIn(stale, a);
  await stale.goto(`/companies?view=${sharedId}&sort=name:desc`);
  await expect(picker(stale)).toContainText("Modified");
  await other.goto(`/companies?view=${sharedId}&f=${cityFilter(`Krak`)}`);
  await expect(picker(other)).toContainText("Modified");
  await other.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(other, `${shared} saved`)).toBeVisible();
  await expect(other).toHaveURL(new RegExp(`view=${sharedId}$`));
  await page.goto("/companies");
  await picker(page).click();
  await expect(sheet(page, "Views").getByRole("link", { name: new RegExp(`^${shared}`) })).toContainText(`Updated by ${b.name}`);
  await page.keyboard.press("Escape");
  await stale.getByRole("button", { name: "Save", exact: true }).click();
  await expect(toast(stale, "Someone changed this view meanwhile; reload to see it.")).toBeVisible();
  await stale.context().close();

  // US3: B renames A's shared view, cannot make it personal, duplicates it, deletes and undoes.
  await other.goto(`/companies?view=${sharedId}`);
  await manage(other, shared, "Rename");
  const renamed = `Kraków team ${t}`;
  await sheet(other, `Rename ${shared}`).getByLabel("Name").fill(renamed);
  await sheet(other, `Rename ${shared}`).getByRole("button", { name: "Save name" }).click();
  await expect(toast(other, `Renamed to ${renamed}`)).toBeVisible();
  await expect(picker(other)).toHaveText(new RegExp(renamed));
  await other.getByRole("button", { name: `Actions for ${renamed}` }).click();
  await expect(other.getByRole("menuitem", { name: "Make personal" })).toHaveCount(0);
  await other.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(toast(other, `${renamed} duplicated as your view`)).toBeVisible();
  await expect(picker(other)).toHaveText(new RegExp(`${renamed} \\(copy\\)`));
  await other.goto(`/companies?view=${sharedId}`);
  await manage(other, renamed, "Delete view");
  const confirm = other.getByRole("alertdialog", { name: `Delete ${renamed}?` });
  await expect(confirm).toContainText("The whole team uses this view.");
  await confirm.getByRole("button", { name: "Delete view" }).click();
  await expect(other).not.toHaveURL(/view=/);
  await toast(other, `${renamed} deleted`).getByRole("button", { name: "Undo" }).click();
  await expect(other).toHaveURL(new RegExp(`view=${sharedId}`));
  await expect(picker(other)).toHaveText(new RegExp(renamed));

  // US4: A's default applies to A only; ?view=all is the built-in; deleting the default falls back.
  await page.goto(`/companies?view=${personalId}`);
  await manage(page, `Mine ${t}`, "Set as my default");
  await expect(toast(page, `Mine ${t} opens first on this list`)).toBeVisible();
  await page.goto("/companies");
  await expect(picker(page)).toHaveText(new RegExp(`Mine ${t}`));
  await expect(page.getByRole("heading", { name: "1 company" })).toBeVisible();
  await other.goto("/companies");
  await expect(picker(other)).toHaveText(/All companies/);
  await page.goto("/companies?view=all");
  await expect(picker(page)).toHaveText(/All companies/);
  // A second page still showing the view acts on it after it is gone: the server answers not found.
  const second = await newUserPage(browser);
  await signIn(second, a);
  await second.goto("/companies");
  await page.goto("/companies");
  await manage(page, `Mine ${t}`, "Delete view");
  await expect(page.getByRole("alertdialog")).toContainText("Only you see this view.");
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete view" }).click();
  await expect(toast(page, `Mine ${t} deleted`)).toBeVisible();
  await page.goto("/companies");
  await expect(picker(page)).toHaveText(/All companies/);
  await manage(second, `Mine ${t}`, "Rename");
  await sheet(second, `Rename Mine ${t}`).getByLabel("Name").fill(`Revived ${t}`);
  await sheet(second, `Rename Mine ${t}`).getByRole("button", { name: "Save name" }).click();
  await expect(sheet(second, `Rename Mine ${t}`).getByText("This view does not exist or is not shared.")).toBeVisible();
  await second.context().close();
  await other.context().close();
});

test("US5: the board follows the view's filters and totals; its pipeline comes from ?pipeline=, else the view's one pipeline, else the first", async ({ page }) => {
  const member = createMember("viewboard");
  const colleague = createMember("viewboardother");
  await signIn(page, member);
  const t = tag();
  const partners = sql(`insert into pipeline (name, position) values ('Partners ${t}', 901) returning id;`).trim();
  const pOpen = sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${partners}', 'Talk', 0, 'open') returning id;`).trim();
  sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${partners}', 'Won', 1, 'won'), ('${partners}', 'Lost', 2, 'lost');`);
  const lead = stageId("Lead");
  const deal = (title: string, owner: Member, amount: number, pipeline = pipelineId(), stage = lead) =>
    sql(`insert into deal (title, amount_minor, owner_id, pipeline_id, stage_id) values ('${title} ${t}', ${amount}, ${memberId(owner)}, '${pipeline}', '${stage}');`);
  deal("Mine big", member, 2_000_000);
  deal("Mine small", member, 500_000);
  deal("Theirs big", colleague, 3_000_000);
  deal("Partner", member, 1_500_000, partners, pOpen);
  try {
    const f = Buffer.from(
      JSON.stringify([
        { field: "ownerId", op: "any_of", value: ["me"] },
        { field: "amount", op: "gte", value: { currency: "PLN", minor: 1_000_000 } },
      ]),
    ).toString("base64url");
    await page.goto(`/deals?f=${f}`);
    const id = await saveAs(page, `Mine above 10k ${t}`, false);
    const leadColumn = page.getByRole("region", { name: /^Lead/ });
    await expect(leadColumn.getByRole("link", { name: `Mine big ${t}` })).toBeVisible();
    await expect(leadColumn.getByRole("link", { name: `Mine small ${t}` })).toHaveCount(0);
    await expect(leadColumn.getByRole("link", { name: `Theirs big ${t}` })).toHaveCount(0);
    await expect(leadColumn.getByRole("heading")).toContainText("1");
    await expect(leadColumn).toContainText("PLN 20,000.00");
    await expect(page.getByRole("button", { name: "Columns" })).toHaveCount(0);

    await page.getByRole("link", { name: "List" }).click();
    await expect(page).toHaveURL(new RegExp(`view=${id}.*layout=list|layout=list.*view=${id}`));
    await expect(page.getByRole("heading", { name: "2 deals" })).toBeVisible();
    await page.getByRole("link", { name: "Board" }).click();
    await expect(page).toHaveURL(new RegExp(`view=${id}`));

    const only = (ids: string[]) => Buffer.from(JSON.stringify([{ field: "pipelineId", op: "any_of", value: ids }])).toString("base64url");
    await page.goto(`/deals?view=all&f=${only([partners])}`);
    await expect(page.getByRole("region", { name: /^Talk/ }).getByRole("link", { name: `Partner ${t}` })).toBeVisible();
    await page.goto(`/deals?view=all&f=${only([partners, pipelineId()])}`);
    await expect(page.getByRole("region", { name: /^Lead/ })).toBeVisible();
    await page.goto(`/deals?view=all&f=${only([partners])}&pipeline=${pipelineId()}`);
    await expect(page.getByRole("region", { name: /^Lead/ })).toBeVisible();
    await expect(page.getByRole("region", { name: /^Lead/ }).getByRole("link", { name: `Mine big ${t}` })).toHaveCount(0);
  } finally {
    sql(`delete from deal where title like '% ${t}'; delete from pipeline_stage where pipeline_id = '${partners}'; delete from pipeline where id = '${partners}';`);
  }
});

test("T026a: a board column shows 50 cards, counts all 60, and Show all opens the list on that stage", async ({ page }) => {
  const member = createMember("viewcap");
  await signIn(page, member);
  const t = tag();
  const pipe = sql(`insert into pipeline (name, position) values ('Bulk ${t}', 902) returning id;`).trim();
  const stage = sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${pipe}', 'Queue', 0, 'open') returning id;`).trim();
  sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${pipe}', 'Won', 1, 'won'), ('${pipe}', 'Lost', 2, 'lost');`);
  sql(`insert into deal (title, amount_minor, pipeline_id, stage_id, updated_at) select 'Bulk ' || i || ' ${t}', 100, '${pipe}', '${stage}', now() + i * interval '1 second' from generate_series(1, 60) i;`);
  try {
    await page.goto(`/deals?view=all&pipeline=${pipe}`);
    const queue = page.getByRole("region", { name: /^Queue/ });
    await expect(queue.getByRole("listitem")).toHaveCount(50);
    await expect(queue.getByRole("heading")).toContainText("60");
    await expect(queue).toContainText("PLN 60.00");
    await expect(queue.getByRole("link", { name: `Bulk 60 ${t}` })).toBeVisible();
    await expect(queue.getByRole("link", { name: `Bulk 10 ${t}` })).toHaveCount(0);
    await queue.getByRole("link", { name: "Show all 60 deals" }).click();
    await expect(page).toHaveURL(/layout=list/);
    await expect(page.getByRole("heading", { name: "60 deals" })).toBeVisible();
    expect(filtersOf(page)).toEqual([{ field: "stageId", op: "any_of", value: [stage] }]);
  } finally {
    sql(`delete from deal where pipeline_id = '${pipe}'; delete from pipeline_stage where pipeline_id = '${pipe}'; delete from pipeline where id = '${pipe}';`);
  }
});

test("T026b: the run starts with fewer than 200 open deals (global setup removes old test members' records)", () => {
  const open = Number(sql(`select count(*) from deal d join pipeline_stage s on s.id = d.stage_id where s.kind = 'open';`).trim());
  expect(open).toBeLessThan(200);
});

test("phone: the sheets open from the bottom with 44 px targets, and the name column stays in view while the table scrolls", async ({ browser }) => {
  const member = createMember("viewphone");
  const page = await newUserPage(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await signIn(page, member);
  const t = tag();
  sql(`insert into company (name, city, website, phone) values ('Phone ${t} with a rather long company name', 'Kraków', 'https://example.com', '+48 600 000 000');`);
  await page.goto(`/companies?q=${t}`);
  await page.getByRole("button", { name: "Filters" }).click();
  const dialog = sheet(page, "Filters");
  const box = await dialog.boundingBox();
  expect(box!.y + box!.height).toBeGreaterThan(800);
  const add = (await dialog.getByRole("button", { name: "Add condition" }).boundingBox())!;
  expect(add.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Escape");
  const table = page.getByRole("region", { name: /^\d+ compan/ }).locator("[data-slot=table-container]");
  const name: Locator = page.getByRole("cell", { name: new RegExp(`Phone ${t}`) });
  const left = (await name.boundingBox())!.x;
  await table.evaluate((el) => el.scrollBy({ left: 400 }));
  await expect.poll(async () => (await name.boundingBox())!.x).toBe(left);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test("keyboard only: save a view, delete it from the actions menu and undo from the toast", async ({ page }) => {
  const member = createMember("viewkeys");
  await signIn(page, member);
  const t = tag();
  await page.goto(`/people?f=${Buffer.from(JSON.stringify([{ field: "title", op: "contains", value: "x" }])).toString("base64url")}`);
  await page.getByRole("button", { name: "Save as view" }).focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page, "Save as view").getByLabel("Name")).toBeFocused();
  await page.keyboard.type(`Keys ${t}`);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/view=[0-9a-f-]{36}/);
  const id = new URL(page.url()).searchParams.get("view");
  await page.getByRole("button", { name: `Actions for Keys ${t}` }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Delete view" })).toBeFocused();
  await page.keyboard.press("Enter");
  const confirm = page.getByRole("alertdialog", { name: `Delete Keys ${t}?` });
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(toast(page, `Keys ${t} deleted`)).toBeVisible();
  // F8 reaches the notifications; Tab goes through the toast to its Undo.
  const undo = toast(page, `Keys ${t} deleted`).getByRole("button", { name: "Undo" });
  await page.keyboard.press("F8");
  for (let i = 0; i < 4 && !(await undo.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(undo).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`view=${id}`));
});

test("A7: view names and custom values render as text; url cells link only http(s) with noopener", async ({ page }) => {
  const member = createMember("viewxss");
  await signIn(page, member);
  const t = tag();
  const field = sql(`insert into custom_field (entity, label, type, position) values ('company', 'Site ${t}', 'url', 30001) returning id;`).trim();
  try {
    sql(`insert into company (name, custom) values ('Safe ${t}', '{"${field}": "https://safe.example.com"}'), ('Evil ${t}', '{"${field}": "javascript:alert(1)"}');`);
    sql(
      `insert into saved_view (entity, name, owner_id, shared, config) values ('company', '<img src=x onerror=alert(1)> ${t}', ${memberId(member)}, true, '{"columns": ["cf:${field}"], "filters": [], "sort": []}');`,
    );
    await page.goto(`/companies?q=${t}`);
    await pick(page, new RegExp(`<img src=x onerror=alert\\(1\\)> ${t}`));
    await expect(picker(page)).toContainText(`<img src=x onerror=alert(1)> ${t}`);
    const panel = /^\d+ compan/;
    await expect(rows(page, panel).filter({ hasText: `Safe ${t}` }).getByRole("link", { name: "safe.example.com" })).toHaveAttribute("rel", "noopener noreferrer");
    const evil = rows(page, panel).filter({ hasText: `Evil ${t}` });
    await expect(evil).toContainText("javascript:alert(1)");
    await expect(evil.getByRole("link", { name: /javascript/ })).toHaveCount(0);
  } finally {
    sql(`delete from saved_view where name like '% ${t}'; delete from company where name like '% ${t}'; delete from custom_field where id = '${field}';`);
  }
});
