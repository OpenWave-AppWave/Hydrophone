import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, pipelineId, signIn, sql, stageId, tag, test, toast } from "./fixtures";

// 008: pipelines and stages. Names are unique per run; "Sprzedaż" is never reordered or archived (other specs use it).
const card = (page: Page, title: string) => page.getByRole("listitem").filter({ has: page.getByRole("link", { name: title, exact: true }) });
const column = (page: Page, stage: string) => page.getByRole("region", { name: new RegExp(`^${stage}`) });
const columns = (page: Page) => page.locator("[data-stage] h2 > [data-stage-name]");
const dealOf = (title: string) => sql(`select id from deal where title = '${title}';`).trim();
const stageOfDeal = (id: string) => sql(`select p.name || ' / ' || s.name from deal d join pipeline_stage s on s.id = d.stage_id join pipeline p on p.id = d.pipeline_id where d.id = '${id}';`).trim();

/** Opens a name dialog, submits `name` and, unless a refusal is expected, waits until the dialog has closed. */
async function nameDialog(page: Page, open: string, title: string, name: string, submit: string, saved = true) {
  await page.getByRole("button", { name: open, exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: title });
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: submit }).click();
  if (saved) await expect(dialog).toBeHidden();
  return dialog;
}

test("pipelines from Settings to the board: stages, a pipeline move in the edit form, deleting a busy stage, archiving", async ({ page }) => {
  test.setTimeout(120_000);
  const member = createMember("pipelines");
  await signIn(page, member);
  const t = tag();
  const name = `Partnerzy ${t}`;

  // 1. Settings → Pipelines: a new pipeline starts with an open, a won and a lost stage (names in the member's language).
  await page.goto("/settings/pipelines");
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Pipelines" })).toHaveAttribute("aria-current", "page");
  await nameDialog(page, "Add pipeline", "Add a pipeline", name, "Add pipeline");
  await expect(toast(page, `${name} added`)).toBeVisible();
  await nameDialog(page, "Add pipeline", "Add a pipeline", name.toUpperCase(), "Add pipeline", false);
  await expect(page.getByRole("alertdialog").getByText("This name is already used.")).toBeVisible();
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("link", { name: `Stages of ${name}` }).click();
  const id = pipelineId(name);
  await expect(page).toHaveURL(`/settings/pipelines/${id}`);
  const stages = page.getByRole("region", { name: `Stages of ${name}` }).getByRole("listitem");
  await expect(stages).toHaveText([/^New/, /^Won/, /^Lost/]);

  await nameDialog(page, "Rename New", "Rename New", "Nowy", "Save");
  await expect(toast(page, "Renamed to Nowy")).toBeVisible();
  await nameDialog(page, "Add stage", `Add a stage to ${name}`, "Demo", "Add stage");
  await expect(toast(page, "Demo added")).toBeVisible();
  await nameDialog(page, "Add stage", `Add a stage to ${name}`, "Umowa", "Add stage");
  await expect(toast(page, "Umowa added")).toBeVisible();
  await page.getByRole("button", { name: "Move up: Umowa" }).click();
  await expect(stages).toHaveText([/^Nowy/, /^Umowa/, /^Demo/, /^Won/, /^Lost/]);
  const duplicate = await nameDialog(page, "Add stage", `Add a stage to ${name}`, "DEMO", "Add stage", false);
  await expect(duplicate.getByText("This name is already used.")).toBeVisible();
  await duplicate.getByRole("button", { name: "Cancel" }).click();
  // Won and lost stages can be renamed, never deleted or moved.
  await expect(page.getByRole("button", { name: "Rename Won" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete Won" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Delete Lost" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Move up: Won" })).toHaveCount(0);

  // 2. The board: the switcher puts the pipeline in the URL; its columns in the set order; a deal started there.
  await page.goto("/deals");
  await page.getByRole("navigation", { name: "Pipeline" }).getByRole("link", { name }).click();
  await expect(page).toHaveURL(`/deals?pipeline=${id}`);
  await expect(columns(page)).toHaveText(["Nowy", "Umowa", "Demo", "Won", "Lost"]);
  await page.getByRole("link", { name: "Add deal" }).click();
  await expect(page).toHaveURL(`/deals/new?pipeline=${id}`);
  await expect(page.getByRole("combobox", { name: "Pipeline" })).toHaveValue(id);
  await expect(page.getByRole("combobox", { name: "Stage" })).toHaveValue(stageId("Nowy", name));
  const first = `Partner deal ${t}`;
  await page.getByLabel("Title").fill(first);
  await page.getByRole("button", { name: "Add deal" }).click();
  await expect(page.getByRole("heading", { level: 1, name: first })).toBeVisible();
  await expect(page.getByText(`${name} · Nowy`)).toBeVisible();
  await page.goto(`/deals?pipeline=${id}`);
  await card(page, first).getByLabel(`Stage of ${first}`).selectOption("Demo");
  await expect(toast(page, `${first} moved to Demo`)).toBeVisible();
  await toast(page, `${first} moved to Demo`).getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, `${first} moved back to Nowy`)).toBeVisible();
  await expect(column(page, "Nowy").getByRole("link", { name: first })).toBeVisible();
  await card(page, first).getByLabel(`Stage of ${first}`).selectOption("Demo");
  await expect(column(page, "Demo").getByRole("link", { name: first })).toBeVisible();

  // 3. The edit form moves a "Sprzedaż" deal into the new pipeline; another pipeline needs a stage.
  const second = `Sales deal ${t}`;
  const offer = stageId("Oferta");
  const secondId = sql(`insert into deal (title, pipeline_id, stage_id, owner_id) values ('${second}', '${pipelineId()}', '${offer}', (select id from "user" where email = '${member.email}')) returning id;`).trim();
  sql(`insert into deal_stage_change (deal_id, to_stage_id) values ('${secondId}', '${offer}');`);
  await page.goto(`/deals/${secondId}/edit`);
  const stageSelect = page.getByRole("combobox", { name: "Stage" });
  await page.getByRole("combobox", { name: "Pipeline" }).selectOption({ label: name });
  await expect(stageSelect).toHaveValue("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Choose a stage.")).toBeVisible();
  await expect(stageSelect).toHaveAttribute("aria-invalid", "true");
  await expect(page).toHaveURL(/\/edit$/);
  await stageSelect.selectOption("Demo");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(toast(page, "Changes saved")).toBeVisible();
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByText(`Sprzedaż · Oferta → ${name} · Demo`)).toBeVisible();
  await expect(timeline).toContainText(member.name);

  // 4. Deleting the busy "Demo" moves both deals to the chosen stage, each with history; the name stays readable there.
  await page.goto(`/settings/pipelines/${id}`);
  await page.getByRole("button", { name: "Delete Demo" }).click();
  const remove = page.getByRole("alertdialog", { name: "Delete Demo?" });
  await expect(remove).toContainText("2 deals are in Demo. Move them to:");
  await expect(remove.getByRole("button", { name: "Delete stage" })).toBeDisabled();
  await remove.getByLabel("Move to").selectOption("Umowa");
  await remove.getByRole("button", { name: "Delete stage" }).click();
  await expect(toast(page, "Demo deleted")).toBeVisible();
  await expect(stages).toHaveText([/^Nowy/, /^Umowa/, /^Won/, /^Lost/]);
  expect(stageOfDeal(dealOf(first))).toBe(`${name} / Umowa`);
  expect(stageOfDeal(secondId)).toBe(`${name} / Umowa`);
  await page.goto(`/deals/${secondId}`);
  await expect(timeline.getByText("Demo (archived) → Umowa")).toBeVisible();
  await expect(timeline.getByText(`Sprzedaż · Oferta → ${name} · Demo (archived)`)).toBeVisible();
  await page.goto(`/deals?pipeline=${id}`);
  await expect(columns(page)).toHaveText(["Nowy", "Umowa", "Won", "Lost"]);
  await expect(column(page, "Umowa").getByRole("link")).toHaveCount(2);

  // 5. An empty stage nobody used goes without a question, for good.
  await page.goto(`/settings/pipelines/${id}`);
  await nameDialog(page, "Add stage", `Add a stage to ${name}`, "Pusty", "Add stage");
  await page.getByRole("button", { name: "Delete Pusty" }).click();
  const empty = page.getByRole("alertdialog", { name: "Delete Pusty?" });
  await expect(empty).toContainText("No deals are in Pusty.");
  await expect(empty.getByLabel("Move to")).toHaveCount(0);
  await empty.getByRole("button", { name: "Delete stage" }).click();
  await expect(toast(page, "Pusty deleted")).toBeVisible();
  expect(sql(`select count(*) from pipeline_stage where pipeline_id = '${id}' and name = 'Pusty';`).trim()).toBe("0");

  // 6. Archiving into "Sprzedaż": open deals to the picked stage, won ones to its won stage, still closed.
  await page.goto(`/deals?pipeline=${id}`);
  await card(page, first).getByLabel(`Stage of ${first}`).selectOption("Won");
  await expect(column(page, "Won").getByRole("link", { name: first })).toBeVisible();
  // The card moves before the server has saved the move: wait for the closing time to be stored.
  await expect.poll(() => sql(`select closed_at from deal where title = '${first}';`).trim()).not.toBe("");
  const closedAt = sql(`select closed_at from deal where title = '${first}';`).trim();
  await page.goto("/settings/pipelines");
  await page.getByRole("button", { name: `Archive ${name}` }).click();
  const archive = page.getByRole("alertdialog", { name: `Archive ${name}?` });
  await expect(archive).toContainText(`2 deals are in ${name}. Move them to:`);
  await expect(archive.getByRole("button", { name: "Archive pipeline" })).toBeDisabled();
  await archive.getByLabel("Pipeline").selectOption({ label: "Sprzedaż" });
  await archive.getByLabel("Stage for open deals").selectOption("Lead");
  await archive.getByRole("button", { name: "Archive pipeline" }).click();
  await expect(toast(page, `${name} archived`)).toBeVisible();
  await expect(page.getByRole("link", { name: `Stages of ${name}` })).toHaveCount(0);
  expect(stageOfDeal(dealOf(first))).toBe("Sprzedaż / Wygrana");
  expect(sql(`select closed_at from deal where title = '${first}';`).trim()).toBe(closedAt);
  expect(stageOfDeal(secondId)).toBe("Sprzedaż / Lead");
  expect(sql(`select archived_at is not null from pipeline where id = '${id}';`).trim()).toBe("t");
  // An archived pipeline in the URL falls back to the first one.
  await page.goto(`/deals?pipeline=${id}`);
  await expect(page.getByRole("link", { name: "Add deal" })).toHaveAttribute("href", `/deals/new?pipeline=${pipelineId()}`);
  if (sql("select count(*) from pipeline where archived_at is null;").trim() === "1") await expect(page.getByRole("navigation", { name: "Pipeline" })).toHaveCount(0);
});

