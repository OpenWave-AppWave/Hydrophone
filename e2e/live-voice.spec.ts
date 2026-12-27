import type { Page } from "@playwright/test";
import { createMember, expect, FAKE_AI, type Member, sql, signIn, stageId, tag, test, toast, wcagViolations, fillOwnPassword, openSaved } from "./fixtures";

// Runs in the "live-voice" project (playwright.config.ts): after voice-crm, with Chromium's fake microphone (a steady
// tone), because it changes the instance-wide speech settings and the live minutes. The fake realtime sockets in
// e2e/fake-ai play the script chosen through /__live: one word per 4 audio chunks (100 ms each), then a commit.
// Path (a) = ElevenLabs directly (speech function on ElevenLabs), path (b) = the relay (speech function on OpenRouter).
test.describe.configure({ mode: "serial" });

const FAKE = FAKE_AI;
type Logged = { method: string; path: string; provider?: string; keyed: boolean; chunks?: number; keyterms?: number; body: Record<string, unknown> };
const LLM = { provider: "openrouter", model: "google/gemini-3.8-flash" };
const memberId = (email: string) => `(select id from "user" where email = '${email}')`;

/** The speech function's provider decides the live path. */
function path(which: "a" | "b") {
  const stt = which === "a" ? { provider: "elevenlabs", model: "scribe_v3" } : { provider: "openrouter", model: "elevenlabs/scribe-v2" };
  sql(`insert into app_setting (name, value) values ('ai_functions', '${JSON.stringify({ llm: LLM, stt, tts: { provider: "elevenlabs", model: "eleven_multilingual_v2", voice: "" } })}') on conflict (name) do update set value = excluded.value;`);
}
/** Live minutes per member and day, set explicitly (the spec does not depend on the T001 default). */
function minutes(value: number, allowNonZdr = false) {
  sql(`insert into app_setting (name, value) values ('live_voice', '${JSON.stringify({ minutesPerDay: value, allowNonZdr })}') on conflict (name) do update set value = excluded.value;`);
}
const script = async (page: Page, options: { script?: string; tag?: string; readyDelayMs?: number; zdr?: boolean } = {}) => expect((await page.request.post(`${FAKE}/__live`, { data: options })).ok()).toBe(true);
const fakeLog = async (page: Page) => (await (await page.request.get(`${FAKE}/__log`)).json()) as Logged[];

async function connect(page: Page, openrouter = "sk-or-v1-e2e-live-key-0000abcd") {
  await page.goto("/integrations");
  for (const [name, key, done] of [
    ["ElevenLabs", "xi-e2e-live-key-0000wxyz", "ElevenLabs connected."],
    ["OpenRouter", openrouter, "OpenRouter connected."],
  ]) {
    const card = page.getByRole("group", { name, exact: true });
    await openSaved(card);
    await card.getByLabel(/API key/).fill(key);
    await fillOwnPassword(page, card);
    await card.getByRole("button", { name: /^Check and (save|replace)$/ }).click();
    await expect(toast(page, done)).toBeVisible();
  }
}

async function member(page: Page, label: string) {
  const m = createMember(label);
  await signIn(page, m);
  await connect(page);
  return m;
}

const panel = (page: Page) => page.getByRole("region", { name: "Live transcript" });
const transcript = (page: Page) => panel(page).locator("[data-transcript]");
const polite = (page: Page) => page.locator('p[aria-live="polite"]');
const stop = (page: Page) => page.getByRole("button", { name: "Stop and save" });
async function record(page: Page) {
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(stop(page)).toBeFocused();
}
/**
 * A person page to record on. Notes recorded elsewhere land in the team-wide Voice inbox, whose a11y audit (app
 * project, running meanwhile) would then render every live note's proposals with all record pickers.
 */
const onRecord = () => `/people/${sql(`insert into person (first_name, last_name) values ('Live', 'Spot${tag()}') returning id;`).trim()}`;
const notes = (email: string) => Number(sql(`select count(*) from note where kind = 'voice' and author_id = ${memberId(email)};`).trim());

test.afterAll(async ({ request }) => {
  sql("delete from app_setting where name in ('ai_functions', 'live_voice');");
  await request.post(`${FAKE}/__live`, { data: {} });
});

