import type { Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { choose, createMember, expect, newUserPage, pipelineId, signIn, sql, stageId, tag, test, toast, type Member, wcagViolations } from "./fixtures";

// 016: inline editing. Runs in the "views" project (playwright.config.ts) after the main one: it adds person custom
// fields while it runs (labels carry this run's tag; removed afterwards).
test.describe.configure({ mode: "serial", timeout: 60_000 });

const t = tag();
let anna: Member;
let piotr: Member;
const memberId = (m: Member) => sql(`select id from "user" where email = '${m.email}';`).trim();
const q = (s: string) => s.replace(/'/g, "''");
const one = (query: string) => sql(query).trim();
const newCompany = (name: string, extra = "") => one(`insert into company (name${extra ? ", city" : ""}) values ('${q(name)}'${extra ? `, '${q(extra)}'` : ""}) returning id;`);
const newPerson = (first: string, last: string, fields: Record<string, string> = {}) => {
  const keys = Object.keys(fields);
  return one(`insert into person (first_name, last_name${keys.map((k) => `, ${k}`).join("")}) values ('${q(first)}', '${q(last)}'${keys.map((k) => `, '${q(fields[k])}'`).join("")}) returning id;`);
};
const newDeal = (title: string, fields: Record<string, string> = {}) => {
  const all = { pipeline_id: pipelineId(), stage_id: stageId("Lead"), ...fields };
  return one(`insert into deal (title, ${Object.keys(all).join(", ")}) values ('${q(title)}', ${Object.values(all).map((v) => `'${q(v)}'`).join(", ")}) returning id;`);
};
const newTask = (title: string, fields: Record<string, string> = {}) => {
  const keys = Object.keys(fields);
  return one(`insert into task (title${keys.map((k) => `, ${k}`).join("")}) values ('${q(title)}'${keys.map((k) => `, '${q(fields[k])}'`).join("")}) returning id;`);
};
/** A checksum-valid NIP (013), random so runs never collide on the unique index. */
function randomNip(): string {
  const digits = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((total, w, i) => total + w * digits[i], 0) % 11;
  return sum === 10 ? randomNip() : `${digits.join("")}${sum}`;
}
const history = (id: string) => one(`select count(*) from voice_change where record_id = '${id}' and source = 'inline';`);
/** The Server Action posts of the page (every inline save and Undo is one). */
function actionPosts(page: Page) {
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) posts.push(r.url());
  });
  return posts;
}
/** A field's edit control: the value button ("Edit {label} {value}") or a link's pencil ("Edit {label}"). */
const field = (page: Page, label: string) => page.getByRole("button", { name: new RegExp(`^Edit ${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`) });
const add = (page: Page, label: string) => page.getByRole("button", { name: `Add ${label}`, exact: true });
const saved = (page: Page, label: string) => toast(page, `${label} saved`);
const undo = async (page: Page, label: string) => {
  await saved(page, label).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, `${label} restored`)).toBeVisible();
};

test.beforeAll(() => {
  anna = createMember("inline");
  piotr = createMember("inline");
});

test.afterAll(() => {
  sql(`delete from custom_field where label like '%${t}%';`);
});

