import type { Browser, Page } from "@playwright/test";
import { createMember, expect, FAKE_AI, type Member, signIn, sql, stageId, tag, test, wcagViolations, fillOwnPassword } from "./fixtures";

// 015, project "realtime" (playwright.config.ts): after "assistant", with Chromium's fake microphone (a steady tone, so
// the fake model's VAD commits a turn after 12 chunks). The fake realtime model (e2e/fake-ai/server.mjs) plays the
// /__live `rtScript`: each turn's words come from the fake Scribe on the relay's manual commit, each response.create
// plays the next step (a function call, speech, a stall). It changes the instance-wide AI functions, live minutes,
// the OpenRouter key and the assistant setting. The relay's breaker opens for 20 s here (compose.dev.yaml).
test.describe.configure({ mode: "serial" });
test.use({ locale: "pl-PL", permissions: ["microphone"] });

const FAKE = FAKE_AI;
type Logged = { method: string; path: string; provider?: string; body: Record<string, unknown> } & Partial<RealtimeLog>;
type RealtimeLog = { sessionKeys: string[]; appends: number; appendsWhileSpeaking: number; creates: { tools: number | null; readBack: boolean; instructions: boolean }[]; cancels: number; truncates: number[]; outputs: string[]; systemItems: number; closed: number | string | null };
type Turn = { user: string; hold?: boolean; steps?: Record<string, unknown>[] };
const memberId = (email: string) => `(select id from "user" where email = '${email}')`;
const TTS = { provider: "openrouter", model: "microsoft/mai-voice-2.1-flash", voice: "pl-PL-Harper:MAI-Voice-2.1-Flash" };

function functions() {
  const value = { llm: { provider: "openrouter", model: "google/gemini-3.8-flash" }, stt: { provider: "openrouter", model: "elevenlabs/scribe-v2" }, tts: TTS, assistant: { provider: "openrouter", model: "anthropic/claude-haiku-5.5" } };
  sql(`insert into app_setting (name, value) values ('ai_functions', '${JSON.stringify(value)}') on conflict (name) do update set value = excluded.value;`);
}
const setting = (name: string, value: unknown) => sql(`insert into app_setting (name, value) values ('${name}', '${JSON.stringify(value)}') on conflict (name) do update set value = excluded.value;`);
const engine = (value: "realtime" | "cascaded") => setting("assistant", { turnsPerDay: 150, engine: value });
const fakeLog = async (page: Page) => (await (await page.request.get(`${FAKE}/__log`)).json()) as Logged[];
const realtimeSessions = (log: Logged[]) => log.filter((e) => e.method === "WS" && e.provider === "openrouter-realtime");
const chats = (log: Logged[]) => log.filter((e) => e.path.endsWith("/chat/completions") && e.body.assistant);
const speeches = (log: Logged[]) => log.filter((e) => e.path.endsWith("/audio/speech"));
async function script(page: Page, rtScript: Turn[], options: Record<string, unknown> = {}) {
  await page.request.post(`${FAKE}/__live`, { data: { script: "silent", rtScript, ...options } });
}

// The instance-wide OpenRouter key; a new one empties the web's per-key caches (model list, ZDR list).
let currentKey = "";
async function connectKey(page: Page, key: string) {
  if (currentKey === key) return;
  sql("delete from app_setting where name = 'openrouter';");
  await page.goto("/integrations");
  const card = page.getByRole("group", { name: "OpenRouter", exact: true });
  await card.getByLabel(/Klucz API|API key/).fill(key);
  await fillOwnPassword(page, card);
  await card.getByRole("button", { name: /^(Sprawdź i (zapisz|zastąp)|Check and (save|replace))$/ }).click();
  await expect(card.getByText(`Klucz …${key.slice(-4)}`)).toBeVisible();
  currentKey = key;
}
const KEY = "sk-or-v1-e2e-realtime-0000rt15";
async function member(page: Page, label: string, key = KEY) {
  const m = createMember(label);
  await signIn(page, m);
  await connectKey(page, key);
  return m;
}