test("path (a): words appear while speaking, the note is saved with the live transcript and no batch transcription", async ({ page }) => {
  test.setTimeout(90_000);
  const companyId = sql(`insert into company (name) values ('Live A ${tag()}') returning id;`).trim();
  const m = await member(page, "livea");
  path("a");
  minutes(10);
  await script(page);
  await page.goto(`/companies/${companyId}`);
  const before = (await fakeLog(page)).length;
  await record(page);
  await expect(polite(page)).toHaveText("Recording, live transcript on.");
  // The words still being recognised are muted, then become normal text.
  await expect(panel(page).locator("[data-partial]")).toHaveClass(/text-partial/);
  await expect(panel(page).locator("[data-partial]")).toHaveText(/^Dzień/);
  await expect(transcript(page)).toContainText("Dzień dobry. To jest test na żywo.", { timeout: 15_000 });
  await expect(panel(page).locator("[data-partial]")).toHaveCount(0);
  await expect(stop(page)).toBeFocused();
  await stop(page).click();
  await expect(toast(page, "Voice note saved with its transcript.")).toBeVisible({ timeout: 30_000 });

  const note = page.getByRole("listitem").filter({ has: page.locator("audio") });
  await expect(note.getByText("Dzień dobry. To jest test na żywo.")).toBeVisible();
  expect(sql(`select body, transcript_status, attempts from note where company_id = '${companyId}' and kind = 'voice';`).trim()).toBe("Dzień dobry. To jest test na żywo.|done|0");
  const calls = (await fakeLog(page)).slice(before);
  expect(calls.filter((c) => c.path === "/elevenlabs/v1/speech-to-text")).toEqual([]);
  // The token is capped to the reserved seconds; the socket uses Scribe v3 Live with VAD and the member's language.
  const token = calls.find((c) => c.path === "/elevenlabs/v1/single-use-token/realtime_scribe");
  expect(token?.body.max_session_duration_seconds).toBe(600);
  const socket = calls.find((c) => c.method === "WS" && c.provider === "elevenlabs");
  expect(socket?.body).toEqual({ model_id: "scribe_v3_live", language_code: "en", commit_strategy: "vad", audio_format: "pcm_16000", token: true });
  expect(socket?.keyterms).toBeGreaterThan(0);
  expect(sql(`select transport, outcome, charged_seconds > 0, note_id is not null from live_session where member_id = ${memberId(m.email)};`).trim()).toBe("elevenlabs|note|t|t");
});

test("one press on Stop ends the recording while words keep coming, by mouse and by keyboard", async ({ page }) => {
  test.setTimeout(120_000);
  await member(page, "livestop");
  path("a");
  minutes(10);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const by of ["mouse", "keyboard"]) {
    await script(page);
    const personId = sql(`insert into person (first_name, last_name) values ('Stop', 'Live${tag()}') returning id;`).trim();
    await page.goto(`/people/${personId}`);
    const start = page.getByRole("button", { name: "Record a voice note" });
    const box = (await start.boundingBox())!;
    const press = () => (by === "mouse" ? page.mouse.click(box.x + box.width / 2, box.y + box.height / 2) : page.keyboard.press("Enter"));
    await start.focus();
    await press();
    await expect(stop(page)).toBeFocused();
    // The moment a new phrase begins.
    await expect(transcript(page)).toContainText("Dzień dobry.", { timeout: 15_000 });
    await expect(panel(page).locator("[data-partial]")).toHaveCount(1);
    await press();
    await expect(stop(page)).toHaveCount(0);
    await expect.poll(() => sql(`select count(*) from note where person_id = '${personId}' and kind = 'voice';`).trim(), { timeout: 30_000 }).toBe("1");
  }
});

test("path (a): a dropped socket falls back to batch; the recording goes on and is transcribed (SR-009)", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Spadek', 'Live${tag()}') returning id;`).trim();
  await member(page, "livedrop");
  path("a");
  minutes(10);
  await script(page, { script: "drop" });
  await page.goto(`/people/${personId}`);
  await record(page);
  await expect(panel(page).getByText("Live preview lost, still recording. The note is transcribed after you stop.")).toBeVisible({ timeout: 15_000 });
  await expect(polite(page)).toHaveText("Live preview lost, still recording. The note is transcribed after you stop.");
  // The words received so far stay, greyed.
  await expect(transcript(page)).toHaveClass(/text-muted-foreground/);
  await expect(stop(page)).toBeVisible();
  await page.waitForTimeout(500);
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  const note = page.getByRole("listitem").filter({ has: page.locator("audio") });
  await expect(note.getByText("Dzień dobry. Test.")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("region", { name: "Proposed changes" })).toBeVisible({ timeout: 45_000 });
});

