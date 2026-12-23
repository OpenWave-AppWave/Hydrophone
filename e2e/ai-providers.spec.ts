import type { Page } from "@playwright/test";
import { choose, createMember, expect, FAKE_AI, signIn, sql, test, toast, fillOwnPassword } from "./fixtures";

// Runs against e2e/fake-ai (compose.dev.yaml): keys starting with "bad" are refused, "down" drops the connection,
// models containing "unknown" and the voice "missing" are not found. The keys are instance-wide, so one serial test.
const FAKE_LOG = `${FAKE_AI}/__log`;
const OPENROUTER_KEY = "sk-or-v1-e2e-fake-key-0000abcd";
const ELEVENLABS_KEY = "xi-e2e-fake-key-00000efgh";

const provider = (page: Page, name: string) => page.getByRole("group", { name, exact: true });
const fn = (page: Page, name: RegExp) => page.getByRole("group", { name });
const LLM = /^Understanding/;
const STT = /^Transcription/;
const TTS = /^Voice/;

async function runTest(page: Page, name: RegExp) {
  // One Test per member every 5 seconds.
  await page.waitForTimeout(5_100);
  await fn(page, name).getByRole("button", { name: "Test" }).click();
}

test("speech and AI providers: keys checked before saving, functions chosen and tested, keys never shown again", async ({ page }) => {
  test.setTimeout(150_000);
  sql("delete from app_setting where name in ('openrouter', 'elevenlabs', 'ai_functions');");
  const member = createMember("ai");
  await signIn(page, member);
  await page.goto("/integrations");
  const openrouter = provider(page, "OpenRouter");
  const elevenlabs = provider(page, "ElevenLabs");
  await expect(openrouter.getByText("Not connected")).toBeVisible();

  // Refused and unreachable keys are not stored, and the form says why with the code.
  await openrouter.getByLabel("API key").fill("bad-key-0000000000");
  await fillOwnPassword(page, openrouter);
  await openrouter.getByRole("button", { name: "Check and save" }).click();
  await expect(openrouter.getByRole("alert")).toHaveText("Not saved: the provider refused the key (invalid_key).");
  await openrouter.getByLabel("API key").fill("down-key-000000000");
  await fillOwnPassword(page, openrouter);
  await openrouter.getByRole("button", { name: "Check and save" }).click();
  await expect(openrouter.getByRole("alert")).toHaveText("Not saved: the provider could not be reached (unreachable).");
  expect(sql("select count(*) from app_setting where name = 'openrouter';").trim()).toBe("0");

  await openrouter.getByLabel("API key").fill(OPENROUTER_KEY);
  await openrouter.getByLabel("Your Hydrophone password").fill("not-the-right-one");
  await openrouter.getByRole("button", { name: "Check and save" }).click();
  await expect(openrouter.getByRole("alert")).toHaveText("The current password is wrong.");
  expect(sql("select count(*) from app_setting where name = 'openrouter';").trim()).toBe("0");
  await fillOwnPassword(page, openrouter);
  await openrouter.getByRole("button", { name: "Check and save" }).click();
  await expect(toast(page, "OpenRouter connected.")).toBeVisible();
  await expect(openrouter.getByText("Saved: ••••abcd")).toBeVisible();
  await expect(openrouter.getByText("Limit $25.00, used $3.75 (at the last check)")).toBeVisible();
  // Saved: no field until "Change", which starts empty again after "Cancel".
  await expect(openrouter.locator("input")).toHaveCount(0);
  const change = openrouter.getByRole("button", { name: "Change: OpenRouter" });
  await expect(change).toBeFocused();
  await change.press("Enter");
  await expect(openrouter.getByLabel("New API key")).toBeFocused();
  await openrouter.getByLabel("New API key").fill("typed-and-left");
  await openrouter.getByRole("button", { name: "Cancel" }).click();
  await expect(change).toBeFocused();
  await change.click();
  await expect(openrouter.getByLabel("New API key")).toHaveValue("");
  await openrouter.getByRole("button", { name: "Cancel" }).click();

  // Only OpenRouter connected: ElevenLabs cannot be picked, and the functions set to it are not configured.
  const sttProvider = fn(page, STT).getByLabel("Provider");
  await sttProvider.click();
  await expect(page.getByRole("listbox").getByRole("option", { name: "ElevenLabs" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(fn(page, STT).getByText("Connect ElevenLabs to choose it.")).toBeVisible();
  await expect(fn(page, STT).getByText("Not configured")).toBeVisible();
  await expect(fn(page, LLM).getByText("Not configured")).toHaveCount(0);

  await page.reload();
  const html = await page.content();
  const served = await (await page.request.get("/integrations")).text();
  for (const text of [html, served]) expect(text).not.toContain(OPENROUTER_KEY.slice(0, -4));

  // Every function through OpenRouter, each with a Test.
  await runTest(page, LLM);
  await expect(fn(page, LLM).getByRole("status")).toHaveText(/^“Warszawa” in \d+\.\d s$/);
  await choose(sttProvider, "openrouter");
  await expect(fn(page, STT).getByLabel("Model")).toHaveValue("elevenlabs/scribe-v2");
  await runTest(page, STT);
  await expect(fn(page, STT).getByRole("status")).toHaveText(/^“Dzień dobry\. Test\.” in \d+\.\d s$/);
  await choose(fn(page, TTS).getByLabel("Provider"), "openrouter");
  await fn(page, TTS).getByLabel("Voice ID").fill("alloy");
  await runTest(page, TTS);
  await expect(fn(page, TTS).getByRole("status")).toHaveText(/^Sample ready in \d+\.\d s$/);
  await expect(page.getByLabel("Voice sample")).toHaveAttribute("src", /^blob:/);
  // A second Test within 5 seconds is refused.
  await fn(page, LLM).getByRole("button", { name: "Test" }).click();
  await expect(fn(page, LLM).getByRole("alert")).toHaveText("Test failed: too many requests, try again shortly (rate_limited).");

  await fn(page, LLM).getByLabel("Model").fill("unknown/model-x");
  await runTest(page, LLM);
  await expect(fn(page, LLM).getByRole("alert")).toHaveText("Test failed: the provider does not know this model (model_not_found).");
  await fn(page, LLM).getByLabel("Model").fill("anthropic/claude-haiku-5.5");
  await page.getByRole("button", { name: "Save functions" }).click();
  await expect(toast(page, "Functions saved.")).toBeVisible();

  const log = (await (await page.request.get(FAKE_LOG)).json()) as { method: string; path: string; body: { provider?: { zdr?: boolean } } }[];
  // Requests that send data; reads (the key check, 011's ZDR endpoint list) carry no body.
  const posts = log.filter((entry) => entry.method === "POST" && entry.path.startsWith("/openrouter/"));
  expect(posts.length).toBeGreaterThan(0);
  for (const entry of posts) expect(entry.body.provider?.zdr, entry.path).toBe(true);

  // ElevenLabs on the EU host; Scribe transcribes the sample; unknown voices and models are named as such.
  await elevenlabs.getByLabel(/EU data residency/).check();
  await elevenlabs.getByLabel("API key").fill(ELEVENLABS_KEY);
  await fillOwnPassword(page, elevenlabs);
  await elevenlabs.getByRole("button", { name: "Check and save" }).click();
  await expect(toast(page, "ElevenLabs connected.")).toBeVisible();
  await expect(elevenlabs.getByText("Saved: ••••efgh")).toBeVisible();
  await expect(elevenlabs.getByText("EU data residency", { exact: true })).toBeVisible();
  await choose(sttProvider, "elevenlabs");
  await expect(fn(page, STT).getByLabel("Model")).toHaveValue("scribe_v3");
  await runTest(page, STT);
  await expect(fn(page, STT).getByRole("status")).toHaveText(/^“Dzień dobry\. Test\.” in \d+\.\d s$/);
  await choose(fn(page, TTS).getByLabel("Provider"), "elevenlabs");
  await fn(page, TTS).getByLabel("Voice ID").fill("missing");
  await runTest(page, TTS);
  await expect(fn(page, TTS).getByRole("alert")).toHaveText("Test failed: the provider does not know this voice (voice_not_found).");
  await fn(page, TTS).getByLabel("Voice ID").fill("pl-voice-1");
  await page.getByRole("button", { name: "Save functions" }).click();
  await expect(toast(page, "Functions saved.")).toBeVisible();

  // Removing a key (confirmed) leaves the functions that use it not configured.
  await elevenlabs.getByRole("button", { name: "Remove key: ElevenLabs" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove key" }).click();
  await expect(toast(page, "ElevenLabs key removed.")).toBeVisible();
  await expect(elevenlabs.getByText("Not connected")).toBeVisible();
  await expect(fn(page, STT).getByText("Not configured")).toBeVisible();
  await expect(fn(page, TTS).getByText("Not configured")).toBeVisible();

  const events = sql(`select type || ' ' || coalesce(detail, '') from account_event where actor_id = (select id from "user" where email = '${member.email}') order by created_at;`);
  expect(events.trim().split("\n")).toEqual([
    "ai_key_saved openrouter",
    "ai_settings_saved llm openrouter/anthropic/claude-haiku-5.5 · stt openrouter/elevenlabs/scribe-v2 · tts openrouter/microsoft/mai-voice-2.1-flash (alloy) · assistant openrouter/anthropic/claude-haiku-5.5",
    "ai_key_saved elevenlabs (EU)",
    "ai_settings_saved llm openrouter/anthropic/claude-haiku-5.5 · stt elevenlabs/scribe_v3 · tts elevenlabs/eleven_multilingual_v2 (pl-voice-1) · assistant openrouter/anthropic/claude-haiku-5.5",
    "ai_key_removed elevenlabs",
  ]);
  for (const key of [OPENROUTER_KEY, ELEVENLABS_KEY]) expect(events).not.toContain(key.slice(0, -4));
  expect(sql("select value from app_setting where name in ('openrouter', 'elevenlabs');")).not.toContain("e2e-fake-key");
});