const panel = (page: Page) => page.locator("[data-assistant-panel]");
const state = (page: Page, value: string | RegExp, timeout = 15_000) => expect(panel(page)).toHaveAttribute("data-state", value, { timeout });
const announce = (page: Page) => page.locator("[data-assistant-announce]");
const bubbles = (page: Page, role: "member" | "assistant") => panel(page).locator(`li[data-role="${role}"] p > span:not(.sr-only)`);
const badge = (page: Page) => panel(page).getByText("Tryb szybki", { exact: true });
const notice = (page: Page) => panel(page).locator('[data-notice="fallback.notice"]');
async function open(page: Page) {
  await page.getByRole("button", { name: "Asystent", exact: true }).click();
  await state(page, /^(listening|thinking|speaking)$/);
}
const conversationRow = (email: string, columns: string) => sql(`select ${columns} from assistant_conversation where member_id = ${memberId(email)} order by started_at desc limit 1;`).trim();
const today = "(now() at time zone 'Europe/Warsaw')::date";
function deal(title: string, owner: string, amount: number, stage = "Negocjacje") {
  return sql(`insert into deal (title, pipeline_id, stage_id, currency, amount_minor, owner_id) values ('${title}', (select id from pipeline where name = 'Sprzedaż' and archived_at is null), '${stageId(stage)}', 'PLN', ${amount}, ${owner}) returning id;`).trim();
}

test.beforeAll(async ({ request }) => {
  functions();
  setting("live_voice", { minutesPerDay: 60, allowNonZdr: false });
  sql("delete from app_setting where name = 'assistant';");
  await request.post(`${FAKE}/__live`, { data: { script: "silent" } });
});

test.afterAll(async ({ request }) => {
  sql("delete from app_setting where name in ('ai_functions', 'live_voice', 'assistant');");
  await request.post(`${FAKE}/__live`, { data: {} });
});

test("US4: the mode switch shows each unavailable reason, saves Fast with an audit row; typed stays standard (T016)", async ({ page }) => {
  test.setTimeout(120_000);
  // Before the key is saved: the web caches the ZDR list per key once it has read it.
  await page.request.post(`${FAKE}/__live`, { data: { script: "silent", rtZdr: false, rtListed: false } });
  const m = await member(page, "rtswitch", `sk-or-v1-e2e-realtime-${tag()}gate`);
  const section = page.locator("section[aria-labelledby=assistant-title]");
  const fast = section.getByRole("radio", { name: /^Szybki \(realtime, alfa\)/ });
  const standard = section.getByRole("radio", { name: /^Standardowy/ });
  const reason = section.locator("#assistant-engine-reason");

  await page.goto("/integrations");
  await expect(section.getByRole("group", { name: "Tryb asystenta" })).toBeVisible();
  await expect(standard).toBeChecked();
  await expect(fast).toBeDisabled();
  await expect(reason).toContainText("model realtime nie jest dostępny dla tego klucza");
  await expect(fast).toHaveAttribute("aria-describedby", /assistant-engine-reason/);

  // Listed now (and cached), but the ZDR list read above has no Azure endpoint for the model.
  await page.request.post(`${FAKE}/__live`, { data: { script: "silent", rtZdr: false } });
  await page.reload();
  await expect(reason).toContainText("nie podaje punktu Azure");

  setting("live_voice", { minutesPerDay: 0, allowNonZdr: false });
  await page.request.post(`${FAKE}/__live`, { data: { script: "silent" } });
  await page.reload();
  await expect(reason).toContainText("minuty głosu na żywo wynoszą 0");
  await expect(reason.getByRole("link", { name: "Popraw wyżej" })).toHaveAttribute("href", "#live-title");
  setting("live_voice", { minutesPerDay: 60, allowNonZdr: false });

  // A fresh key: the ZDR list of the first one (without the Azure endpoint) stays cached for it.
  await connectKey(page, KEY);
  await page.goto("/integrations");
  await expect(fast).toBeEnabled();
  await expect(reason).toHaveCount(0);
  await expect(section).toContainText("OpenRouter Realtime jest w wersji alfa");
  await expect(section).toContainText("0,75 $");
  await expect(section).toContainText("około 2 $ salda");
  // Native radios: arrow keys move the choice.
  await standard.focus();
  await page.keyboard.press("ArrowDown");
  await expect(fast).toBeChecked();
  await section.getByRole("button", { name: "Zapisz" }).click();
  await expect(page.getByText("Asystent: 150 tur na osobę dziennie.").first()).toBeVisible();
  expect(sql(`select detail from account_event where actor_id = ${memberId(m.email)} and type = 'assistant_saved';`).trim()).toBe("150 turns/day, engine realtime");
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "/tmp/hp-015-integrations-1440-light-pl.png", fullPage: false });

  // ⌘K: typed questions always run standard: the fake chat answers, no realtime socket opens.
  const before = await fakeLog(page);
  await page.goto("/");
  await page.keyboard.press("ControlOrMeta+k");
  await state(page, "typed");
  const input = page.getByRole("textbox", { name: "Wiadomość do asystenta" });
  await input.fill("Co mam dziś do zrobienia?");
  await input.press("Enter");
  await expect(bubbles(page, "assistant").last()).toHaveText(/Masz \d+ zadania na dziś\./);
  const log = (await fakeLog(page)).slice(before.length);
  expect(chats(log).length).toBeGreaterThan(0);
  expect(realtimeSessions(log)).toHaveLength(0);
  await expect(badge(page)).toHaveCount(0);
  expect(conversationRow(m.email, "engine, coalesce(fallback_reason, '-')")).toBe("cascaded|-");
});