test("path (a): the session time limit stops the preview with one notice; the recording continues (FR-006)", async ({ page }) => {
  test.setTimeout(90_000);
  const m = await member(page, "livecap");
  path("a");
  minutes(10);
  await script(page, { script: "limit" });
  await page.goto(onRecord());
  await record(page);
  await expect(panel(page).getByText("Live preview limit for today reached, still recording. The note is transcribed after you stop.")).toBeVisible({ timeout: 15_000 });
  await expect(stop(page)).toBeFocused();
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  expect(notes(m.email)).toBe(1);
  expect(sql(`select outcome from live_session where member_id = ${memberId(m.email)};`).trim()).toBe("fallback");
});

test("path (b): words arrive through the relay; one keyed upstream with the live model and no keyterms", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Relay', 'Live${tag()}') returning id;`).trim();
  const m = await member(page, "liveb");
  path("b");
  minutes(10);
  await script(page);
  await page.goto(`/people/${personId}`);
  const before = (await fakeLog(page)).length;
  await record(page);
  await expect(transcript(page)).toContainText("Dzień dobry. To jest test na żywo.", { timeout: 15_000 });

  // T025: the words are in no live region; the polite region holds only the start message so far.
  expect(await transcript(page).evaluate((el) => el.closest("[aria-live]")?.getAttribute("aria-live"))).toBe("off");
  expect(await page.locator('[aria-live="polite"] [data-transcript], [aria-live="assertive"] [data-transcript], [role="status"] [data-transcript]').count()).toBe(0);
  await expect(polite(page)).toHaveText("Recording, live transcript on.");
  await expect(panel(page).locator("[data-proposal]").first()).toBeVisible({ timeout: 15_000 });
  for (const [width, scheme] of [
    [390, "light"],
    [390, "dark"],
    [1440, "light"],
    [1440, "dark"],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await expect(panel(page)).toBeVisible();
    expect(await wcagViolations(page), `${width} ${scheme}`).toEqual([]);
  }
  // Reduced motion (wcagViolations turned it on): the orb is hidden, the level bar shows the level, nothing runs.
  await expect(panel(page).locator(".voice-orb")).toBeHidden();
  await expect(panel(page).locator(".voice-level")).toBeVisible();
  expect(await panel(page).evaluate((el) => el.getAnimations({ subtree: true }).filter((a) => a.playState === "running").map((a) => `${(a as CSSAnimation).animationName ?? (a as CSSTransition).transitionProperty} ${(a.effect as KeyframeEffect).target?.className} ${JSON.stringify(a.effect?.getComputedTiming())}`))).toEqual([]);
  await page.emulateMedia({ reducedMotion: "no-preference", colorScheme: "light" });
  await expect(panel(page).locator(".voice-orb")).toBeVisible();

  await stop(page).click();
  await expect(toast(page, "Voice note saved with its transcript.")).toBeVisible({ timeout: 30_000 });
  await expect(polite(page)).toHaveText(/^Transcript ready, \d+ proposed changes?\.$/);
  expect(sql(`select body, transcript_status from note where person_id = '${personId}' and kind = 'voice';`).trim()).toBe("Dzień dobry. To jest test na żywo.|done");
  const calls = (await fakeLog(page)).slice(before);
  const upstream = calls.filter((c) => c.method === "WS");
  expect(upstream).toHaveLength(1);
  expect(upstream[0]).toMatchObject({
    provider: "openrouter",
    keyed: true,
    keyterms: 0,
    body: { model: "elevenlabs/scribe-v3-live", audio_format: "pcm_16000", language_code: "en", commit_strategy: "vad", provider: '{"only":["elevenlabs"],"allow_fallbacks":false}' },
  });
  expect(Object.keys(upstream[0].body)).not.toContain("keyterms");
  expect(calls.filter((c) => c.path.endsWith("/audio/transcriptions"))).toEqual([]);
  // Usage on this path is the relay's measured seconds (FR-027), written when the relay socket closes.
  await expect.poll(() => sql(`select transport, outcome, measured_seconds > 0 from live_session where member_id = ${memberId(m.email)};`).trim()).toBe("relay|note|t");
});