test("Polish settings and dialogs; on a phone the switcher and the card stage select are tap targets", async ({ browser }) => {
  const page = await newUserPage(browser, { locale: "pl-PL", viewport: { width: 390, height: 844 } });
  await signIn(page, createMember("pipelinespl"));
  const t = tag();
  const name = `Odnowienia ${t}`;
  await page.goto("/settings/pipelines");
  await expect(page.getByRole("heading", { level: 2, name: "Lejki" })).toBeVisible();
  await nameDialog(page, "Dodaj lejek", "Dodaj lejek", name, "Dodaj lejek");
  await expect(toast(page, `Dodano: ${name}`)).toBeVisible();
  await page.getByRole("link", { name: `Etapy: ${name}` }).click();
  // New pipelines take their first stages' names from the member's language.
  await expect(page.getByRole("region", { name: `Etapy: ${name}` }).getByRole("listitem")).toHaveText([/^Nowy/, /^Wygrana/, /^Przegrana/]);
  await nameDialog(page, "Dodaj etap", `Dodaj etap do lejka ${name}`, "Demo", "Dodaj etap");
  await page.getByRole("button", { name: "Usuń Demo" }).click();
  const remove = page.getByRole("alertdialog", { name: "Usunąć etap Demo?" });
  await expect(remove).toContainText("W etapie Demo nie ma szans.");
  await remove.getByRole("button", { name: "Anuluj" }).click();

  const id = pipelineId(name);
  const deal = `Odnowienie ${t}`;
  const dealId = sql(`insert into deal (title, pipeline_id, stage_id) values ('${deal}', '${id}', '${stageId("Nowy", name)}') returning id;`).trim();
  await page.goto("/deals");
  const tab = page.getByRole("navigation", { name: "Lejek" }).getByRole("link", { name });
  expect((await tab.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await tab.click();
  await expect(page).toHaveURL(`/deals?pipeline=${id}`);
  const select = card(page, deal).getByLabel(`Etap: ${deal}`);
  expect((await select.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await select.selectOption("Demo");
  await expect(toast(page, `${deal} → Demo`)).toBeVisible();

  await page.goto("/settings/pipelines");
  await page.getByRole("button", { name: `Archiwizuj ${name}` }).click();
  const archive = page.getByRole("alertdialog", { name: `Zarchiwizować lejek ${name}?` });
  await expect(archive).toContainText(`W lejku ${name} jest 1 szansa. Przenieś ją do:`);
  await archive.getByLabel("Lejek").selectOption({ label: "Sprzedaż" });
  await archive.getByLabel("Etap dla otwartych szans").selectOption("Lead");
  await archive.getByRole("button", { name: "Archiwizuj lejek" }).click();
  await expect(toast(page, `Zarchiwizowano: ${name}`)).toBeVisible();
  expect(stageOfDeal(dealId)).toBe("Sprzedaż / Lead");
});