test("US1: a deals question gets a tool, a card, captions and the model's audio; half-duplex; navigation (T012)", async ({ page }) => {
  test.setTimeout(120_000);
  const t = tag();
  const m = await member(page, "rtdeals");
  for (const [i, amount] of [2_400_000, 2_400_000, 2_400_000].entries()) deal(`Negocjacja${i}${t}`, memberId(m.email), amount);
  engine("realtime");
  await script(page, [
    { user: "Ile mam otwartych szans w negocjacjach?", steps: [{ call: { name: "list_deals", args: { status: "open", owner: "me" } } }, { say: "Masz trzy szanse, razem siedemdziesiąt dwa tysiące złotych." }] },
    { user: "Otwórz pierwszą.", steps: [{ call: { name: "open_record", args: { ref: "$first:D" } } }, { say: "Otwieram." }] },
  ]);
  await page.goto("/");
  const before = (await fakeLog(page)).length;
  await open(page);
  await expect(badge(page)).toBeVisible();
  // A conversation already running keeps its engine.
  engine("cascaded");

  await expect(bubbles(page, "member").filter({ hasText: "Ile mam otwartych szans w negocjacjach?" })).toBeVisible({ timeout: 15_000 });
  await expect(panel(page).locator('[data-card="deals"]').getByRole("link", { name: new RegExp(`Negocjacja\\d${t}`) })).toHaveCount(3);
  await expect(bubbles(page, "assistant").filter({ hasText: "Masz trzy szanse, razem siedemdziesiąt dwa tysiące złotych." })).toBeVisible();
  await state(page, "speaking");
  await state(page, "listening", 10_000);
  await expect(announce(page)).toHaveText("Odpowiedź odczytana, jest w rozmowie");

  await expect(page).toHaveURL(/\/deals\/[0-9a-f-]{36}$/, { timeout: 20_000 });
  await expect(panel(page)).toBeVisible();
  await expect(bubbles(page, "assistant").filter({ hasText: "Otwieram." })).toBeVisible();
  await state(page, "listening", 10_000);

  const log = (await fakeLog(page)).slice(before);
  const [session] = realtimeSessions(log);
  expect(session.body).toEqual({ model: "openai/gpt-realtime-2.1", provider: '{"only":["azure"],"allow_fallbacks":false}' });
  expect(session.sessionKeys!.sort()).toEqual(["audio", "instructions", "max_output_tokens", "output_modalities", "tool_choice", "tools", "type"]);
  expect(session.outputs).toHaveLength(2);
  // Half-duplex (FR-016): the mic kept sending, but nothing reached the model while it spoke.
  expect(session.appends).toBeGreaterThan(20);
  expect(session.appendsWhileSpeaking).toBe(0);
  const scribe = log.find((e) => e.method === "WS" && e.body.model === "elevenlabs/scribe-v3-live");
  expect(scribe?.body.audio_format).toBe("pcm_24000");
  // The realtime engine needs neither the chat model nor text-to-speech.
  expect(chats(log)).toHaveLength(0);
  expect(speeches(log)).toHaveLength(0);
  expect(conversationRow(m.email, "engine, mode")).toBe("realtime|voice");
  expect(Number(conversationRow(m.email, "realtime_cost"))).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Zakończ", exact: true }).click();
  await state(page, "ended");
  expect(conversationRow(m.email, "end_reason")).toBe("tap");
});