test.describe("record pages", () => {
  test("person phone: Enter saves with Undo, Tab saves, Escape cancels, unchanged sends nothing", async ({ page }) => {
    const id = newPerson("Jan", `Telefon ${t}`, { phone: "+48 600 100 200" });
    await signIn(page, anna);
    const posts = actionPosts(page);
    await page.goto(`/people/${id}`);
    // The phone is a link: a pencil edits it.
    await expect(page.getByRole("link", { name: "+48 600 100 200" })).toHaveAttribute("href", "tel:+48600100200");
    await field(page, "Phone").click();
    const input = page.getByRole("textbox", { name: "Phone" });
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("type", "tel");
    await expect(input).toHaveAttribute("enterkeyhint", "done");
    await input.fill("+48 601 222 333");
    await input.press("Enter");
    await expect(saved(page, "Phone")).toBeVisible();
    await expect(page.getByRole("link", { name: "+48 601 222 333" })).toBeVisible();
    await expect(field(page, "Phone")).toBeFocused();
    expect(one(`select phone from person where id = '${id}';`)).toBe("+48 601 222 333");
    expect(one(`select field || ':' || (before #>> '{}') || ':' || (after #>> '{}') || ':' || actor_id from voice_change where record_id = '${id}' and source = 'inline';`)).toBe(`phone:+48 600 100 200:+48 601 222 333:${memberId(anna)}`);
    // The timeline names it.
    await expect(page.getByRole("listitem").filter({ hasText: "Edited" }).filter({ hasText: "Phone: +48 600 100 200 → +48 601 222 333" })).toBeVisible();
    await undo(page, "Phone");
    expect(one(`select phone from person where id = '${id}';`)).toBe("+48 600 100 200");
    expect(history(id)).toBe("0");
    await expect(page.getByRole("listitem").filter({ hasText: "Edited" })).toHaveCount(0);

    // Tab away saves; Escape cancels and returns focus.
    await add(page, "Job title").click();
    await page.getByRole("textbox", { name: "Job title" }).fill("Dyrektor");
    await page.keyboard.press("Tab");
    await expect(saved(page, "Job title")).toBeVisible();
    expect(one(`select title from person where id = '${id}';`)).toBe("Dyrektor");
    await field(page, "Job title").click();
    await page.getByRole("textbox", { name: "Job title" }).fill("Prezes");
    await page.keyboard.press("Escape");
    await expect(field(page, "Job title")).toBeFocused();
    await expect(field(page, "Job title")).toHaveText("Edit Job title Dyrektor");
    // Unchanged: no request, no toast.
    const before = posts.length;
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Job title" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(field(page, "Job title")).toBeFocused();
    expect(posts.length).toBe(before);
  });

  test("invalid email stays in the editor with the error; a taken email links to its owner", async ({ page }) => {
    const owner = newPerson("Ewa", `Zajęta ${t}`, { email: `zajeta.${t}@acme.pl` });
    const id = newPerson("Jan", `Email ${t}`);
    await signIn(page, anna);
    await page.goto(`/people/${id}`);
    await add(page, "Email").click();
    const input = page.getByRole("textbox", { name: "Email" });
    await input.fill("not-an-email");
    await input.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Enter a valid email address." })).toBeVisible();
    await expect(input).toHaveValue("not-an-email");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    expect(one(`select coalesce(email, '-') from person where id = '${id}';`)).toBe("-");
    await input.fill(`ZAJETA.${t}@acme.pl`);
    await input.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "This email already belongs to another person." }).getByRole("link", { name: `Ewa Zajęta ${t}` })).toHaveAttribute("href", `/people/${owner}`);
  });

  test("company website is normalised; the description keeps a line break", async ({ page }) => {
    const id = newCompany(`Acme ${t}`);
    await signIn(page, anna);
    await page.goto(`/companies/${id}`);
    await add(page, "Website").click();
    await page.getByRole("textbox", { name: "Website" }).fill("acme.pl");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Website")).toBeVisible();
    await expect(page.getByRole("link", { name: "acme.pl" })).toHaveAttribute("href", "https://acme.pl");
    await add(page, "Description").click();
    const description = page.getByRole("textbox", { name: "Description" });
    await description.pressSequentially("Pierwsza");
    await description.press("Shift+Enter");
    await description.pressSequentially("Druga");
    await description.press("Enter");
    await expect(saved(page, "Description")).toBeVisible();
    expect(one(`select description from company where id = '${id}';`)).toBe("Pierwsza\nDruga");
  });

  test("deal amount and currency in one save; owner select; a company its contact does not work at is refused", async ({ page }) => {
    const acme = newCompany(`Acme ${t}`);
    newCompany(`Beta ${t}`);
    const jan = newPerson("Jan", `Kontakt ${t}`, { company_id: acme });
    const id = newDeal(`Szansa ${t}`, { company_id: acme, person_id: jan, owner_id: memberId(anna) });
    await signIn(page, anna);
    await page.goto(`/deals/${id}`);
    await add(page, "Amount").click();
    await page.getByRole("textbox", { name: "Amount" }).fill("40 000,50");
    await choose(page.getByRole("combobox", { name: "Amount: currency" }), "EUR");
    // The list hands the focus back to its trigger once it has faded out; Enter there saves the editor.
    await expect(page.getByRole("combobox", { name: "Amount: currency" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(saved(page, "Amount")).toBeVisible();
    expect(one(`select amount_minor || ' ' || currency from deal where id = '${id}';`)).toBe("4000050 EUR");
    await expect(page.getByRole("listitem").filter({ hasText: "Edited" }).getByRole("listitem")).toHaveCount(2);

    await field(page, "Owner").click();
    await choose(page.getByRole("combobox", { name: "Owner" }), piotr.name);
    await expect(saved(page, "Owner")).toBeVisible();
    expect(one(`select owner_id from deal where id = '${id}';`)).toBe(memberId(piotr));
    await expect(page.getByText(`Owner: ${anna.name} → ${piotr.name}`)).toBeVisible();

    await page.getByRole("button", { name: "Edit Company" }).click();
    const picker = page.getByRole("combobox", { name: "Company" });
    await picker.fill(`Beta ${t}`);
    await page.getByRole("option", { name: `Beta ${t}` }).click();
    await expect(page.getByRole("alert").filter({ hasText: "This person does not work at the picked company." })).toBeVisible();
    expect(one(`select company_id from deal where id = '${id}';`)).toBe(acme);
  });

  test("task page: title, due with time, assignee, related record; done still works; the Edit page saves", async ({ page }) => {
    const acme = newCompany(`Zadaniowa ${t}`);
    const id = newTask(`Zadzwonić ${t}`, { assignee_id: memberId(anna) });
    await signIn(page, anna);
    await page.goto(`/tasks/${id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Zadzwonić ${t}`);
    await field(page, "Task").click();
    await page.getByRole("textbox", { name: "Task" }).fill(`Zadzwonić jutro ${t}`);
    await page.keyboard.press("Enter");
    await expect(saved(page, "Task")).toBeVisible();

    await add(page, "Due").click();
    await page.getByLabel("Time", { exact: true }).fill("09:30");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "A time needs a due date." })).toBeVisible();
    await page.getByLabel("Due date").fill("2027-03-05");
    await page.getByLabel("Due date").press("Enter");
    await expect(saved(page, "Due")).toBeVisible();
    expect(one(`select due_date || ' ' || due_time from task where id = '${id}';`)).toBe("2027-03-05 09:30:00");

    await field(page, "Assigned to").click();
    await choose(page.getByRole("combobox", { name: "Assigned to" }), piotr.name);
    await expect(saved(page, "Assigned to")).toBeVisible();

    await add(page, "Linked to").click();
    await page.getByRole("combobox", { name: "Linked to" }).fill(`Zadaniowa ${t}`);
    await page.getByRole("option", { name: `Zadaniowa ${t}` }).click();
    await expect(saved(page, "Linked to")).toBeVisible();
    expect(one(`select company_id from task where id = '${id}';`)).toBe(acme);

    // History lists the task's edits.
    const historySection = page.getByRole("region", { name: "History" });
    await expect(historySection.getByText(`Assigned to: ${anna.name} → ${piotr.name}`)).toBeVisible();
    await expect(historySection.getByText(`Company: — → Zadaniowa ${t}`)).toBeVisible();

    await page.getByRole("checkbox", { name: /Mark .* done/ }).check();
    await expect.poll(() => one(`select done_at is not null from task where id = '${id}';`)).toBe("t");

    await page.getByRole("link", { name: "Edit task" }).click();
    await expect(page).toHaveURL(`/tasks/${id}/edit`);
    await page.getByRole("textbox", { name: "Task" }).fill(`Z formularza ${t}`);
    await page.getByRole("button", { name: /Save/ }).click();
    await expect(page).toHaveURL(`/tasks/${id}`);
    await expect(page.getByRole("heading", { level: 1 })).toContainText(`Z formularza ${t}`);
  });

  test("a record deleted meanwhile: error toast, no editor", async ({ page }) => {
    const id = newPerson("Jan", `Usunięty ${t}`);
    await signIn(page, anna);
    await page.goto(`/people/${id}`);
    sql(`delete from person where id = '${id}';`);
    await add(page, "Phone").click();
    await page.getByRole("textbox", { name: "Phone" }).fill("123");
    await page.keyboard.press("Enter");
    await expect(toast(page, "Not found. Reload the page.")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Phone" })).toHaveCount(0);
  });
});

