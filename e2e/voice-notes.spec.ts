import type { Page } from "@playwright/test";
import { choose, createMember, expect, FAKE_AI, hitHeight, pressTwice, signIn, sql, tag, test, toast, fillOwnPassword, openSaved } from "./fixtures";

// Runs in the "voice" project (playwright.config.ts): Chromium's fake microphone, after the providers spec, because both
// change the instance-wide speech settings. Transcription goes to e2e/fake-ai, which answers "Dzień dobry. Test.".
test.describe.configure({ mode: "serial" });

const FAKE_LOG = `${FAKE_AI}/__log`;
const TRANSCRIPT = "Dzień dobry. Test.";
type Logged = { method: string; path: string; body: { model_id?: string; language_code?: string; file?: string; keyterms?: string[] } };

const person = (label: string) => sql(`insert into person (first_name, last_name) values ('Łucja', '${label}') returning id;`).trim();
const fakeLog = async (page: Page) => (await (await page.request.get(FAKE_LOG)).json()) as Logged[];

async function record(page: Page, ms = 1_500) {
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop and save" })).toBeFocused();
  await page.waitForTimeout(ms);
  await page.getByRole("button", { name: "Stop and save" }).click();
}

async function connectElevenLabs(page: Page) {
  await page.goto("/integrations");
  const card = page.getByRole("group", { name: "ElevenLabs", exact: true });
  await openSaved(card);
  await card.getByLabel(/API key/).fill("xi-e2e-voice-key-0000wxyz");
  await fillOwnPassword(page, card);
  await card.getByRole("button", { name: /^Check and (save|replace)$/ }).click();
  await expect(toast(page, "ElevenLabs connected.")).toBeVisible();
}

test.beforeAll(() => {
  // Start without a provider; the default functions transcribe with ElevenLabs Scribe.
  sql("delete from app_setting where name in ('openrouter', 'elevenlabs', 'ai_functions');");
});