test("US2: the read-back in the model's voice, 'tak' writes with history, 'cofnij' undoes; no write from model speech (T014)", async ({ page }) => {
  test.setTimeout(150_000);
  const t = tag();
  const m = await member(page, "rtconfirm");
  engine("realtime");
  await script(page, [
    { user: "Dodaj zadanie: zadzwonić do Kowalskiego jutro o dziesiątej.", steps: [{ call: { name: "propose_create_task", args: { title: `Zadzwonić do Kowalskiego ${t}`, due: "$tomorrow", dueTime: "10:00" } } }] },
    { user: "tak" },
    { user: "cofnij", hold: true },
    { user: "Zapisz notatkę, że klient jest zadowolony.", hold: true, steps: [{ say: "Zapisane." }] },
  ]);
  await page.goto("/");
  const before = (await fakeLog(page)).length;
  await open(page);
  const pending = panel(page).locator("[data-pending-card]");
  await expect(pending).toContainText(`Zadzwonić do Kowalskiego ${t}`, { timeout: 15_000 });
  // The model said 014's read-back word for word: it is the caption.
  await expect(bubbles(page, "assistant").filter({ hasText: `Dodać zadanie „Zadzwonić do Kowalskiego ${t}”` })).toBeVisible({ timeout: 15_000 });
  await expect(panel(page).locator('[data-card="applied"]')).toContainText("Zapisano", { timeout: 20_000 });
  const taskId = sql(`select id from task where title = 'Zadzwonić do Kowalskiego ${t}';`).trim();
  expect(taskId).toMatch(/^[0-9a-f-]{36}$/);
  expect(sql(`select source, confirmed_via from voice_change where record_id = '${taskId}';`).trim()).toBe("assistant|voice");
  await expect(bubbles(page, "assistant").filter({ hasText: "Zapisane." })).toBeVisible();
  let [session] = realtimeSessions((await fakeLog(page)).slice(before));
  // The read-back and the acknowledgement had no tools; the acknowledgement followed a server note.
  expect(session.creates!.filter((c) => c.readBack)).toHaveLength(1);
  expect(session.creates!.at(-1)).toMatchObject({ tools: 0, readBack: false });
  expect(session.systemItems).toBeGreaterThanOrEqual(1);

  // "cofnij" within 30 s undoes it with 014's rule.
  await state(page, "listening", 10_000);
  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect.poll(() => sql(`select count(*) from task where title = 'Zadzwonić do Kowalskiego ${t}';`).trim(), { timeout: 15_000 }).toBe("0");

  // The model claims a save without any proposal: nothing is written (AC-9), no card.
  await state(page, "listening", 10_000);
  const changes = sql(`select count(*) from voice_change where conversation_id = (select id from assistant_conversation where member_id = ${memberId(m.email)} order by started_at desc limit 1);`).trim();
  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect(bubbles(page, "assistant").filter({ hasText: /^Zapisane\.$/ })).toHaveCount(2, { timeout: 15_000 });
  await expect(pending).toHaveCount(0);
  expect(sql(`select count(*) from voice_change where conversation_id = (select id from assistant_conversation where member_id = ${memberId(m.email)} order by started_at desc limit 1);`).trim()).toBe(changes);
  [session] = realtimeSessions((await fakeLog(page)).slice(before));
  expect(session.outputs).toHaveLength(1);
  await page.getByRole("button", { name: "Zakończ", exact: true }).click();
  await state(page, "ended");
});

