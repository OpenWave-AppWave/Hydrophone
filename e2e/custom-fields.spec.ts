import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { choose, createMember, expect, newUserPage, signIn, sql, tag, test, toast, type Member, wcagViolations, fillOwnPassword, openSaved } from "./fixtures";

// Runs in the "custom-fields" project (playwright.config.ts), after the voice specs: its last case records a voice
// note with Chromium's fake microphone and the instance-wide AI settings. Field definitions are instance-wide too:
// labels carry this run's tag (no word other specs look up by label) and are removed afterwards.
test.describe.configure({ mode: "serial" });

const t = tag();
let member: Member;
const seed = (entity: string, label: string, type: string, { options = [] as string[], ai = false } = {}) => {
  const opts = JSON.stringify(options.map((o) => ({ id: randomUUID(), label: o, archived: false })));
  return sql(`insert into custom_field (entity, label, type, options, position, ai_fill) values ('${entity}', '${label}', '${type}', '${opts}', 1000 + (select count(*) from custom_field), ${ai}) returning id;`).trim();
};
const optionId = (fieldId: string, label: string) => sql(`select o->>'id' from custom_field, jsonb_array_elements(options) o where id = '${fieldId}' and o->>'label' = '${label}';`).trim();
const stored = (table: string, id: string) => JSON.parse(sql(`select custom from ${table} where id = '${id}';`));
const fieldsPanel = (page: Page) => page.getByRole("region", { name: /^Fields:/ });

test.beforeAll(() => {
  member = createMember("fields");
});

test.afterAll(() => {
  sql(`delete from custom_field where label like '%${t}%'; delete from app_setting where name = 'ai_functions';`);
});

test("create a select field with options, rename an option, reorder; a duplicate label and a 16th AI-fillable field are refused", async ({ page }) => {
  test.setTimeout(90_000);
  await signIn(page, member);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings\/fields$/);
  const recordTypes = page.getByRole("navigation", { name: "Record types" });
  await recordTypes.getByRole("link", { name: "Companies" }).click();
  await expect(page).toHaveURL(/entity=company/);

  await page.getByRole("button", { name: "Add field" }).click();
  let dialog = page.getByRole("dialog", { name: "Add a field: Companies" });
  await dialog.getByLabel("Name").fill(`Branża ${t}`);
  await choose(dialog.getByLabel("Type"), "select");
  for (const [i, label] of ["IT", "Produkcja", "Handel"].entries()) {
    await dialog.getByRole("button", { name: "Add option" }).click();
    await expect(dialog.getByLabel(`Option ${i + 1}`, { exact: true })).toBeFocused();
    await page.keyboard.type(label);
  }
  await dialog.getByLabel("AI may fill this").check();
  await dialog.getByLabel("Hint for the AI").fill("Sektor klienta");
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(toast(page, `Field Branża ${t} added.`)).toBeVisible();
  const branza = sql(`select id from custom_field where label = 'Branża ${t}';`).trim();
  expect(sql(`select entity, type, ai_fill, ai_hint, jsonb_array_length(options) from custom_field where id = '${branza}';`).trim()).toBe("company|select|t|Sektor klienta|3");

  await page.getByRole("button", { name: "Add field" }).click();
  dialog = page.getByRole("dialog", { name: "Add a field: Companies" });
  await dialog.getByLabel("Name").fill(`Rozmiar ${t}`);
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(toast(page, `Field Rozmiar ${t} added.`)).toBeVisible();
  const order = () => fieldsPanel(page).getByRole("listitem").filter({ hasText: t }).allInnerTexts();
  await expect.poll(async () => (await order()).map((s) => s.split("\n")[0])).toEqual([`Branża ${t}`, `Rozmiar ${t}`]);
  await page.getByRole("button", { name: `Move up: Rozmiar ${t}` }).click();
  await expect.poll(async () => (await order()).map((s) => s.split("\n")[0])).toEqual([`Rozmiar ${t}`, `Branża ${t}`]);

  // Rename and reorder options; the type is shown but fixed.
  await page.getByRole("button", { name: `Edit Branża ${t}` }).click();
  dialog = page.getByRole("dialog", { name: `Edit Branża ${t}` });
  await expect(dialog.getByLabel("Type")).toBeDisabled();
  await expect(dialog.getByText("Type cannot be changed.")).toBeVisible();
  await dialog.getByLabel("Option 3", { exact: true }).fill("Handel detaliczny");
  await dialog.getByRole("button", { name: "Move option up: Handel detaliczny" }).click();
  await dialog.getByRole("button", { name: "Save field" }).click();
  await expect(toast(page, `Field Branża ${t} saved.`)).toBeVisible();
  expect(sql(`select string_agg(o->>'label', ',') from custom_field, jsonb_array_elements(options) o where id = '${branza}';`).trim()).toBe("IT,Handel detaliczny,Produkcja");

  // The same label in another case: refused.
  await page.getByRole("button", { name: "Add field" }).click();
  dialog = page.getByRole("dialog", { name: "Add a field: Companies" });
  await dialog.getByLabel("Name").fill(`BRANŻA ${t}`);
  await dialog.getByRole("button", { name: "Add field" }).click();
  await expect(dialog.getByText("A field with this name already exists.")).toBeVisible();
  await expect(dialog.getByLabel("Name")).toBeFocused();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  // 15 AI-fillable fields on deals already: the 16th is refused.
  sql(`insert into custom_field (entity, label, type, position, ai_fill) select 'deal', 'Zz ${t} ' || n, 'text', 2000 + n, true from generate_series(1, 15 - (select count(*) from custom_field where entity = 'deal' and ai_fill and archived_at is null)) n;`);
  try {
    await recordTypes.getByRole("link", { name: "Deals" }).click();
    await expect(page).toHaveURL(/entity=deal/);
    await page.getByRole("button", { name: "Add field" }).click();
    dialog = page.getByRole("dialog", { name: "Add a field: Deals" });
    await dialog.getByLabel("Name").fill(`Zz16 ${t}`);
    await dialog.getByLabel("AI may fill this").check();
    await dialog.getByRole("button", { name: "Add field" }).click();
    await expect(dialog.getByText("At most 15 fields per record type can be filled by AI.")).toBeVisible();
  } finally {
    sql(`delete from custom_field where entity = 'deal' and label like 'Zz%${t}%';`);
  }
});