test.describe("conflict", () => {
  test("a colleague's change is never overwritten; save again replaces it, Escape keeps it", async ({ page, browser }) => {
    const id = newCompany(`Konflikt ${t}`, "Gdańsk");
    const other = await newUserPage(browser);
    await signIn(page, anna);
    await signIn(other, piotr);
    await page.goto(`/companies/${id}`);
    await other.goto(`/companies/${id}`);

    await field(page, "City").click();
    await page.getByRole("textbox", { name: "City" }).fill("Sopot");
    await page.keyboard.press("Enter");
    await expect(saved(page, "City")).toBeVisible();

    // Piotr's page still holds Gdańsk; a phone change by Anna never blocks him (per field).
    await add(page, "Phone").click();
    await page.getByRole("textbox", { name: "Phone" }).fill("500 100 200");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Phone")).toBeVisible();
    await field(other, "City").click();
    const city = other.getByRole("textbox", { name: "City" });
    await city.fill("Gdynia");
    await city.press("Enter");
    const conflict = other.getByRole("alert").filter({ hasText: "Someone changed this meanwhile. Now: Sopot." });
    await expect(conflict).toBeVisible();
    await expect(city).toHaveValue("Gdynia");
    await expect(city).toHaveAttribute("aria-describedby", (await conflict.getAttribute("id"))!);
    expect(one(`select city from company where id = '${id}';`)).toBe("Sopot");
    expect(history(id)).toBe("2");
    await city.press("Enter");
    await expect(saved(other, "City")).toBeVisible();
    expect(one(`select city from company where id = '${id}';`)).toBe("Gdynia");

    // Escape after a conflict keeps the colleague's value; the same value saved twice is one history entry.
    await field(page, "City").click();
    await page.getByRole("textbox", { name: "City" }).fill("Rumia");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Now: Gdynia." })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(field(page, "City")).toHaveText("Edit City Gdynia");
    await field(other, "Phone").click();
    await other.getByRole("textbox", { name: "Phone" }).fill("500 100 200");
    await other.keyboard.press("Enter");
    await expect(field(other, "Phone")).toBeFocused();
    expect(history(id)).toBe("3");
    await other.context().close();
  });

  test("a form opened before a colleague's save is refused and keeps what was typed; a conflict is not saved by a click elsewhere", async ({ page, browser }) => {
    const id = newPerson("Formularz", `Stary ${t}`, { phone: "111" });
    sql(`insert into task (title, person_id) values ('Oddzwonić do Formularza ${t}', '${id}');`);
    const other = await newUserPage(browser);
    await signIn(page, anna);
    await signIn(other, piotr);
    await page.goto(`/people/${id}/edit`);
    await other.goto(`/people/${id}`);
    await field(other, "Phone").click();
    await other.getByRole("textbox", { name: "Phone" }).fill("222");
    await other.keyboard.press("Enter");
    await expect(saved(other, "Phone")).toBeVisible();
    await page.getByLabel("Job title").fill("Prezes");
    await page.getByRole("button", { name: /Save/ }).click();
    await expect(page.locator("form").getByRole("alert").filter({ hasText: "Someone changed this record after the form was opened." })).toBeVisible();
    await expect(page.getByLabel("Job title")).toHaveValue("Prezes");
    expect(one(`select phone from person where id = '${id}';`)).toBe("222");

    await page.goto(`/people/${id}`);
    await field(page, "Phone").click();
    sql(`update person set phone = '333' where id = '${id}';`);
    await page.getByRole("textbox", { name: "Phone" }).fill("444");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Now: 333." })).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await page.waitForTimeout(500);
    expect(one(`select phone from person where id = '${id}';`)).toBe("333");
    await page.getByRole("textbox", { name: "Phone" }).press("Escape");

    // Deleting names the open task that stays.
    await page.getByRole("button", { name: "Delete person" }).click();
    await expect(page.getByRole("alertdialog").getByText(`Oddzwonić do Formularza ${t}`)).toBeVisible();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page).toHaveURL("/people");
    expect(one(`select count(*) from task where title = 'Oddzwonić do Formularza ${t}' and person_id is null;`)).toBe("1");
    await other.context().close();
  });

  test("a change on the Edit page or in another tab of the same member conflicts too", async ({ page }) => {
    const id = newCompany(`Druga karta ${t}`, "Łódź");
    await signIn(page, anna);
    await page.goto(`/companies/${id}`);
    const tab = await page.context().newPage();
    await tab.goto(`/companies/${id}/edit`);
    await tab.getByLabel("City").fill("Kutno");
    await tab.getByRole("button", { name: /Save/ }).click();
    await expect(tab).toHaveURL(`/companies/${id}`);
    await field(page, "City").click();
    await page.getByRole("textbox", { name: "City" }).fill("Płock");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Now: Kutno." })).toBeVisible();

    await field(tab, "City").click();
    await tab.getByRole("textbox", { name: "City" }).fill("Sieradz");
    await tab.keyboard.press("Enter");
    await expect(saved(tab, "City")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Now: Sieradz." })).toBeVisible();
    expect(one(`select city from company where id = '${id}';`)).toBe("Sieradz");
  });
});