test("path (b): audio spoken before the relay is ready is buffered and sent (SC-008)", async ({ page }) => {
  test.setTimeout(90_000);
  await member(page, "livedelay");
  path("b");
  minutes(10);
  await script(page, { readyDelayMs: 2_000 });
  await page.goto(onRecord());
  const before = (await fakeLog(page)).length;
  const started = Date.now();
  await record(page);
  await expect(panel(page).getByText("Listening")).toBeVisible({ timeout: 15_000 });
  await expect(transcript(page)).toContainText("Dzień dobry.");
  // Eight seconds of recording: long enough for the 2 s backlog to drain at the paced rate.
  await page.waitForTimeout(Math.max(0, 8_000 - (Date.now() - started)));
  const seconds = (Date.now() - started) / 1000;
  await stop(page).click();
  await expect(toast(page, "Voice note saved with its transcript.")).toBeVisible({ timeout: 30_000 });
  const upstream = (await fakeLog(page)).slice(before).find((c) => c.method === "WS");
  // 10 frames a second from the start of the recording, not only from the 2 s ready: nothing before ready was lost.
  expect(upstream?.chunks).toBeGreaterThan(Math.floor(10 * (seconds - 1.2)));
});

test("path (b): a dropped upstream falls back to batch", async ({ page }) => {
  test.setTimeout(90_000);
  const personId = sql(`insert into person (first_name, last_name) values ('Upstream', 'Drop${tag()}') returning id;`).trim();
  await member(page, "livebdrop");
  path("b");
  minutes(10);
  await script(page, { script: "drop" });
  await page.goto(`/people/${personId}`);
  await record(page);
  await expect(panel(page).getByText("Live preview lost, still recording. The note is transcribed after you stop.")).toBeVisible({ timeout: 15_000 });
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  await expect(page.getByRole("listitem").filter({ has: page.locator("audio") }).getByText("Dzień dobry. Test.")).toBeVisible({ timeout: 45_000 });
});

test("path (b): proposals appear during speech, keep their key while the amount changes, and the review confirms only ticked ones", async ({ page }) => {
  test.setTimeout(150_000);
  const t = tag();
  const companyId = sql(`insert into company (name) values ('Acme ${t}') returning id;`).trim();
  sql(`insert into person (first_name, last_name, company_id) values ('Łukasz', 'Nowak${t}', '${companyId}');`);
  const m = await member(page, "liveacme");
  path("b");
  minutes(10);
  await script(page, { script: "acme3" });
  await page.goto(`/companies/${companyId}`);
  await record(page);
  const deal = panel(page).locator('[data-proposal="create_deal"]');
  await expect(deal).toContainText("Oferta dla Acme", { timeout: 30_000 });
  await expect(deal).toContainText("24,000");
  const key = await deal.getAttribute("data-key");
  await expect(deal).toContainText("26,000", { timeout: 30_000 });
  // One row, same key: updated in place (SC-003).
  await expect(deal).toHaveCount(1);
  expect(await deal.getAttribute("data-key")).toBe(key);
  await expect(panel(page).locator('[data-proposal="create_task"]')).toContainText("Wyślij ofertę");
  expect(sql(`select count(*) from deal where company_id = '${companyId}';`).trim()).toBe("0");

  await stop(page).click();
  const review = panel(page).getByRole("region", { name: "Proposed changes" });
  await expect(review).toBeVisible({ timeout: 30_000 });
  await expect(review.locator('[data-proposal="create_deal"]').getByLabel("Amount")).toHaveValue("26000");
  await review.getByRole("checkbox", { name: "Include: New task Wyślij ofertę" }).uncheck();
  await review.getByRole("button", { name: "Confirm 2 changes" }).click();
  await expect(toast(page, "2 changes saved")).toBeVisible();
  expect(sql(`select title, amount_minor from deal where company_id = '${companyId}';`).trim()).toBe("Oferta dla Acme|2600000");
  expect(sql(`select count(*) from task where title = 'Wyślij ofertę' and created_by_id = ${memberId(m.email)};`).trim()).toBe("0");
  const dealId = sql(`select id from deal where company_id = '${companyId}';`).trim();
  await page.goto(`/deals/${dealId}`);
  await expect(page.getByText("Created by voice note")).toBeVisible();
  expect(sql(`select llm_runs >= 2, llm_cost > 0 from live_session where member_id = ${memberId(m.email)};`).trim()).toBe("t|t");
});

