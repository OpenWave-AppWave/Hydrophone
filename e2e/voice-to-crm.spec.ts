import type { Page } from "@playwright/test";
import { choose, createMember, expect, FAKE_AI, signIn, sql, tag, test, toast, fillOwnPassword, openSaved } from "./fixtures";

// Runs in the "voice-crm" project (playwright.config.ts): after the voice notes spec, with Chromium's fake microphone,
// because it changes the instance-wide speech and AI settings. The fake STT model id picks the transcript and the fake
// LLM scripts the proposals from it (e2e/fake-ai/server.mjs).
test.describe.configure({ mode: "serial" });

const LLM = { provider: "openrouter", model: "google/gemini-3.8-flash" };
const useTranscript = (name: "acme" | "kowalski" | "nic" | "garbage" | "cutoff") =>
  sql(
    `insert into app_setting (name, value) values ('ai_functions', '${JSON.stringify({ llm: LLM, stt: { provider: "elevenlabs", model: `scribe_v3_${name}` }, tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" } })}') on conflict (name) do update set value = excluded.value;`,
  );
const memberId = (email: string) => `(select id from "user" where email = '${email}')`;

async function connect(page: Page) {
  await page.goto("/integrations");
  for (const [name, key, done] of [
    ["ElevenLabs", "xi-e2e-crm-key-0000wxyz", "ElevenLabs connected."],
    ["OpenRouter", "sk-or-v1-e2e-crm-key-0000abcd", "OpenRouter connected."],
  ]) {
    const card = page.getByRole("group", { name, exact: true });
    await openSaved(card);
    await card.getByLabel(/API key/).fill(key);
    await fillOwnPassword(page, card);
    await card.getByRole("button", { name: /^Check and (save|replace)$/ }).click();
    await expect(toast(page, done)).toBeVisible();
  }
}

async function record(page: Page) {
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop and save" })).toBeFocused();
  await page.waitForTimeout(1_500);
  await page.getByRole("button", { name: "Stop and save" }).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
}

const panel = (page: Page) => page.getByRole("region", { name: "Proposed changes" });
/** The voice note the member just recorded, on whatever list shows it. */
const recorded = (page: Page, email: string) => {
  const id = sql(`select n.id from note n join "user" u on u.id = n.author_id where u.email = '${email}' and n.kind = 'voice';`).trim();
  return page.getByRole("listitem").filter({ has: page.locator(`audio[src="/api/voice-notes/${id}/audio"]`) });
};

test.afterAll(() => {
  sql("delete from app_setting where name = 'ai_functions';");
});