test.describe("history", () => {
  test("edits of each record type, a custom select and a money field show as Edited with names and formatted values", async ({ page }) => {
    sql(`insert into custom_field (entity, label, type, options, position) values ('deal', 'Źródło ${t}', 'select', '[{"id":"${randomUUID()}","label":"Targi","archived":false},{"id":"${randomUUID()}","label":"Polecenie","archived":false}]', 32000);`);
    const budget = one(`insert into custom_field (entity, label, type, position) values ('deal', 'Budżet ${t}', 'money', 32001) returning id;`);
    const acme = newCompany(`Historia ${t}`);
    const jan = newPerson("Jan", `Pierwszy ${t}`, { company_id: acme });
    newPerson("Ewa", `Druga ${t}`, { company_id: acme });
    const id = newDeal(`Historia ${t}`, { company_id: acme, person_id: jan });
    // A voice note's change keeps its title, now with names.
    sql(`insert into voice_change (record_type, record_id, field, before, after, actor_id, source) values ('deal', '${id}', 'personId', null, '"${jan}"', '${memberId(anna)}', 'note');`);
    await signIn(page, anna);
    await page.goto(`/deals/${id}`);
    await expect(page.getByRole("listitem").filter({ hasText: "Changed by voice note" }).getByText(`Contact person: — → Jan Pierwszy ${t}`)).toBeVisible();

    await add(page, `Źródło ${t}`).click();
    await choose(page.getByRole("combobox", { name: `Źródło ${t}` }), "Targi");
    await expect(saved(page, `Źródło ${t}`)).toBeVisible();
    await add(page, `Budżet ${t}`).click();
    await page.getByRole("textbox", { name: `Budżet ${t}`, exact: true }).fill("1250,5");
    await page.keyboard.press("Enter");
    await expect(saved(page, `Budżet ${t}`)).toBeVisible();
    await page.getByRole("button", { name: "Edit Contact person" }).click();
    await page.getByRole("combobox", { name: "Contact person" }).fill("Ewa");
    await page.getByRole("option", { name: `Ewa Druga ${t}` }).click();
    await expect(saved(page, "Contact person")).toBeVisible();

    const edited = page.getByRole("listitem").filter({ hasText: /^Edited/ });
    await expect(edited.getByText(`Źródło ${t}: — → Targi`)).toBeVisible();
    await expect(edited.getByText(`Budżet ${t}: — → PLN 1,250.50`)).toBeVisible();
    await expect(edited.getByText(`Contact person: Jan Pierwszy ${t} → Ewa Druga ${t}`)).toBeVisible();
    await expect(edited.filter({ hasText: anna.name }).first()).toBeVisible();
    expect(one(`select custom -> '${budget}' ->> 'minor' from deal where id = '${id}';`)).toBe("125050");
  });
});