test("US2: a paraphrased read-back is tap-only; the tap writes and the model is told; 'nie' cancels (T014)", async ({ page }) => {
  test.setTimeout(150_000);
  const t = tag();
  await member(page, "rttap");
  engine("realtime");
  await script(
    page,
    [
      { user: "Dodaj zadanie: zadzwonić do Kowalskiego jutro o dziesiątej.", steps: [{ call: { name: "propose_create_task", args: { title: `Oddzwonić ${t}`, due: "$tomorrow", dueTime: "10:00" } } }] },
      { user: "tak" },
      { user: "A co jeszcze?", hold: true, steps: [{ say: "Nic więcej." }] },
      { user: "Dodaj zadanie: wysłać ofertę.", hold: true, steps: [{ call: { name: "propose_create_task", args: { title: `Oferta ${t}` } } }] },
      { user: "nie", hold: true },
    ],
    { paraphrase: true },
  );
  await page.goto("/");
  const before = (await fakeLog(page)).length;
  await open(page);
  const pending = panel(page).locator("[data-pending-card]");
  await expect(pending).toContainText(`Oddzwonić ${t}`, { timeout: 15_000 });
  await expect(pending).toContainText("Ta zmiana wymaga dotknięcia Potwierdź", { timeout: 15_000 });
  // "tak" after a paraphrase writes nothing: the model is told the change needs a tap.
  await expect(bubbles(page, "assistant").filter({ hasText: "Dobrze, nic nie zapisuję." })).toBeVisible({ timeout: 15_000 });
  expect(sql(`select count(*) from task where title = 'Oddzwonić ${t}';`).trim()).toBe("0");
  await pending.getByRole("button", { name: "Potwierdź" }).click();
  await expect(panel(page).locator('[data-card="applied"]')).toBeVisible();
  const id = sql(`select id from task where title = 'Oddzwonić ${t}';`).trim();
  expect(sql(`select confirmed_via from voice_change where record_id = '${id}';`).trim()).toBe("tap");
  // The tap reaches the model as a server note before its next answer.
  let [session] = realtimeSessions((await fakeLog(page)).slice(before));
  const notes = session.systemItems!;
  await state(page, "listening", 10_000);
  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect(bubbles(page, "assistant").filter({ hasText: "Nic więcej." })).toBeVisible({ timeout: 15_000 });
  [session] = realtimeSessions((await fakeLog(page)).slice(before));
  expect(session.systemItems).toBe(notes + 1);

  await state(page, "listening", 10_000);
  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect(pending).toContainText(`Oferta ${t}`, { timeout: 15_000 });
  await state(page, "confirming", 15_000);
  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect(panel(page).locator('[data-card="cancelled"]').last()).toBeVisible({ timeout: 15_000 });
  await expect(pending).toHaveCount(0);
  expect(sql(`select count(*) from task where title = 'Oferta ${t}';`).trim()).toBe("0");
  await page.getByRole("button", { name: "Zakończ", exact: true }).click();
  await state(page, "ended");
});