test("navigation opens the company page without saving a note; Save as note instead saves it", async ({ page }) => {
  test.setTimeout(90_000);
  const t = tag();
  const companyId = sql(`insert into company (name) values ('Acme ${t}') returning id;`).trim();
  const m = await member(page, "livenav");
  path("b");
  minutes(10);
  await script(page, { script: "navigate", tag: t });
  await page.goto(onRecord());
  await record(page);
  await expect(transcript(page)).toContainText(`Pokaż Acme ${t}`, { timeout: 15_000 });
  await stop(page).click();
  await expect(page).toHaveURL(new RegExp(`/companies/${companyId}$`), { timeout: 30_000 });
  await expect(polite(page)).toHaveText(`Opening Acme ${t}`);
  expect(notes(m.email)).toBe(0);
  await panel(page).getByRole("button", { name: "Save as note instead" }).click();
  await expect(toast(page, "Saved as a voice note.")).toBeVisible();
  await expect.poll(() => notes(m.email)).toBe(1);
  expect(sql(`select body, transcript_status from note where author_id = ${memberId(m.email)};`).trim()).toBe(`Pokaż Acme ${t}|done`);
});

test("a question is answered from the CRM data with links; no note is saved, the answer is announced once", async ({ page }) => {
  test.setTimeout(90_000);
  const m = await member(page, "liveask");
  const t = tag();
  sql(
    `insert into deal (title, amount_minor, currency, pipeline_id, stage_id, owner_id) select 'Pytanie ${t} ' || n, 2400000, 'PLN', s.pipeline_id, s.id, ${memberId(m.email)} from pipeline_stage s, generate_series(1, 3) n where s.id = '${stageId("Negocjacje")}';`,
  );
  path("b");
  minutes(10);
  await script(page, { script: "question" });
  await page.goto(onRecord());
  await record(page);
  await expect(transcript(page)).toContainText("Ile mam otwartych szans w negocjacjach?", { timeout: 15_000 });
  await stop(page).click();
  const answer = "3 open deals in stage Negocjacje (yours).";
  await expect(panel(page).getByText(answer)).toBeVisible({ timeout: 30_000 });
  await expect(panel(page).getByText("Total: PLN 72,000.00")).toBeVisible();
  await expect(panel(page).getByRole("link", { name: new RegExp(`^Pytanie ${t} `) })).toHaveCount(3);
  await expect(polite(page)).toHaveText(answer);
  expect(notes(m.email)).toBe(0);
});

test("a reminder becomes a task proposal; Confirm writes it with its due date and time", async ({ page }) => {
  test.setTimeout(90_000);
  const t = tag();
  // "Kowal…", not "Kowalski…": the voice-crm spec counts every Kowalski in the context.
  const personId = sql(`insert into person (first_name, last_name) values ('Jan', 'Kowal${t}') returning id;`).trim();
  const m = await member(page, "liveremind");
  path("b");
  minutes(10);
  await script(page, { script: "reminder", tag: t });
  await page.goto(onRecord());
  await record(page);
  await expect(transcript(page)).toContainText("Przypomnij mi jutro", { timeout: 15_000 });
  await expect(transcript(page)).toContainText(t, { timeout: 15_000 });
  await stop(page).click();
  const review = panel(page).getByRole("region", { name: "Proposed changes" });
  await expect(review).toBeVisible({ timeout: 30_000 });
  const task = review.locator('[data-proposal="create_task"]');
  await expect(task.getByLabel("Time", { exact: true })).toHaveValue("10:00");
  await expect(task.getByLabel("About")).toHaveAttribute("data-value", `person:${personId}`);
  // Picked again by typing: the search offers people, companies and deals by name.
  await task.getByRole("combobox", { name: "About" }).fill(`Kowal${t}`);
  await page.getByRole("listbox", { name: "About" }).getByRole("option", { name: `Jan Kowal${t}` }).click();
  await expect(task.getByLabel("About")).toHaveAttribute("data-value", `person:${personId}`);
  await review.getByRole("button", { name: "Confirm 2 changes" }).click();
  await expect(toast(page, "2 changes saved")).toBeVisible();
  const tomorrow = sql("select ((now() at time zone 'Europe/Warsaw')::date + 1)::text;").trim();
  expect(sql(`select due_date, due_time, person_id from task where created_by_id = ${memberId(m.email)};`).trim()).toBe(`${tomorrow}|10:00:00|${personId}`);
  sql(`delete from person where id = '${personId}';`);
});