const filter = (field: string, op: string, value: string) => Buffer.from(JSON.stringify([{ field, op, value }])).toString("base64url");

test.describe("lists", () => {
  test("People: a link cell links and its pencil edits; the name navigates; a row leaving its filter keeps Undo", async ({ page }) => {
    const id = newPerson("Lista", `Dyrektorska ${t}`, { email: `lista.${t}@acme.pl`, title: `Dyrektor ${t}` });
    await signIn(page, anna);
    const posts = actionPosts(page);
    await page.goto(`/people?cols=email,title&f=${filter("title", "contains", `Dyrektor ${t}`)}`);
    const row = page.getByRole("row").filter({ hasText: `Lista Dyrektorska ${t}` });
    await expect(row.getByRole("link", { name: `lista.${t}@acme.pl` })).toHaveAttribute("href", `mailto:lista.${t}@acme.pl`);
    await row.getByRole("button", { name: "Edit Email" }).click();
    const email = row.getByRole("textbox", { name: "Email" });
    await expect(email).toBeFocused();
    await email.press("Escape");
    expect(posts).toEqual([]);

    // The job title leaves the filter: the row goes, focus lands on the count, Undo still works.
    await row.getByRole("button", { name: /^Edit Job title/ }).click();
    await row.getByRole("textbox", { name: "Job title" }).fill("Kierownik");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Job title")).toBeVisible();
    await expect(row).toHaveCount(0);
    await expect(page.locator("#people-count")).toBeFocused();
    await undo(page, "Job title");
    await expect(row).toHaveCount(1);
    expect(one(`select title from person where id = '${id}';`)).toBe(`Dyrektor ${t}`);

    await row.getByRole("link", { name: `Lista Dyrektorska ${t}` }).click();
    await expect(page).toHaveURL(`/people/${id}`);
    await expect(page.getByRole("textbox")).toHaveCount(0);
  });

  test("Companies city, Deals expected close and Tasks due cells save; a cell conflict shows the same line", async ({ page }) => {
    const company = newCompany(`Komórka ${t}`, "Opole");
    const deal = newDeal(`Komórka ${t}`, { expected_close: "2026-01-02" });
    const task = newTask(`Komórka ${t}`, { assignee_id: memberId(anna) });
    await signIn(page, anna);
    await page.goto(`/companies?cols=city&f=${filter("name", "contains", `Komórka ${t}`)}`);
    await page.getByRole("button", { name: /^Edit City/ }).click();
    sql(`update company set city = 'Nysa' where id = '${company}';`);
    await page.getByRole("textbox", { name: "City" }).fill("Brzeg");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Someone changed this meanwhile. Now: Nysa." })).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(saved(page, "City")).toBeVisible();
    expect(one(`select city from company where id = '${company}';`)).toBe("Brzeg");

    await page.goto(`/deals?layout=list&cols=expectedClose&q=${encodeURIComponent(`Komórka ${t}`)}`);
    await page.getByRole("button", { name: /^Edit Expected close/ }).click();
    await page.getByRole("textbox", { name: "Expected close" }).fill("2027-02-05");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Expected close")).toBeVisible();
    expect(one(`select expected_close from deal where id = '${deal}';`)).toBe("2027-02-05");

    await page.goto(`/tasks?cols=dueDate&f=${filter("title", "contains", `Komórka ${t}`)}`);
    await page.getByRole("button", { name: "Add Due" }).click();
    await page.getByRole("row").getByLabel("Due date").fill("2027-02-06");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Due")).toBeVisible();
    expect(one(`select due_date from task where id = '${task}';`)).toBe("2027-02-06");
  });

  test("Deals list stage cell: a lost stage asks for the reason, Undo moves it back", async ({ page }) => {
    const id = newDeal(`Etap ${t}`);
    await signIn(page, anna);
    await page.goto(`/deals?layout=list&cols=stageId&q=${encodeURIComponent(`Etap ${t}`)}`);
    await choose(page.getByRole("combobox", { name: `Stage of Etap ${t}` }), "Przegrana");
    const dialog = page.getByRole("alertdialog");
    await dialog.getByLabel("Reason lost").fill("Cena");
    await dialog.getByRole("button", { name: "Mark as lost" }).click();
    await expect.poll(() => one(`select lost_reason from deal where id = '${id}';`)).toBe("Cena");
    await toast(page, /moved/i).getByRole("button", { name: "Undo" }).click();
    await expect.poll(() => one(`select stage_id from deal where id = '${id}';`)).toBe(stageId("Lead"));
  });
});