test("US5: a tap interrupts: cancel and truncate, the held call never runs; goodbye ends (T017, T014)", async ({ page }) => {
  test.setTimeout(120_000);
  const t = tag();
  const m = await member(page, "rtinterrupt");
  engine("realtime");
  await script(page, [
    { user: "Dodaj zadanie testowe.", steps: [{ call: { name: "propose_create_task", args: { title: `Przerwane ${t}` } }, slow: true }] },
    { user: "Dzięki, to wszystko.", hold: true },
  ]);
  await page.goto("/");
  const before = (await fakeLog(page)).length;
  await open(page);
  await state(page, "speaking", 15_000);
  await page.waitForTimeout(1_000);
  const started = Date.now();
  await page.getByRole("button", { name: "Przerwij" }).click();
  await state(page, "listening", 2_000);
  expect(Date.now() - started).toBeLessThan(1_500);
  await expect.poll(async () => realtimeSessions((await fakeLog(page)).slice(before))[0]?.cancels).toBe(1);
  const [session] = realtimeSessions((await fakeLog(page)).slice(before));
  expect(session.truncates).toHaveLength(1);
  // About a second was heard: the history is cut there (±200 ms of the browser's clock, plus the click's latency).
  expect(session.truncates![0]).toBeGreaterThan(700);
  expect(session.truncates![0]).toBeLessThan(2_200);
  await page.waitForTimeout(1_500);
  expect(realtimeSessions((await fakeLog(page)).slice(before))[0].outputs).toEqual([]);
  await expect(panel(page).locator("[data-pending-card]")).toHaveCount(0);
  expect(sql(`select count(*) from task where title = 'Przerwane ${t}';`).trim()).toBe("0");

  await page.request.post(`${FAKE}/__live`, { data: { rtGo: true } });
  await expect(bubbles(page, "assistant").filter({ hasText: "Do usłyszenia." })).toBeVisible({ timeout: 15_000 });
  await state(page, "ended", 15_000);
  await expect.poll(() => conversationRow(m.email, "end_reason")).toBe("goodbye");
  await expect.poll(async () => realtimeSessions((await fakeLog(page)).slice(before))[0].closed).toBe("client");
});

test("US5: 20 s of silence ends it; the minutes cap closes both upstreams and counts the relay's seconds (T017)", async ({ page }) => {
  test.setTimeout(120_000);
  const m = await member(page, "rtlimit");
  engine("realtime");
  await script(page, []);
  await page.goto("/");
  await open(page);
  await expect(badge(page)).toBeVisible();
  await state(page, "ended", 25_000);
  await expect.poll(() => conversationRow(m.email, "end_reason")).toBe("silence");

  // 6 s left today (a member without usage): the reservation caps the conversation; both fake upstreams close at it.
  await page.context().clearCookies();
  const capped = await member(page, "rtcapped");
  sql(`insert into live_session (member_id, reserved_seconds, measured_seconds, transport, language, purpose, ended_at) select ${memberId(capped.email)}, 600, s, 'relay', 'pl', 'assistant', now() from unnest(array[600, 600, 600, 600, 600, 594]) s;`);
  await page.goto("/");
  const before = (await fakeLog(page)).length;
  await page.getByRole("button", { name: "Asystent", exact: true }).click();
  await expect(badge(page)).toBeVisible();
  await expect(panel(page).locator('[data-notice="notices.liveLimit"]')).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => realtimeSessions((await fakeLog(page)).slice(before))[0]?.closed).not.toBeNull();
  const measured = Number(sql(`select measured_seconds from live_session where member_id = ${memberId(capped.email)} and reserved_seconds <= 6 order by started_at desc limit 1;`).trim());
  expect(measured).toBeGreaterThan(0);
  expect(measured).toBeLessThanOrEqual(6);
});