test("a note recorded on a person page waits for a provider, then shows the transcript; playback is for members only", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const t = tag();
  const personId = person(`Głos${t}`);
  await signIn(page, createMember("voice"));
  await page.goto(`/people/${personId}`);
  const started = (await fakeLog(page)).length;
  await record(page);
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  const note = page.getByRole("listitem").filter({ has: page.locator("audio") });
  await expect(note.getByText("Waiting for a transcription provider")).toBeVisible({ timeout: 20_000 });
  await expect(note.getByText(/^\d:\d\d$/)).toBeVisible();
  expect(sql(`select count(*) from note where kind = 'voice' and person_id = '${personId}';`).trim()).toBe("1");

  // The member's own recording plays from an authorised, uncached stream (with ranges for Safari).
  const src = (await note.locator("audio").getAttribute("src")) ?? "";
  expect(src).toMatch(/^\/api\/voice-notes\/[0-9a-f-]{36}\/audio$/);
  expect((await page.request.head(src)).status()).toBe(200);
  const audio = await page.request.get(src);
  expect(audio.status()).toBe(200);
  expect(audio.headers()).toMatchObject({ "content-type": "audio/webm", "cache-control": "private, no-store", "content-disposition": "inline", "accept-ranges": "bytes" });
  expect(audio.headers()["content-security-policy"]).toContain("sandbox");
  const body = await audio.body();
  expect([...body.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  const range = await page.request.get(src, { headers: { Range: "bytes=0-1" } });
  expect(range.status()).toBe(206);
  expect(range.headers()["content-range"]).toBe(`bytes 0-1/${body.length}`);
  const visitor = await browser.newContext();
  expect((await visitor.request.get(src)).status()).toBe(401);
  await visitor.close();

  // Configuring a provider queues the waiting note.
  await connectElevenLabs(page);
  await page.goto(`/people/${personId}`);
  await expect(note.getByText(TRANSCRIPT)).toBeVisible({ timeout: 30_000 });
  await expect(note.getByText("Waiting for a transcription provider")).toHaveCount(0);
  const calls = (await fakeLog(page)).slice(started);
  // Waiting notes left by earlier runs are transcribed along with this one.
  const stt = calls.filter((c) => c.method === "POST" && c.path === "/elevenlabs/v1/speech-to-text");
  expect(stt.length).toBeGreaterThan(0);
  // The member signed in with an English browser: English, not the Polish default.
  expect(stt.at(-1)?.body).toMatchObject({ model_id: "scribe_v3", language_code: "en", file: "audio/webm" });
  expect(stt.at(-1)?.body.keyterms).toContain(`Łucja Głos${t}`);
  // Not kept in the ElevenLabs history.
  expect(calls.some((c) => c.method === "DELETE" && c.path.startsWith("/elevenlabs/v1/speech-to-text/transcripts/"))).toBe(true);
});

test("a note recorded on the home page lands in the Voice inbox and can be assigned", async ({ page }) => {
  const t = tag();
  const personId = person(`Skrzynka${t}`);
  const member = createMember("voiceinbox");
  await signIn(page, member);
  await page.goto("/");
  await record(page);
  await expect(toast(page, "Voice note saved. Transcribing…")).toBeVisible();
  const id = sql(`select n.id from note n join "user" u on u.id = n.author_id where u.email = '${member.email}' and n.person_id is null;`).trim();
  await page.getByRole("link", { name: "Voice inbox" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Voice inbox" })).toBeVisible();
  const item = page.getByRole("listitem").filter({ has: page.locator(`audio[src="/api/voice-notes/${id}/audio"]`) });
  await expect(item.getByText(TRANSCRIPT)).toBeVisible({ timeout: 30_000 });
  await item.getByRole("button", { name: "Assign to a person, company or deal" }).click();
  await choose(item.getByLabel("Record type"), "person");
  await item.getByRole("combobox", { name: "Record", exact: true }).fill(`Skrzynka${t}`);
  await page.getByRole("listbox", { name: "Record" }).getByRole("option", { name: `Łucja Skrzynka${t}` }).click();
  await item.getByRole("button", { name: "Assign" }).click();
  await expect(toast(page, `Moved to Łucja Skrzynka${t}`)).toBeVisible();
  await page.goto(`/people/${personId}`);
  await expect(page.getByRole("listitem").filter({ hasText: TRANSCRIPT })).toBeVisible();
});

test("offline, a recording waits on the device and uploads once when the connection returns, even after a lost answer", async ({ page, context }) => {
  test.setTimeout(60_000);
  const personId = person(`Offline${tag()}`);
  await signIn(page, createMember("voiceoffline"));
  await page.goto(`/people/${personId}`);
  await context.setOffline(true);
  await record(page);
  await expect(toast(page, "Saved on this device. It uploads when you are back online.")).toBeVisible();
  const badge = page.getByRole("button", { name: "1 waiting" });
  await expect(badge).toBeVisible();
  await badge.click();
  const sheet = page.getByRole("dialog", { name: "Waiting on this device" });
  await expect(sheet.locator("audio")).toHaveAttribute("src", /^blob:/);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toHaveCount(0);

  // Back online, but the server's answer is lost: the recording stays on the device although the note was saved.
  // On the context: the service worker sees the request first, and page routes do not apply to it.
  await context.route("**/api/voice-notes", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await context.setOffline(false);
  await expect.poll(() => sql(`select count(*) from note where person_id = '${personId}';`).trim(), { timeout: 10_000 }).toBe("1");
  await expect(badge).toBeVisible();
  // A retry may still be inside the handler (fetched, not yet aborted): wait for it instead of racing it.
  await context.unrouteAll({ behavior: "wait" });

  // The app closed and opened again: the upload is repeated and recognised, still one note.
  await page.close();
  const again = await context.newPage();
  await again.goto(`/people/${personId}`);
  await expect(again.getByRole("button", { name: "1 waiting" })).toHaveCount(0, { timeout: 10_000 });
  await expect(again.getByRole("listitem").filter({ has: again.locator("audio") })).toHaveCount(1);
  expect(sql(`select count(*) from note where person_id = '${personId}';`).trim()).toBe("1");
});

test("discarding a waiting recording asks first, and a double click never deletes the next one", async ({ page, context }) => {
  test.setTimeout(60_000);
  const personId = person(`Odrzuc${tag()}`);
  await signIn(page, createMember("voicediscard"));
  // A phone: the question opens over the list, so a second click can land on its buttons.
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(`/people/${personId}`);
  await context.setOffline(true);
  for (const count of [1, 2, 3]) {
    await record(page, 1_200);
    await expect(page.getByRole("button", { name: `${count} waiting` })).toBeVisible();
    // Record has just come back where Stop was: pressed at once, it would take it for a second click.
    await page.waitForTimeout(700);
  }
  await page.getByRole("button", { name: "3 waiting" }).click();
  const sheet = page.getByRole("dialog", { name: "Waiting on this device" });
  const rows = sheet.getByRole("listitem");
  const question = page.getByRole("alertdialog", { name: "Discard this recording?" });
  await expect(rows).toHaveCount(3);
  // The only copy can be listened to before it is discarded, on the narrowest phone too.
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const play = rows.first().getByRole("button", { name: /^Play recording from/ });
    await expect(play).toBeInViewport({ ratio: 1 });
    expect(await hitHeight(play)).toBeGreaterThanOrEqual(40);
    const [player, card] = await Promise.all([rows.first().getByRole("slider").boundingBox(), rows.first().boundingBox()]);
    expect(player!.width).toBeGreaterThan(card!.width / 3);
    expect(player!.x + player!.width).toBeLessThan(card!.x + card!.width);
  }
  await page.setViewportSize({ width: 390, height: 700 });
  await rows.first().getByRole("button", { name: /^Play recording from/ }).click();
  await expect(rows.first().getByRole("button", { name: /^Pause recording from/ })).toBeVisible();
  for (const index of [0, 1, 2]) {
    await rows.nth(index).getByRole("button", { name: "Discard" }).dblclick({ delay: 50 });
    await expect(question).toContainText(/length 0:0\d.*no copy.*cannot be undone/);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(rows).toHaveCount(3);
  }
  // From the keyboard: Enter twice opens the question and cancels it.
  await rows.first().getByRole("button", { name: "Discard" }).press("Enter");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(question).toHaveCount(0);
  await expect(rows).toHaveCount(3);
  const confirm = question.getByRole("button", { name: "Discard recording" });
  // Too soon to have been read: ignored, the question stays. In the page, so that a slow machine is still fast enough.
  await rows.first().getByRole("button", { name: "Discard" }).evaluate(async (button: HTMLElement) => {
    button.click();
    let destructive: HTMLElement | null = null;
    while (!(destructive = document.querySelector('[role="alertdialog"] [data-slot="alert-dialog-action"]'))) await new Promise(requestAnimationFrame);
    destructive.click();
  });
  await expect(question).toBeVisible();
  await page.waitForTimeout(700);
  await confirm.dblclick({ delay: 50 });
  // The second click neither deletes the next recording nor asks about it.
  await page.waitForTimeout(700);
  await expect(question).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  // The focus goes to the list itself, never to the next recording's buttons.
  await expect(sheet).toBeFocused();
  // The red button exactly over the row's own "Discard", where the next recording then slides up: a click after the
  // question has closed is still the second one. The dialog hangs outside the list in the page, but belongs to its row.
  const discard = rows.first().getByRole("button", { name: "Discard" });
  const place = (await discard.boundingBox())!;
  const spot = [place.x + place.width / 2, place.y + place.height / 2] as const;
  await discard.press("Enter");
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.evaluate((button, [x, y]) => {
    button.closest<HTMLElement>('[role="alertdialog"]')!.style.animation = "none";
    const at = button.getBoundingClientRect();
    button.style.translate = `${x - at.x - at.width / 2}px ${y - at.y - at.height / 2}px`;
  }, spot);
  await page.mouse.click(...spot);
  await expect(rows).toHaveCount(1);
  await expect(question).toHaveCount(0);
  await page.mouse.click(...spot);
  await page.waitForTimeout(300);
  await expect(question).toHaveCount(0);
  await expect(rows).toHaveCount(1);
});

test("a second press on Record keeps recording, and on Discard starts nothing", async ({ page }) => {
  const personId = person(`Podwojne${tag()}`);
  await signIn(page, createMember("voicetwice"));
  await page.goto(`/people/${personId}`);
  const start = page.getByRole("button", { name: "Record a voice note" });
  const stop = page.getByRole("button", { name: "Stop and save" });
  for (const size of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    await pressTwice(page, start);
    await expect(stop).toBeVisible();
    await expect(page.locator("[aria-live]", { hasText: "Recording. Press Stop and save when you are done." })).toHaveCount(1);
    await pressTwice(page, page.getByRole("button", { name: "Discard recording" }));
    await expect(stop).toHaveCount(0);
    await expect(start).toBeVisible();
    await expect(page.locator("[aria-live]", { hasText: "Recording discarded." })).toHaveCount(1);
  }
  // From the keyboard: Record hands the focus to Stop, and Enter again keeps recording.
  await start.press("Enter");
  await expect(stop).toBeFocused();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1_000);
  await expect(stop).toBeVisible();
  await page.getByRole("button", { name: "Discard recording" }).click();
  await expect(start).toBeVisible();
  expect(sql(`select count(*) from note where person_id = '${personId}';`).trim()).toBe("0");
});

for (const by of ["mouse", "keyboard"] as const) {
  test(`one Stop is never lost, however much the page changes meanwhile (${by})`, async ({ page }) => {
    const personId = person(`Stop${tag()}`);
    await signIn(page, createMember("voicestop"));
    // On a phone Stop stands where Record was.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/people/${personId}`);
    const start = page.getByRole("button", { name: "Record a voice note" });
    const stop = page.getByRole("button", { name: "Stop and save" });
    await start.focus();
    const box = (await start.boundingBox())!;
    const press = () => (by === "mouse" ? page.mouse.click(box.x + box.width / 2, box.y + box.height / 2) : page.keyboard.press("Enter"));
    // Things come and go all the time, also next to the buttons and under the finger.
    await page.evaluate(() => {
      setInterval(() => {
        for (const place of [document.body, document.querySelector("main")!, ...document.querySelectorAll("button")]) {
          const old = place.querySelector(":scope > [data-churn]");
          if (old) old.remove();
          else place.insertAdjacentHTML("beforeend", "<i data-churn>&nbsp;</i>");
        }
      }, 40);
    });
    await press();
    await expect(stop).toBeFocused();
    await page.waitForTimeout(1_200);
    await press();
    await expect(stop).toHaveCount(0);
    await expect.poll(() => sql(`select count(*) from note where person_id = '${personId}';`).trim()).toBe("1");
  });
}

test("signing out with recordings still on the device warns first and then deletes them", async ({ page, context }) => {
  const personId = person(`Wyloguj${tag()}`);
  await signIn(page, createMember("voicesignout"));
  await page.goto(`/people/${personId}`);
  await context.setOffline(true);
  await record(page);
  await expect(page.getByRole("button", { name: "1 waiting" })).toBeVisible();
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Recordings not uploaded yet" });
  await expect(dialog).toContainText("1 recording not uploaded yet will be deleted from this device.");
  // Still offline: uploading first keeps it waiting and the dialog open.
  await dialog.getByRole("button", { name: "Upload first" }).click();
  await expect(toast(page, "Still offline or the server is busy.")).toBeVisible();
  // Back online for the sign-out request, with uploads still failing.
  await context.route("**/api/voice-notes", (route) => route.abort());
  await context.setOffline(false);
  await dialog.getByRole("button", { name: "Delete and sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  const left = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open("hydrophone-voice");
      open.onsuccess = () => resolve(open.result);
    });
    return new Promise<number>((resolve) => {
      const count = db.transaction("pending").objectStore("pending").count();
      count.onsuccess = () => resolve(count.result);
    });
  });
  expect(left).toBe(0);
  expect(sql(`select count(*) from note where person_id = '${personId}';`).trim()).toBe("0");
});