test.describe("empty custom fields", () => {
  test("every type shows Add… and saves once; a decimal comma is a number; archived fields are hidden", async ({ page }) => {
    const types = ["text", "number", "money", "date", "select", "multi_select", "checkbox", "url", "email", "phone"];
    const opts = JSON.stringify([{ id: randomUUID(), label: "Targi", archived: false }, { id: randomUUID(), label: "Polecenie", archived: false }]);
    const ids = Object.fromEntries(
      types.map((type, i) => [type, one(`insert into custom_field (entity, label, type, options, position) values ('person', 'Pole ${type} ${t}', '${type}', '${type.includes("select") ? opts : "[]"}', ${33000 + i}) returning id;`)]),
    );
    sql(`insert into custom_field (entity, label, type, position, archived_at) values ('person', 'Archiwalne ${t}', 'text', 33100, now());`);
    const id = newPerson("Puste", `Pola ${t}`);
    await signIn(page, anna);
    await page.goto(`/people/${id}`);
    await expect(page.getByText(`Archiwalne ${t}`)).toHaveCount(0);
    await expect(add(page, "City")).toHaveCount(0);
    const label = (type: string) => `Pole ${type} ${t}`;
    // A checkbox is its own control: unticked is empty.
    for (const type of types.filter((x) => x !== "checkbox")) await expect(add(page, label(type)), type).toBeVisible();
    await expect(page.getByRole("checkbox", { name: label("checkbox") })).not.toBeChecked();

    const fill = async (type: string, value: string) => {
      await add(page, label(type)).click();
      await page.getByRole("textbox", { name: label(type), exact: true }).fill(value);
      await page.keyboard.press("Enter");
      await expect(saved(page, label(type))).toBeVisible();
    };
    await fill("text", "Tekst");
    await fill("number", "12,5");
    await fill("money", "99,90");
    await fill("url", "acme.pl");
    await fill("email", "a@acme.pl");
    await fill("phone", "123 456");
    await add(page, label("date")).click();
    await page.getByLabel(label("date")).fill("2027-01-15");
    await page.keyboard.press("Enter");
    await expect(saved(page, label("date"))).toBeVisible();
    await add(page, label("select")).click();
    await choose(page.getByRole("combobox", { name: label("select") }), "Targi");
    await expect(saved(page, label("select"))).toBeVisible();
    // Multi-select: one save on leaving the group.
    const posts = actionPosts(page);
    await add(page, label("multi_select")).click();
    await page.getByRole("checkbox", { name: "Targi" }).check();
    await page.getByRole("checkbox", { name: "Polecenie" }).check();
    await page.keyboard.press("Enter");
    await expect(saved(page, label("multi_select"))).toBeVisible();
    expect(posts.length).toBe(1);
    // Checkbox: saved on toggle.
    await page.getByRole("checkbox", { name: label("checkbox") }).check();
    await expect(saved(page, label("checkbox"))).toBeVisible();

    const custom = JSON.parse(one(`select custom from person where id = '${id}';`));
    expect(custom[ids.text]).toBe("Tekst");
    expect(custom[ids.number]).toBe(12.5);
    expect(custom[ids.money]).toEqual({ minor: 9990, currency: "PLN" });
    expect(custom[ids.url]).toBe("https://acme.pl");
    expect(custom[ids.date]).toBe("2027-01-15");
    expect(custom[ids.multi_select]).toHaveLength(2);
    expect(custom[ids.checkbox]).toBe(true);
    expect(history(id)).toBe(String(types.length));
  });

  test("an empty built-in field shows Add…", async ({ page }) => {
    const id = newCompany(`Pusta ${t}`);
    await signIn(page, anna);
    await page.goto(`/companies/${id}`);
    await expect(add(page, "City")).toHaveText("Add…");
  });
});