test("fill every type on a company form: an invalid address shows its error and takes focus; values show formatted on the page; a cleared value disappears", async ({ page }) => {
  test.setTimeout(90_000);
  const f = {
    text: seed("company", `Notatka ${t}`, "text"),
    number: seed("company", `Pracownicy ${t}`, "number"),
    money: seed("company", `Budżet roczny ${t}`, "money"),
    date: seed("company", `Klient od ${t}`, "date"),
    select: seed("company", `Segment ${t}`, "select", { options: ["Mały", "Duży"] }),
    multi: seed("company", `Kanały ${t}`, "multi_select", { options: ["Mail", "Targi", "Polecenie"] }),
    url: seed("company", `LinkedIn ${t}`, "url"),
    email: seed("company", `Faktury ${t}`, "email"),
    phone: seed("company", `Recepcja ${t}`, "phone"),
    checkbox: seed("company", `VIP ${t}`, "checkbox"),
  };
  await signIn(page, member);
  await page.goto("/companies/new");
  await page.getByLabel("Name").fill(`Formy ${t}`);
  await page.getByLabel(`Notatka ${t}`).fill("Stały klient");
  await page.getByLabel(`Pracownicy ${t}`).fill("120");
  await page.getByLabel(`Budżet roczny ${t}`, { exact: true }).fill("12 500,50");
  await choose(page.getByLabel(`Budżet roczny ${t}: currency`), "EUR");
  await page.getByLabel(`Klient od ${t}`).fill("2026-12-18");
  await choose(page.getByLabel(`Segment ${t}`), "Duży");
  const channels = page.getByRole("group", { name: `Kanały ${t}` });
  await channels.getByLabel("Mail").check();
  await channels.getByLabel("Polecenie").check();
  await page.getByLabel(`LinkedIn ${t}`).fill("javascript:alert(1)");
  await page.getByLabel(`Faktury ${t}`).fill("faktury@formy.example");
  await page.getByLabel(`Recepcja ${t}`).fill("+48 600 100 200");
  await page.getByLabel(`VIP ${t}`).check();
  await page.getByRole("button", { name: "Add company" }).click();
  const url = page.getByLabel(`LinkedIn ${t}`);
  await expect(page.getByText("Enter a web address such as acme.pl or https://acme.pl.")).toBeVisible();
  await expect(url).toBeFocused();
  await expect(url).toHaveAttribute("aria-invalid", "true");
  expect(sql(`select count(*) from company where name = 'Formy ${t}';`).trim()).toBe("0");

  await url.fill("linkedin.com/company/formy");
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Formy ${t}` })).toBeVisible();
  const id = page.url().split("/").pop()!;
  expect(stored("company", id)).toEqual({
    [f.text]: "Stały klient",
    [f.number]: 120,
    [f.money]: { minor: 1250050, currency: "EUR" },
    [f.date]: "2026-12-18",
    [f.select]: optionId(f.select, "Duży"),
    [f.multi]: [optionId(f.multi, "Mail"), optionId(f.multi, "Polecenie")],
    [f.url]: "https://linkedin.com/company/formy",
    [f.email]: "faktury@formy.example",
    [f.phone]: "+48 600 100 200",
    [f.checkbox]: true,
  });
  const details = page.getByRole("region", { name: "Details" });
  const value = (label: string) => details.locator("dl > div").filter({ has: page.getByRole("term").filter({ hasText: label }) }).getByRole("definition");
  await expect(value(`Budżet roczny ${t}`)).toContainText("€12,500.50");
  await expect(value(`Klient od ${t}`)).toContainText("Dec 18, 2026");
  await expect(value(`Segment ${t}`)).toContainText("Duży");
  await expect(value(`Kanały ${t}`)).toContainText("Mail and Polecenie");
  // 016: a checkbox field is its own inline control.
  await expect(value(`VIP ${t}`).getByRole("checkbox")).toBeChecked();
  await expect(value(`LinkedIn ${t}`).getByRole("link")).toHaveAttribute("href", "https://linkedin.com/company/formy");
  await expect(value(`Recepcja ${t}`).getByRole("link")).toHaveAttribute("href", "tel:+48600100200");

  // Cleared on the edit form: empty on the page (016: "Add…") and gone from the record.
  await page.getByRole("link", { name: "Edit company" }).click();
  await expect(page.getByLabel(`Budżet roczny ${t}`, { exact: true })).toHaveValue("12500.50");
  await choose(page.getByLabel(`Segment ${t}`), "");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Formy ${t}` })).toBeVisible();
  await expect(value(`Segment ${t}`)).toHaveText("Add…");
  expect(stored("company", id)).not.toHaveProperty(f.select);

  // People, deals and tasks carry theirs too.
  seed("person", `Hobby ${t}`, "text");
  seed("deal", `Źródło ${t}`, "select", { options: ["Targi", "Polecenie"] });
  seed("task", `Priorytet ${t}`, "checkbox");
  await page.goto("/people/new");
  await page.getByLabel("First name").fill(`Ola ${t}`);
  await page.getByLabel(`Hobby ${t}`).fill("Żeglarstwo");
  await page.getByRole("button", { name: "Add person" }).click();
  await expect(page.getByRole("region", { name: "Details" }).getByText("Żeglarstwo")).toBeVisible();
  await page.goto("/deals/new");
  await page.getByLabel("Title").fill(`Szansa ${t}`);
  await choose(page.getByLabel(`Źródło ${t}`), "Targi");
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(page.getByRole("region", { name: "Details" }).getByText("Targi")).toBeVisible();
  await page.goto("/tasks");
  await page.getByLabel("Task", { exact: true }).fill(`Zadanie ${t}`);
  await page.getByLabel(`Priorytet ${t}`).check();
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(toast(page, "Task added")).toBeVisible();
  const taskId = sql(`select id from task where title = 'Zadanie ${t}';`).trim();
  await page.goto(`/tasks/${taskId}`);
  await expect(page.getByLabel(`Priorytet ${t}`)).toBeChecked();
});