test("signing out while recording: the recording is counted with the waiting ones and does not stay on the device", async ({ page, context }) => {
  await page.addInitScript(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (wanted) => ((window as unknown as { mic: MediaStream }).mic = await ask(wanted));
  });
  const personId = person(`WTrakcie${tag()}`);
  await signIn(page, createMember("voicerunning"));
  await page.goto(`/people/${personId}`);
  await context.route("**/api/voice-notes", (route) => route.abort());
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop and save" })).toBeVisible();
  await page.waitForTimeout(1_500);
  await page.getByRole("button", { name: /Account menu/ }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  const dialog = page.getByRole("alertdialog", { name: "Recordings not uploaded yet" });
  await expect(dialog).toContainText("1 recording not uploaded yet will be deleted from this device.");
  await dialog.getByRole("button", { name: "Delete and sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in/);
  const left = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open("hydrophone-voice");
      open.onsuccess = () => resolve(open.result);
    });
    const count = (store: string) => new Promise<number>((resolve) => {
      const all = db.transaction(store).objectStore(store).count();
      all.onsuccess = () => resolve(all.result);
    });
    return [await count("pending"), await count("pieces"), (window as unknown as { mic: MediaStream }).mic.getTracks().map((track) => track.readyState)];
  });
  expect(left).toEqual([0, 0, ["ended"]]);
});