test.describe("forbidden fields", () => {
  test("registry facts, NIP, pipeline, closed date, names in lists and dates have no edit control", async ({ page }) => {
    const company = one(
      `insert into company (name, nip, regon, krs, legal_name, legal_form, pkd, registered_address, vat_status, registry_sources, registry_checked_at) values ('Rejestr ${t}', '${randomNip()}', '123456785', '0000123456', 'REJESTR SP. Z O.O.', 'spółka z o.o.', '62.01.Z', 'ul. Długa 1, Gdańsk', 'active', '{vat}', now()) returning id;`,
    );
    const deal = newDeal(`Zamknięta ${t}`, { stage_id: stageId("Wygrana"), closed_at: "2026-12-01" });
    await signIn(page, anna);
    await page.goto(`/companies/${company}`);
    await expect(page.getByText("REJESTR SP. Z O.O.")).toBeVisible();
    await expect(field(page, "Name")).toBeVisible();
    for (const label of ["NIP", "REGON", "KRS", "Legal name", "Legal form", "PKD", "Registered address", "VAT status", "Registries", "Registry check"]) {
      await expect(page.getByRole("button", { name: new RegExp(`^(Edit|Add) ${label}$`) })).toHaveCount(0);
    }
    await page.goto(`/deals/${deal}`);
    for (const label of ["Pipeline", "Closed", "Stage"]) await expect(page.getByRole("button", { name: new RegExp(`^(Edit|Add) ${label}$`) })).toHaveCount(0);

    await page.goto(`/companies?cols=people,nip,regon,legalName,vatStatus,createdAt,updatedAt&f=${filter("name", "contains", `Rejestr ${t}`)}`);
    await expect(page.getByRole("row").filter({ hasText: `Rejestr ${t}` }).getByRole("button")).toHaveCount(0);
    await page.goto(`/deals?layout=list&cols=pipelineId,closedAt,createdAt,updatedAt&q=${encodeURIComponent(`Zamknięta ${t}`)}`);
    await expect(page.getByRole("row").filter({ hasText: `Zamknięta ${t}` }).getByRole("button")).toHaveCount(0);
  });
});

test.describe("stored values are text", () => {
  test("markup in a name shows as text in the field, the timeline and the conflict line; a javascript: website is refused", async ({ page }) => {
    const id = newCompany(`XSS ${t}`);
    const payload = `<img src=x onerror="document.title='pwned'"> ${t}`;
    await signIn(page, anna);
    await page.goto(`/companies/${id}`);
    await field(page, "Name").click();
    await page.getByRole("textbox", { name: "Name" }).fill(payload);
    await page.keyboard.press("Enter");
    await expect(saved(page, "Name")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toContainText(payload);
    await expect(page.getByText(`Name: XSS ${t} → ${payload}`)).toBeVisible();
    await add(page, "Website").click();
    await page.getByRole("textbox", { name: "Website" }).fill("javascript:alert(1)");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: "Enter a web address" })).toBeVisible();
    await page.keyboard.press("Escape");
    await field(page, "City").or(add(page, "City")).click();
    sql(`update company set city = '${q(payload)}' where id = '${id}';`);
    await page.getByRole("textbox", { name: "City" }).fill("Gdynia");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert").filter({ hasText: `Now: ${payload}.` })).toBeVisible();
    expect(await page.title()).not.toBe("pwned");
    await expect(page.locator("img[src=x]")).toHaveCount(0);
  });
});