test("archive hides a field and keeps its value, restore brings it back, delete permanently with the typed label removes it", async ({ page }) => {
  test.setTimeout(90_000);
  const field = seed("company", `Archiwum ${t}`, "text");
  const companyId = sql(`insert into company (name, custom) values ('Arch ${t}', '{"${field}": "Wartość ${t}"}') returning id;`).trim();
  await signIn(page, member);
  await page.goto(`/companies/${companyId}`);
  await expect(page.getByText(`Wartość ${t}`)).toBeVisible();

  await page.goto("/settings/fields?entity=company");
  await page.getByRole("button", { name: `Archive Archiwum ${t}` }).click();
  await expect(toast(page, `Archiwum ${t} archived. Its values are kept.`)).toBeVisible();
  const archived = page.getByRole("region", { name: /^Archived/ });
  await expect(archived.getByRole("listitem").filter({ hasText: `Archiwum ${t}` })).toContainText("1 record has a value");
  await page.goto(`/companies/${companyId}`);
  await expect(page.getByText(`Wartość ${t}`)).toHaveCount(0);
  await page.goto(`/companies/${companyId}/edit`);
  await expect(page.getByLabel(`Archiwum ${t}`)).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Arch ${t}` })).toBeVisible();
  expect(stored("company", companyId)).toEqual({ [field]: `Wartość ${t}` });

  await page.goto("/settings/fields?entity=company");
  await page.getByRole("button", { name: `Restore Archiwum ${t}` }).click();
  await expect(toast(page, `Archiwum ${t} restored.`)).toBeVisible();
  await page.goto(`/companies/${companyId}`);
  await expect(page.getByText(`Wartość ${t}`)).toBeVisible();

  await page.goto("/settings/fields?entity=company");
  await page.getByRole("button", { name: `Archive Archiwum ${t}` }).click();
  await expect(toast(page, `Archiwum ${t} archived. Its values are kept.`)).toBeVisible();
  await page.getByRole("button", { name: `Delete permanently: Archiwum ${t}` }).click();
  const dialog = page.getByRole("alertdialog", { name: `Delete Archiwum ${t} permanently?` });
  await expect(dialog).toContainText("1 record loses its value.");
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(`Type Archiwum ${t} to confirm`).fill(`Archiwum ${t}`);
  await confirm.click();
  await expect(toast(page, `Archiwum ${t} deleted permanently.`)).toBeVisible();
  expect(stored("company", companyId)).toEqual({});
  expect(sql(`select count(*) from custom_field where id = '${field}';`).trim()).toBe("0");
});

test("Settings → Fields and a form with every type pass axe, light and dark", async ({ browser }) => {
  test.setTimeout(90_000);
  const companyId = sql(`insert into company (name) values ('Axe ${t}') returning id;`).trim();
  sql(`update custom_field set archived_at = now() where label = 'Rozmiar ${t}';`);
  for (const colorScheme of ["light", "dark"] as const) {
    const page = await newUserPage(browser, { colorScheme });
    await signIn(page, member);
    for (const path of ["/settings/fields?entity=company", `/companies/${companyId}/edit`]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      const violations = await wcagViolations(page);
      expect(violations, `${path} ${colorScheme}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
    }
    await page.goto("/settings/fields?entity=company");
    await page.getByRole("button", { name: `Edit Branża ${t}` }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    const violations = await wcagViolations(page);
    expect(violations, `field dialog ${colorScheme}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
    await page.context().close();
  }
});

test("a voice note proposes an AI-fillable value; unticked it stays empty, confirmed it is written and on the timeline", async ({ page }) => {
  test.setTimeout(120_000);
  // Only this test's AI-fillable fields on companies: the fake model fills the one described "Branża…".
  sql(`update custom_field set archived_at = now() where entity = 'company' and label like '%${t}%';`);
  const branza = seed("company", `Branża głos ${t}`, "select", { options: ["IT", "Produkcja"], ai: true });
  seed("company", `Wielkość ${t}`, "select", { options: ["Mała", "Duża"], ai: true });
  const companyId = sql(`insert into company (name) values ('Acme ${t}') returning id;`).trim();
  await signIn(page, member);
  await page.goto("/integrations");
  for (const [name, key, done] of [
    ["ElevenLabs", "xi-e2e-fields-key-0000wxyz", "ElevenLabs connected."],
    ["OpenRouter", "sk-or-v1-e2e-fields-key-0000abcd", "OpenRouter connected."],
  ]) {
    const card = page.getByRole("group", { name, exact: true });
    await openSaved(card);
    await card.getByLabel(/API key/).fill(key);
    await fillOwnPassword(page, card);
    await card.getByRole("button", { name: /^Check and (save|replace)$/ }).click();
    await expect(toast(page, done)).toBeVisible();
  }
  sql(
    `insert into app_setting (name, value) values ('ai_functions', '${JSON.stringify({ llm: { provider: "openrouter", model: "google/gemini-3.8-flash" }, stt: { provider: "elevenlabs", model: "scribe_v3_branza" }, tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" } })}') on conflict (name) do update set value = excluded.value;`,
  );
  await page.goto(`/companies/${companyId}`);
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await page.waitForTimeout(1_500);
  await page.getByRole("button", { name: "Stop and save" }).click();

  const panel = page.getByRole("region", { name: "Proposed changes" });
  await expect(panel).toBeVisible({ timeout: 45_000 });
  const update = panel.locator('[data-proposal="update_company"]');
  await expect(update.getByLabel(`Branża głos ${t}`)).toHaveText("Produkcja");
  await expect(update.getByText("Now: empty")).toBeVisible();
  // The other field's answer is no option: dropped, never added.
  await expect(update.getByText(`Not understood, left empty: Wielkość ${t}`)).toBeVisible();

  await panel.getByRole("checkbox", { name: /^Include: Update company/ }).uncheck();
  await panel.getByRole("button", { name: "Confirm 1 change" }).click();
  await expect(toast(page, "1 change saved")).toBeVisible();
  expect(stored("company", companyId)).toEqual({});
  await toast(page, "1 change saved").getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Changes undone")).toBeVisible();

  await page.getByRole("region", { name: "Proposed changes" }).getByRole("button", { name: "Confirm 2 changes" }).click();
  await expect(toast(page, "2 changes saved")).toBeVisible();
  expect(stored("company", companyId)).toEqual({ [branza]: optionId(branza, "Produkcja") });
  expect(sql(`select count(*) from voice_change where record_id = '${companyId}' and field = 'cf:${branza}';`).trim()).toBe("1");
  await expect(page.getByText(`Branża głos ${t}: — → Produkcja`)).toBeVisible();
  await expect(page.getByRole("region", { name: "Details" }).getByText("Produkcja")).toBeVisible();
});