test("US3: every realtime failure continues in the standard mode, same conversation; the breaker (T015)", async ({ page }) => {
  test.setTimeout(240_000);
  const m = await member(page, "rtfallback");
  sql(`insert into task (title, due_date, assignee_id) values ('Fallback ${tag()}', ${today}, ${memberId(m.email)});`);
  engine("realtime");
  await page.goto("/");

  /** One conversation under `options`: the notice, then (with `ask`) a question for the standard engine; its fake log. */
  async function run(rtScript: Turn[], options: Record<string, unknown>, expectReason: string, answered: RegExp | null, ask?: string) {
    await script(page, rtScript, options);
    const before = (await fakeLog(page)).length;
    // Every text the polite region holds, in order.
    await page.evaluate(() => {
      const w = window as unknown as { said: string[] };
      w.said = [];
      new MutationObserver(() => {
        const text = document.querySelector("[data-assistant-announce]")?.textContent?.trim() ?? "";
        if (text && w.said.at(-1) !== text) w.said.push(text);
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await open(page);
    await expect(notice(page)).toContainText(expectReason, { timeout: 15_000 });
    // One polite announcement of the switch.
    await expect.poll(() => page.evaluate(() => (window as unknown as { said: string[] }).said.filter((t) => t.startsWith("Przełączono na tryb standardowy")))).toEqual([`Przełączono na tryb standardowy (${expectReason}).`]);
    await expect(badge(page)).toHaveCount(0);
    if (ask) {
      await state(page, "listening", 15_000);
      await page.request.post(`${FAKE}/__live`, { data: { say: ask } });
    }
    if (answered) {
      await expect(bubbles(page, "assistant").filter({ hasText: answered })).toBeVisible({ timeout: 20_000 });
      // Answered by 014's engine: spoken through /speech.
      await expect.poll(async () => speeches((await fakeLog(page)).slice(before)).length).toBeGreaterThan(0);
    }
    const log = (await fakeLog(page)).slice(before);
    await page.getByRole("button", { name: "Zakończ", exact: true }).click();
    await state(page, "ended");
    await page.getByRole("button", { name: "Zamknij asystenta" }).click();
    return log;
  }

  // Refused upgrade (402): standard from the first tap, answered by the chat model and spoken by text-to-speech.
  let log = await run([], { rtRefuse: 402 }, "za niskie saldo OpenRouter", /Masz \d+ zadania na dziś\./, "Co mam dziś do zrobienia?");
  expect(conversationRow(m.email, "engine, fallback_reason")).toBe("realtime|quota_exceeded");
  expect(chats(log).length).toBeGreaterThan(0);
  expect(speeches(log).length).toBeGreaterThan(0);

  // Drop while the second answer is due: the unanswered question goes to 014's /turn once, same conversation.
  const conversations = () => sql(`select count(*) from assistant_conversation where member_id = ${memberId(m.email)};`).trim();
  const count = Number(conversations());
  log = await run(
    [
      { user: "Ile mam szans?", steps: [{ say: "Masz kilka szans." }] },
      { user: "Co mam dziś do zrobienia?", steps: [{ say: "To nie zostanie powiedziane." }] },
    ],
    { rtDropAfter: 1 },
    "połączenie z modelem realtime zostało zerwane",
    /Masz \d+ zadania na dziś\./,
  );
  expect(Number(conversations())).toBe(count + 1);
  expect(conversationRow(m.email, "fallback_reason")).toBe("upstream_closed");
  expect(chats(log)).toHaveLength(2);
  expect(speeches(log).length).toBeGreaterThan(0);

  // A refused session.update (schema): standard, counted.
  await run([], { rtSchema: "reject" }, "usługa realtime się zmieniła", null);
  expect(conversationRow(m.email, "fallback_reason")).toBe("schema_rejected");

  // Stalled: no response within 5 s; the question is answered standard.
  await run([{ user: "Co mam dziś do zrobienia?", steps: [{ stall: true }] }], {}, "model realtime przestał odpowiadać", /Masz \d+ zadania na dziś\./);
  expect(conversationRow(m.email, "fallback_reason")).toBe("stalled");

  // Three counted failures: the next conversation starts standard without trying realtime; Integrations shows it.
  const before = (await fakeLog(page)).length;
  await run([], {}, "tryb szybki wstrzymany po powtarzających się błędach", null);
  expect(realtimeSessions((await fakeLog(page)).slice(before))).toHaveLength(0);
  expect(conversationRow(m.email, "fallback_reason")).toBe("breaker");
  await page.goto("/integrations");
  await expect(page.locator("section[aria-labelledby=assistant-title]")).toContainText("Tryb szybki wstrzymany po powtarzających się błędach");
  await expect(page.locator("section[aria-labelledby=assistant-title]")).toContainText("Ostatnie przejście na tryb standardowy");

  // The breaker closes after 20 s here; the cost cap then switches after the answer that crossed it.
  await page.waitForTimeout(20_500);
  await page.goto("/");
  await run([{ user: "Ile mam szans?", steps: [{ say: "Masz kilka szans.", cost: true }] }], {}, "aby ograniczyć koszt", null);
  expect(conversationRow(m.email, "fallback_reason")).toBe("cost_cap");
  expect(Number(conversationRow(m.email, "realtime_cost"))).toBeGreaterThanOrEqual(0.75);
});

test("accessibility: axe in fast mode at 390 and 1440 px, light and dark; the switch at every width (T018)", async ({ browser }) => {
  test.setTimeout(240_000);
  engine("realtime");
  // The relay allows 16 upstream connects a minute (Scribe included); US3 just spent them. Four conversations here need 8.
  await new Promise((resolve) => setTimeout(resolve, 60_000));
  for (const [colorScheme, width] of [
    ["light", 390],
    ["dark", 1440],
    ["dark", 390],
    ["light", 1440],
  ] as const) {
    const context = await browser.newContext({ colorScheme, locale: "pl-PL", viewport: { width, height: 900 }, permissions: ["microphone"], extraHTTPHeaders: { "x-forwarded-for": `10.15.${width % 255}.${colorScheme === "dark" ? 2 : 1}` } });
    const page = await context.newPage();
    const t = tag();
    const m: Member = await member(page, `rta11y${width}${colorScheme}`);
    deal(`Dostępna${t}`, memberId(m.email), 1_000_000);
    await script(page, [{ user: "Ile mam otwartych szans w negocjacjach?", steps: [{ call: { name: "list_deals", args: { owner: "me" } } }, { say: "Masz jedną szansę w negocjacjach, na dziesięć tysięcy złotych." }] }]);
    await page.goto("/");
    await open(page);
    await expect(badge(page)).toBeVisible();
    expect(await wcagViolations(page)).toEqual([]);
    await expect(panel(page).locator('[data-card="deals"]')).toBeVisible({ timeout: 15_000 });
    await state(page, "speaking", 15_000);
    if (width === 390 && colorScheme === "dark") await page.screenshot({ path: "/tmp/hp-015-realtime-390-dark-pl.png" });
    await state(page, "listening", 15_000);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(panel(page).locator(".voice-orb")).toBeHidden();
    expect(await wcagViolations(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Zakończ", exact: true }).click();
    await state(page, "ended");
    await page.goto("/integrations");
    await page.locator("section[aria-labelledby=assistant-title]").scrollIntoViewIfNeeded();
    expect(await wcagViolations(page)).toEqual([]);
    await context.close();
  }
  await widths(browser);
});

/** FR-026: the Integrations section without horizontal scroll from 320 to 1920 px. */
async function widths(browser: Browser) {
  const context = await browser.newContext({ locale: "pl-PL", viewport: { width: 320, height: 800 }, extraHTTPHeaders: { "x-forwarded-for": "10.15.9.9" } });
  const page = await context.newPage();
  await member(page, "rtwidths");
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/integrations");
    await expect(page.getByRole("group", { name: "Tryb asystenta" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${width} px`).toBe(true);
  }
  await context.close();
}