test("a blocked microphone is explained and nothing is recorded", async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
  });
  await signIn(page, createMember("voicedenied"));
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(toast(page, /Microphone blocked\. Allow it in the site settings/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Stop and save" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /waiting$/ })).toHaveCount(0);
});

test("the recorder warns at 9 minutes and stops at 10, keeping the recording", async ({ page }) => {
  await page.clock.install();
  const personId = person(`Limit${tag()}`);
  await signIn(page, createMember("voicelimit"));
  await page.goto(`/people/${personId}`);
  await page.getByRole("button", { name: "Record a voice note" }).click();
  await expect(page.getByRole("button", { name: "Stop and save" })).toBeVisible();
  // Some real audio first: the fake clock moves the timer, not the microphone.
  await page.waitForTimeout(1_500);
  await page.clock.fastForward("09:01");
  await expect(page.getByText("1 min left")).toBeVisible();
  await page.clock.fastForward("01:00");
  await expect(page.getByRole("button", { name: "Stop and save" })).toHaveCount(0);
  await expect.poll(() => sql(`select duration_ms from note where person_id = '${personId}';`).trim(), { timeout: 10_000 }).toBe("600000");
});

test("a failed transcription shows its reason and Retry transcribes it", async ({ page }) => {
  test.setTimeout(60_000);
  const personId = person(`Błąd${tag()}`);
  await signIn(page, createMember("voiceretry"));
  await connectElevenLabs(page);
  sql(`insert into app_setting (name, value) values ('ai_functions', '{"llm":{"provider":"openrouter","model":"google/gemini-3.8-flash"},"stt":{"provider":"elevenlabs","model":"scribe_broken"},"tts":{"provider":"elevenlabs","model":"eleven_multilingual_v2","voice":""}}') on conflict (name) do update set value = excluded.value;`);
  await page.goto(`/people/${personId}`);
  await record(page);
  const note = page.getByRole("listitem").filter({ has: page.locator("audio") });
  await expect(note.getByText("Transcription failed")).toBeVisible({ timeout: 30_000 });
  await expect(note.getByText("The provider answered with an error (http_422).")).toBeVisible();
  sql("delete from app_setting where name = 'ai_functions';");
  await note.getByRole("button", { name: "Retry transcription" }).click();
  await expect(note.getByText(TRANSCRIPT)).toBeVisible({ timeout: 30_000 });
});

test("recordings are kept 30 days by default; a member can change it or keep them forever", async ({ page }) => {
  sql("delete from app_setting where name = 'recording_retention';");
  await signIn(page, createMember("voiceretention"));
  await page.goto("/integrations");
  const section = page.getByRole("region", { name: "Recordings" });
  await expect(section.getByLabel("Keep recordings for (days)")).toHaveValue("30");
  await section.getByLabel("Keep recordings for (days)").fill("0");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("Enter a whole number of days from 1 to 3650.")).toBeVisible();
  await section.getByLabel("Keep recordings for (days)").fill("7");
  await section.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Recordings are kept for 7 days.")).toBeVisible();
  expect(sql("select value from app_setting where name = 'recording_retention';").trim()).toBe('{"days":7}');
  await section.getByLabel("Keep recordings forever").check();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Recordings are kept forever.")).toBeVisible();
  expect(sql("select value from app_setting where name = 'recording_retention';").trim()).toBe('{"days":null}');
  sql("delete from app_setting where name = 'recording_retention';");
});