test("limits: minutes set in Integrations are audited; used up means batch without a token; 0 turns live off", async ({ page }) => {
  test.setTimeout(120_000);
  const m = await member(page, "liveused");
  path("a");
  await script(page);
  await page.goto("/integrations");
  const section = page.getByRole("region", { name: "Live voice" });
  await expect(section.getByText("Active path: ElevenLabs directly")).toBeVisible();
  await section.getByLabel("Live minutes per member per day").fill("1");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Live voice: 1 minute per member per day.")).toBeVisible();
  expect(sql(`select detail from account_event where type = 'live_voice_saved' and actor_id = ${memberId(m.email)};`).trim()).toBe("1 min/day");
  sql(`insert into live_session (member_id, reserved_seconds, charged_seconds, transport, language) values (${memberId(m.email)}, 60, 58, 'elevenlabs', 'en');`);
  const before = (await fakeLog(page)).length;
  await page.goto(onRecord());
  await record(page);
  const used = "Live preview used up for today; the note is transcribed after you stop.";
  await expect(panel(page).getByText(used)).toBeVisible();
  await expect(polite(page)).toHaveText(used);
  await page.waitForTimeout(500);
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  const calls = (await fakeLog(page)).slice(before);
  expect(calls.filter((c) => c.path.includes("single-use-token") || c.method === "WS")).toEqual([]);
  expect(sql(`select count(*) from live_session where member_id = ${memberId(m.email)};`).trim()).toBe("1");

  // 0 minutes: live voice is off, the recorder is exactly 005 (no panel, no notice).
  minutes(0);
  await record(page);
  await page.waitForTimeout(1_500);
  await expect(panel(page)).toHaveCount(0);
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
});

test("path (b): a 6 s reservation ends with limit from the relay and at most 6 measured seconds", async ({ page }) => {
  test.setTimeout(90_000);
  const m = await member(page, "livecapb");
  path("b");
  minutes(1);
  sql(`insert into live_session (member_id, reserved_seconds, charged_seconds, transport, language) values (${memberId(m.email)}, 60, 54, 'relay', 'en');`);
  await script(page);
  await page.goto(onRecord());
  await record(page);
  await expect(panel(page).getByText("Live preview limit for today reached, still recording. The note is transcribed after you stop.")).toBeVisible({ timeout: 20_000 });
  await expect(stop(page)).toBeFocused();
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  await expect.poll(() => sql(`select reserved_seconds, measured_seconds between 1 and 6 from live_session where member_id = ${memberId(m.email)} and connected_at is not null;`).trim()).toBe("6|t");
});

test("path (b): an OpenRouter account without realtime access falls back to batch with the reason", async ({ page }) => {
  test.setTimeout(90_000);
  const m: Member = createMember("livenoaccess");
  await signIn(page, m);
  await connect(page, `noaccess-e2e-live-${tag()}`);
  path("b");
  minutes(10);
  await script(page);
  await page.goto(onRecord());
  await record(page);
  await expect(panel(page).getByText("Live preview is not available for this OpenRouter account; the note is transcribed after you stop.")).toBeVisible({ timeout: 15_000 });
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
});

test("path (b): without confirmed ZDR live stays off with the gate notice until a member opts in", async ({ page }) => {
  test.setTimeout(120_000);
  const m = createMember("livezdr");
  await signIn(page, m);
  // Its own key: the ZDR check is cached per OpenRouter key (for 10 minutes), so the list is changed before the key is
  // saved and Integrations first checks it.
  await script(page, { zdr: false });
  await connect(page, `sk-or-v1-e2e-zdr-${tag()}`);
  path("b");
  minutes(10);
  await page.goto(onRecord());
  await record(page);
  await expect(panel(page).getByText("Live preview is off: OpenRouter does not confirm zero data retention for it. A member can allow it in Integrations.")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await stop(page).click();
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();

  await page.goto("/integrations");
  const section = page.getByRole("region", { name: "Live voice" });
  await expect(section.getByText("OpenRouter does not list the live model among its zero-data-retention endpoints")).toBeVisible();
  await section.getByLabel("Allow live voice through OpenRouter without confirmed zero data retention").check();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Live voice: 10 minutes per member per day.")).toBeVisible();
  expect(sql(`select detail from account_event where type = 'live_voice_saved' and actor_id = ${memberId(m.email)};`).trim()).toBe("10 min/day, without confirmed ZDR");
  await page.goto(onRecord());
  await record(page);
  await expect(transcript(page)).toContainText("Dzień dobry.", { timeout: 15_000 });
  await stop(page).click();
  await expect(toast(page, "Voice note saved with its transcript.")).toBeVisible({ timeout: 30_000 });
  await script(page);
});