test("a note on a company page proposes a deal, a task and a note; the member unticks, edits, confirms and can undo", async ({ page }) => {
  test.setTimeout(120_000);
  const t = tag();
  const companyId = sql(`insert into company (name) values ('Acme ${t}') returning id;`).trim();
  const personId = sql(`insert into person (first_name, last_name, company_id) values ('Łukasz', 'Nowak${t}', '${companyId}') returning id;`).trim();
  const member = createMember("voicecrm");
  await signIn(page, member);
  await connect(page);
  useTranscript("acme");
  await page.goto(`/companies/${companyId}`);
  await record(page);

  const proposals = panel(page);
  await expect(proposals).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Rozmawiałem z Łukaszem Nowakiem z Acme, chcą ofertę na 24 tysiące, wyślę do piątku.")).toBeVisible();
  const deal = proposals.locator('[data-proposal="create_deal"]');
  const task = proposals.locator('[data-proposal="create_task"]');
  const note = proposals.locator('[data-proposal="add_note"]');
  await expect(deal.getByLabel("Title")).toHaveValue("Oferta dla Acme");
  await expect(deal.getByLabel("Amount")).toHaveValue("24000");
  await expect(deal.getByLabel("Stage")).toHaveText("Oferta");
  await expect(deal.getByLabel("Company")).toHaveAttribute("data-value", companyId);
  await expect(deal.getByLabel("Contact person")).toHaveAttribute("data-value", personId);
  await expect(deal.getByLabel("Contact person")).toHaveValue(`Łukasz Nowak${t}`);
  // "do piątku": a Friday, resolved and shown as a date.
  const due = await task.getByLabel("Due date").inputValue(); // shown as "6 Mar 2027"
  expect(new Date(`${due} 12:00 UTC`).getUTCDay()).toBe(5);
  await expect(note.getByLabel("About")).toHaveAttribute("data-value", `person:${personId}`);
  // The pickers search on the server as you type (no record lists in the page): "None", then the contact again by keyboard.
  const contact = deal.getByRole("combobox", { name: "Contact person" });
  await contact.fill("N");
  await expect(deal.getByRole("status").filter({ hasText: "Type at least 2 characters to search." })).toHaveCount(1);
  await page.getByRole("listbox", { name: "Contact person" }).getByRole("option", { name: "None" }).click();
  await expect(contact).toHaveAttribute("data-value", "");
  await contact.fill(`nowak${t}`);
  await expect(page.getByRole("listbox", { name: "Contact person" }).getByRole("option", { name: `Łukasz Nowak${t}` })).toBeVisible();
  await expect(page.getByRole("listbox", { name: "Contact person" }).getByRole("option")).toHaveCount(2);
  await contact.press("ArrowDown");
  await contact.press("ArrowDown");
  await contact.press("Enter");
  await expect(contact).toHaveAttribute("data-value", personId);
  await expect(contact).toHaveValue(`Łukasz Nowak${t}`);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  // Nothing written yet.
  expect(sql(`select count(*) from deal where company_id = '${companyId}';`).trim()).toBe("0");

  await proposals.getByRole("checkbox", { name: "Include: New task Wyślij ofertę" }).uncheck();
  await expect(task.getByLabel("Due date")).toHaveCount(0);
  await deal.getByLabel("Amount").fill("25 000");
  await proposals.getByRole("button", { name: "Confirm 2 changes" }).click();
  await expect(toast(page, "2 changes saved")).toBeVisible();
  expect(
    sql(`select d.title, d.amount_minor, p.name || ' / ' || s.name, d.person_id, d.owner_id = ${memberId(member.email)} from deal d join pipeline_stage s on s.id = d.stage_id join pipeline p on p.id = d.pipeline_id where d.company_id = '${companyId}';`).trim(),
  ).toBe(`Oferta dla Acme|2500000|Sprzedaż / Oferta|${personId}|t`);
  expect(sql(`select count(*) from task where company_id = '${companyId}' or title = 'Wyślij ofertę' and created_by_id = ${memberId(member.email)};`).trim()).toBe("0");

  // Undo within the toast's 8 s: the deal and the note are gone, the proposals are back.
  await toast(page, "2 changes saved").getByRole("button", { name: "Undo" }).click();
  await expect(toast(page, "Changes undone")).toBeVisible();
  expect(sql(`select count(*) from deal where company_id = '${companyId}';`).trim()).toBe("0");
  expect(sql(`select count(*) from note where person_id = '${personId}';`).trim()).toBe("0");
  await expect(panel(page)).toBeVisible();

  await panel(page).getByRole("checkbox", { name: "Include: New task Wyślij ofertę" }).uncheck();
  await panel(page).getByRole("button", { name: "Confirm 2 changes" }).click();
  await expect(toast(page, "2 changes saved")).toBeVisible();
  const dealId = sql(`select id from deal where company_id = '${companyId}';`).trim();
  // The voice note lists what it changed, with links.
  const voiceNote = page.getByRole("listitem").filter({ has: page.locator("audio") });
  await expect(voiceNote.getByText("Changed by this note")).toBeVisible();
  await expect(voiceNote.getByRole("link", { name: "Oferta dla Acme" })).toHaveAttribute("href", `/deals/${dealId}`);
  await voiceNote.getByRole("link", { name: "Oferta dla Acme" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Oferta dla Acme" })).toBeVisible();
  await expect(page.getByText("Created by voice note")).toBeVisible();
  await page.goto(`/people/${personId}`);
  const summary = page.getByRole("listitem").filter({ hasText: "Acme chce ofertę na 24 000 zł; wyślę ją do piątku." });
  await expect(summary.getByText("from voice note")).toBeVisible();
  await expect(summary.getByText(member.name)).toBeVisible();
});

test("an ambiguous name asks which record is meant before anything is written", async ({ page }) => {
  test.setTimeout(90_000);
  // Earlier runs' namesakes would crowd the 50 records sent with the transcript.
  sql("delete from person where last_name like 'Kowalski-e2e-%';");
  const t = tag();
  const [jan, anna] = sql(`insert into person (first_name, last_name) values ('Jan', 'Kowalski-e2e-${t}'), ('Anna', 'Kowalski-e2e-${t}') returning id;`).trim().split("\n");
  const member = createMember("voicecrmpick");
  await signIn(page, member);
  await connect(page);
  useTranscript("kowalski");
  await page.goto("/");
  await record(page);
  await page.goto("/voice");
  const proposals = recorded(page, member.email).getByRole("region", { name: "Proposed changes" });
  await expect(proposals).toBeVisible({ timeout: 45_000 });
  const about = proposals.getByLabel("About");
  await expect(about).toHaveText("Choose…");
  await about.click();
  expect((await page.getByRole("listbox").getByRole("option").allTextContents()).sort()).toEqual([`Anna Kowalski-e2e-${t}`, "Choose…", `Jan Kowalski-e2e-${t}`]);
  await page.keyboard.press("Escape");
  await proposals.getByRole("button", { name: "Confirm 1 change" }).click();
  await expect(toast(page, "Correct the marked fields, then confirm again.")).toBeVisible();
  await expect(proposals.getByText("Choose one of the options.")).toBeVisible();
  expect(sql(`select count(*) from note where person_id in ('${jan}', '${anna}');`).trim()).toBe("0");

  await choose(about, `Anna Kowalski-e2e-${t}`);
  await proposals.getByRole("button", { name: "Confirm 1 change" }).click();
  await expect(toast(page, "1 change saved")).toBeVisible();
  // The summary and the voice note itself are on Anna's timeline now.
  expect(sql(`select count(*) from note where person_id = '${anna}';`).trim()).toBe("2");
  expect(sql(`select count(*) from note where person_id = '${jan}';`).trim()).toBe("0");
});

test("a failed extraction shows why; the note can still be assigned by hand", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Ręczna', 'Osoba${tag()}') returning id;`).trim();
  const name = sql(`select first_name || ' ' || last_name from person where id = '${personId}';`).trim();
  const member = createMember("voicecrmfail");
  await signIn(page, member);
  await connect(page);
  useTranscript("garbage");
  await page.goto("/");
  await record(page);
  await page.goto("/voice");
  const item = recorded(page, member.email);
  await expect(item.getByText("Ten tekst psuje model: broken.")).toBeVisible({ timeout: 45_000 });
  await expect(item.getByText("No changes suggested: the model did not answer in the expected format (invalid_output).")).toBeVisible({ timeout: 45_000 });
  await expect(item.getByRole("button", { name: "Suggest again" })).toBeVisible();
  await item.getByRole("button", { name: "Assign to a person, company or deal" }).click();
  await item.getByRole("combobox", { name: "Record", exact: true }).fill(name.split(" ")[1]);
  await page.getByRole("listbox", { name: "Record" }).getByRole("option", { name }).click();
  await item.getByRole("button", { name: "Assign" }).click();
  await expect(toast(page, `Moved to ${name}`)).toBeVisible();
  expect(sql(`select count(*) from note where person_id = '${personId}' and kind = 'voice';`).trim()).toBe("1");
});

test("an answer cut off at the token limit fails at once, without a second request", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Długa', 'Notatka${tag()}') returning id;`).trim();
  await signIn(page, createMember("voicecrmcut"));
  await connect(page);
  useTranscript("cutoff");
  // Only this note's requests: other specs' background jobs (012 analysis) also call the fake chat meanwhile.
  const chats = async () =>
    ((await (await page.request.get(`${FAKE_AI}/__log`)).json()) as { path: string; body: unknown }[]).filter(
      (c) => c.path.endsWith("/chat/completions") && JSON.stringify(c.body).includes("cutoff."),
    ).length;
  await page.goto(`/people/${personId}`);
  const before = await chats();
  await record(page);
  await expect(page.getByText("No changes suggested: the model did not answer in the expected format (invalid_output).")).toBeVisible({ timeout: 45_000 });
  expect(await chats()).toBe(before + 1);
});

test("nothing actionable proposes only a note, which can be dismissed", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Cisza', 'Spokój${tag()}') returning id;`).trim();
  await signIn(page, createMember("voicecrmnic"));
  await connect(page);
  useTranscript("nic");
  await page.goto(`/people/${personId}`);
  await record(page);
  const proposals = panel(page);
  await expect(proposals).toBeVisible({ timeout: 45_000 });
  await expect(proposals.getByRole("listitem")).toHaveCount(1);
  await expect(proposals.locator('[data-proposal="add_note"]').getByLabel("Note", { exact: true })).toHaveValue("Krótka rozmowa kontrolna.");
  await proposals.getByRole("button", { name: "Dismiss" }).click();
  await expect(toast(page, "Proposals dismissed")).toBeVisible();
  await expect(page.getByText("Proposals dismissed.")).toBeVisible();
  expect(sql(`select count(*) from note where person_id = '${personId}' and kind = 'note';`).trim()).toBe("0");
});