test.describe("keyboard and touch", () => {
  test("keyboard only on a deal: amount and currency, Escape, the focus ring, an IME composition", async ({ page }) => {
    const id = newDeal(`Klawiatura ${t}`, { amount_minor: "100000" });
    await signIn(page, anna);
    await page.goto(`/deals/${id}`);
    const trigger = field(page, "Amount");
    await trigger.focus();
    await page.keyboard.press("Enter");
    const amount = page.getByRole("textbox", { name: "Amount" });
    await expect(amount).toBeFocused();
    await expect(amount).toHaveAttribute("inputmode", "decimal");
    await amount.fill("2000");
    await page.keyboard.press("Tab");
    await expect(page.getByRole("combobox", { name: "Amount: currency" })).toBeFocused();
    // Type-ahead picks EUR without opening the list.
    await page.keyboard.type("E");
    await expect(page.getByRole("combobox", { name: "Amount: currency" })).toHaveText("EUR");
    await page.keyboard.press("Enter");
    await expect(saved(page, "Amount")).toBeVisible();
    await expect(trigger).toBeFocused();
    expect(one(`select amount_minor || ' ' || currency from deal where id = '${id}';`)).toBe("200000 EUR");
    const ring = await trigger.evaluate((e) => getComputedStyle(e).boxShadow !== "none" || parseFloat(getComputedStyle(e).outlineWidth) >= 2);
    expect(ring).toBe(true);

    await field(page, "Title").focus();
    await page.keyboard.press("Space");
    const title = page.getByRole("textbox", { name: "Title" });
    await title.fill("Inny tytuł");
    // Enter while an input method composes does not save.
    await title.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await expect(title).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(field(page, "Title")).toBeFocused();
    expect(one(`select title from deal where id = '${id}';`)).toBe(`Klawiatura ${t}`);
  });

  test("390 px touch: 44 px targets, the right keyboards, no sideways scroll with an editor open", async ({ browser }) => {
    const acme = newCompany(`Dotyk ${t}`);
    const id = newDeal(`Dotyk ${t}`, { company_id: acme, owner_id: memberId(anna) });
    const person = newPerson("Dotyk", `Komórka ${t}`, { phone: "600 600 600" });
    const page = await newUserPage(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await signIn(page, anna);
    await page.goto(`/deals/${id}`);
    const big = async (locator: ReturnType<Page["locator"]>) => {
      const box = (await locator.boundingBox())!;
      expect(box.width >= 44 && box.height >= 44, `${await locator.getAttribute("aria-label")} ${box.width}×${box.height}`).toBe(true);
    };
    await big(field(page, "Title"));
    await big(add(page, "Expected close"));
    await big(page.getByRole("button", { name: "Edit Company" }));
    await field(page, "Title").tap();
    await big(page.getByRole("textbox", { name: "Title" }));
    await page.getByRole("textbox", { name: "Title" }).fill(`Dotyk nowy ${t}`);
    await page.getByRole("textbox", { name: "Title" }).press("Enter");
    await expect(saved(page, "Title")).toBeVisible();
    await field(page, "Owner").tap();
    await big(page.getByRole("combobox", { name: "Owner" }));
    await choose(page.getByRole("combobox", { name: "Owner" }), piotr.name);
    await expect(saved(page, "Owner")).toBeVisible();
    await add(page, "Expected close").tap();
    await big(page.getByRole("textbox", { name: "Expected close" }));
    await page.getByRole("textbox", { name: "Expected close" }).fill("2027-04-01");
    await page.getByRole("textbox", { name: "Expected close" }).press("Enter");
    await expect(saved(page, "Expected close")).toBeVisible();
    await add(page, "Amount").tap();
    await big(page.getByRole("combobox", { name: "Amount: currency" }));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("textbox", { name: "Amount" }).fill("10");
    await page.getByRole("textbox", { name: "Amount" }).press("Enter");
    await expect(saved(page, "Amount")).toBeVisible();

    await page.goto(`/people?cols=phone&f=${filter("name", "contains", `Komórka ${t}`)}`);
    const pencil = page.getByRole("row").getByRole("button", { name: "Edit Phone" });
    await expect(pencil).toBeVisible();
    await big(pencil);
    await pencil.tap();
    const phone = page.getByRole("row").getByRole("textbox", { name: "Phone" });
    await expect(phone).toHaveAttribute("inputmode", "tel");
    await big(phone);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await phone.press("Escape");
    expect(one(`select phone from person where id = '${person}';`)).toBe("600 600 600");
    await page.context().close();
  });
});

test.describe("accessibility", () => {
  test("axe is clean with an editor, an error and a conflict, light and dark, 390 and 1440 px", async ({ browser }) => {
    test.setTimeout(180_000);
    const id = newPerson("Axe", `Dostępny ${t}`, { phone: "111" });
    for (const colorScheme of ["light", "dark"] as const) {
      for (const width of [390, 1440]) {
        const page = await newUserPage(browser, { viewport: { width, height: 900 }, colorScheme, reducedMotion: "reduce" });
        await signIn(page, anna);
        await page.goto(`/people/${id}`);
        await add(page, "Email").click();
        expect(await wcagViolations(page), `editor ${colorScheme} ${width}`).toEqual([]);
        await page.getByRole("textbox", { name: "Email" }).fill("zły");
        await page.keyboard.press("Enter");
        const error = page.getByRole("alert").filter({ hasText: "Enter a valid email address." });
        await expect(error).toBeVisible();
        await expect(page.getByRole("textbox", { name: "Email" })).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
        expect(await wcagViolations(page), `error ${colorScheme} ${width}`).toEqual([]);
        await page.keyboard.press("Escape");
        await field(page, "Phone").click();
        sql(`update person set phone = '${colorScheme}${width}' where id = '${id}';`);
        await page.getByRole("textbox", { name: "Phone" }).fill("999");
        await page.keyboard.press("Enter");
        await expect(page.getByRole("alert").filter({ hasText: "Someone changed this meanwhile." })).toBeVisible();
        expect(await wcagViolations(page), `conflict ${colorScheme} ${width}`).toEqual([]);
        await page.keyboard.press("Escape");

        await page.goto(`/people?cols=email,phone&f=${filter("name", "contains", `Dostępny ${t}`)}`);
        await page.getByRole("row").getByRole("button", { name: "Edit Phone" }).click();
        expect(await wcagViolations(page), `list ${colorScheme} ${width}`).toEqual([]);
        await page.keyboard.press("Enter");
        await expect(toast(page, "Phone saved")).toHaveCount(0);
        await page.context().close();
      }
    }
  });
});
