import type { Page } from "@playwright/test";
import { choose, createMember, expect, newUserPage, signIn, signOut, sql, tag, test, toast, type Member, wcagViolations } from "./fixtures";
import { compose, inbox } from "./mail";
import { decrypt, type PushKeys, pushes, stubPush, stubState } from "./push";

// Runs in its own project with the new headless Chromium and the notifications permission (research.md, T001); the
// browser's push service is stubbed (push.ts) and messages land in the fake push service in fake-ai.
// Fixed past days in February 2000 keep the worker's real-time runs out of the assertions; pushes are matched by Topic
// or tag. Every member here has the morning email off: their 2000 tasks must not reach tasks.spec's morning run.

const devices: { id: string; keys: PushKeys }[] = [];
// Titles seeded while titles are off: no decrypted payload of this spec may contain one (SC-003).
const privateTitles: string[] = [];

const memberId = (m: Member) => `(select id from "user" where email = '${m.email}')`;
const endpoint = (id: string) => `http://fake-ai:3006/push/${id}`;
// The device's rows under any of its endpoints (a new subscription gets a new one: <id>-k2, …).
const rows = (id: string) => sql(`select count(*) from push_subscription where endpoint like '${endpoint(id)}%';`).trim();
const cli = (...args: string[]) => compose("exec", "-T", "web", "node", "cli.mjs", ...args);
const topic = (taskId: string) => taskId.replaceAll("-", "");

function pushMember(label: string) {
  const member = createMember(label);
  sql(`update "user" set task_email = false where email = '${member.email}';`);
  return member;
}
function seedTask(member: Member, title: string, due: string, time: string | null) {
  if (!title.startsWith("Shown")) privateTitles.push(title);
  return sql(`insert into task (title, due_date, due_time, assignee_id) values ('${title}', '${due}', ${time ? `'${time}'` : "null"}, ${memberId(member)}) returning id;`).trim();
}
async function stub(page: Page, prefix = "dev") {
  const id = `${prefix}-${tag()}${tag()}`;
  const keys = await stubPush(page.context(), id);
  devices.push({ id, keys });
  return { id, keys };
}
/** Account → "Notifications on this device", once the load-time sync has said the device is off. */
async function turnOn(page: Page) {
  await page.goto("/account");
  const box = page.getByLabel("Notifications on this device");
  await expect(box).toBeEnabled();
  await box.check();
  await expect(toast(page, "Notifications are on for this device")).toBeVisible();
}

test.afterAll(async () => {
  for (const { id, keys } of devices) {
    for (const push of await pushes(id)) {
      const text = JSON.stringify(decrypt(push.body, keys));
      for (const title of privateTitles) expect(text).not.toContain(title);
    }
  }
});

test("US1: turn on this device, get a test notification, turn it off", async ({ page }) => {
  const { id, keys } = await stub(page);
  await signIn(page, pushMember("push-on"));
  await turnOn(page);
  expect(rows(id)).toBe("1");

  await page.getByRole("button", { name: "Send a test notification" }).click();
  await expect(toast(page, "Test notification sent")).toBeVisible();
  const [sent] = await pushes(id);
  expect(sent).toMatchObject({ vapid: true, encoding: "aes128gcm", ttl: "600", topic: "test" });
  expect(decrypt(sent.body, keys).notification).toMatchObject({ title: "Hydrophone", body: "Notifications work" });

  await page.getByLabel("Notifications on this device").uncheck();
  await expect(toast(page, "Notifications are off for this device")).toBeVisible();
  expect(rows(id)).toBe("0");
  expect(await stubState(page)).toEqual({ subscribed: false, unsubscribed: true });
});

test("US2 and US4: a timed reminder at the lead time, once, generic until titles are on; none in quiet hours", async ({ page }) => {
  const { id, keys } = await stub(page);
  const member = pushMember("push-timed");
  await signIn(page, member);
  await turnOn(page);
  await choose(page.getByLabel("Remind me"), "15 minutes before");
  await expect(toast(page, "Saved.")).toBeVisible();

  const t = tag();
  const due = seedTask(member, `Zadzwoń do Acme ${t}`, "2000-02-15", "14:00");
  const run = (at: string) => expect(cli("send-push-reminders", "--now", at)).toMatch(/push reminders: \d+ sent, 0 failed/);
  run("2000-02-15T12:45:00Z"); // 13:45 Warsaw
  const mine = async (taskId: string) => (await pushes(id)).filter((p) => p.topic === topic(taskId));
  const [reminder] = await mine(due);
  expect(reminder).toMatchObject({ vapid: true, urgency: "high" });
  expect(Number(reminder.ttl)).toBeGreaterThan(0);
  expect(decrypt(reminder.body, keys).notification).toMatchObject({ title: "Hydrophone", body: "Task at 14:00", tag: `task-${due}` });
  run("2000-02-15T12:50:00Z");
  expect(await mine(due)).toHaveLength(1);

  const late = seedTask(member, `Późno ${t}`, "2000-02-15", "22:00");
  run("2000-02-15T20:45:00Z"); // 21:45 Warsaw
  expect(await mine(late)).toEqual([]);

  await page.getByLabel("Show task titles in notifications").check();
  await expect(toast(page, "Saved.").last()).toBeVisible();
  await expect.poll(() => sql(`select push_titles from "user" where email = '${member.email}';`).trim()).toBe("t");
  const shown = seedTask(member, `Shown ${t}`, "2000-02-15", "15:00");
  run("2000-02-15T13:45:00Z");
  const [titled] = await mine(shown);
  expect(decrypt(titled.body, keys).notification).toMatchObject({ title: "Task at 15:00", body: `Shown ${t}` });
});

test("US2: a device the push service has dropped is removed at the next send", async ({ page }) => {
  const { id } = await stub(page, "gone");
  const member = pushMember("push-gone");
  await signIn(page, member);
  await turnOn(page);
  expect(rows(id)).toBe("1");
  seedTask(member, `Gone ${tag()}`, "2000-02-15", "16:00");
  expect(cli("send-push-reminders", "--now", "2000-02-15T15:00:00Z")).toMatch(/push reminders: \d+ sent, 0 failed/);
  expect(rows(id)).toBe("0");
});

test("US3: the morning summary by push only", async ({ page }) => {
  const { id, keys } = await stub(page);
  const member = pushMember("push-morning");
  await signIn(page, member);
  await turnOn(page);
  // Both tasks before the channel is on: another run of the morning job never sees this member with one.
  const t = tag();
  seedTask(member, `Poranek A ${t}`, "2000-02-16", null);
  seedTask(member, `Poranek B ${t}`, "2000-02-16", null);
  const morning = page.getByRole("group", { name: "Morning summary (7:00)" });
  await expect(morning.getByLabel("Email")).not.toBeChecked();
  await morning.getByLabel("Push notification").check();
  await expect(toast(page, "Saved.")).toBeVisible();
  await expect.poll(() => sql(`select task_push from "user" where email = '${member.email}';`).trim()).toBe("t");

  expect(cli("send-task-reminders", "--now", "2000-02-16T06:30:00Z")).toMatch(/push summaries: \d+ sent, 0 failed/);
  const summaries = (await pushes(id)).map((p) => ({ ...p, payload: decrypt(p.body, keys) })).filter((p) => p.payload.notification.tag === "summary-2000-02-16");
  expect(summaries).toHaveLength(1);
  expect(summaries[0]).toMatchObject({ topic: "summary", urgency: "normal" });
  expect(summaries[0].payload.notification).toMatchObject({ title: "Hydrophone", body: "2 tasks for today" });
  expect(await inbox(member.email).catch(() => [])).toEqual([]);
});

test("US5: signing out removes the device; the next member on a shared device does not inherit it", async ({ page }) => {
  const { id } = await stub(page);
  await signIn(page, pushMember("push-out"));
  await turnOn(page);
  await signOut(page);
  expect(await stubState(page)).toEqual({ subscribed: false, unsubscribed: true });
  expect(rows(id)).toBe("0");

  // Member A's session ends without a sign-out (as on expiry); member B signs in on the same page.
  const a = pushMember("push-a");
  await signIn(page, a);
  await turnOn(page);
  sql(`delete from session where user_id = ${memberId(a)};`);
  expect(sql(`select session_id is null from push_subscription where endpoint like '${endpoint(id)}%';`).trim()).toBe("t");
  await signIn(page, pushMember("push-b"));
  await expect.poll(() => rows(id)).toBe("0");
  await expect.poll(async () => (await stubState(page)).unsubscribed).toBe(true);
  await page.goto("/account");
  await expect(page.getByLabel("Notifications on this device")).toBeEnabled();
  await expect(page.getByLabel("Notifications on this device")).not.toBeChecked();
});

test("US5: a password change elsewhere detaches the device; signing in again re-attaches it", async ({ page, browser }) => {
  const { id } = await stub(page);
  const member = pushMember("push-pass");
  await signIn(page, member);
  await turnOn(page);

  const other = await newUserPage(browser);
  await signIn(other, member);
  await other.goto("/account");
  const password = `e2e-new-${tag()}${tag()}${tag()}`;
  await other.getByLabel("Current password").fill(member.password);
  await other.getByLabel("New password", { exact: true }).fill(password);
  await other.getByLabel("Repeat new password").fill(password);
  await other.getByRole("button", { name: "Change password" }).click();
  await expect(other.getByText("Password changed. Your other sessions and open invites have ended.")).toBeVisible();
  await other.context().close();
  const detached = () => sql(`select session_id is null from push_subscription where endpoint = '${endpoint(id)}';`).trim();
  expect(detached()).toBe("t");

  await signIn(page, { email: member.email, password });
  await expect.poll(detached).toBe("f");
  expect(await stubState(page)).toEqual({ subscribed: true, unsubscribed: false });
});

test("US5: the browser that changes the password keeps its reminders", async ({ page }) => {
  const { id } = await stub(page);
  const member = pushMember("push-own");
  await signIn(page, member);
  await turnOn(page);
  const session = () => sql(`select coalesce(session_id, '') from push_subscription where endpoint = '${endpoint(id)}';`).trim();
  const before = session();
  const password = `e2e-new-${tag()}${tag()}${tag()}`;
  await page.getByLabel("Current password").fill(member.password);
  await page.getByLabel("New password", { exact: true }).fill(password);
  await page.getByLabel("Repeat new password").fill(password);
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Password changed.")).toBeVisible();
  await expect.poll(session).toMatch(/.+/);
  expect(session()).not.toBe(before);
  expect(await stubState(page)).toEqual({ subscribed: true, unsubscribed: false });
});

test("FR-013: after the server key is replaced, the device re-subscribes on the next load and stays on", async ({ page }) => {
  const { id, keys } = await stub(page);
  const member = pushMember("push-rekey");
  await signIn(page, member);
  await turnOn(page);
  const device = () => sql(`select endpoint || ' ' || vapid_key_id from push_subscription where user_id = ${memberId(member)};`).trim();
  const oldKey = device().split(" ")[1];
  // As after an operator removed an unreadable key: the next use generates a new one.
  sql(`delete from app_setting where name = 'web_push';`);
  await page.goto("/account");
  await expect.poll(device).toMatch(new RegExp(`^${endpoint(id)}-k2 `));
  expect(device().split(" ")[1]).not.toBe(oldKey);
  await expect(page.getByLabel("Notifications on this device")).toBeChecked();

  const due = seedTask(member, `Rekey ${tag()}`, "2000-02-15", "17:00");
  expect(cli("send-push-reminders", "--now", "2000-02-15T16:00:00Z")).toMatch(/push reminders: \d+ sent, 0 failed/);
  const [reminder] = (await pushes(id)).filter((p) => p.topic === topic(due));
  expect(reminder.id).toBe(`${id}-k2`);
  expect(decrypt(reminder.body, keys).notification).toMatchObject({ title: "Hydrophone", body: "Task at 17:00" });
});

test("US1: iPhone in a Safari tab gets install guidance; blocked notifications say so", async ({ browser }) => {
  const member = pushMember("push-ios");
  const iphone = await newUserPage(browser, {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
    viewport: { width: 390, height: 844 },
  });
  await iphone.addInitScript(() => {
    // Safari tabs on iOS have neither API.
    delete (window as Partial<typeof window>).PushManager;
    delete (window as Partial<typeof window>).Notification;
  });
  await signIn(iphone, member);
  await iphone.goto("/account");
  await expect(iphone.getByText("On iPhone and iPad, notifications work in the app added to the Home Screen")).toBeVisible();
  await expect(iphone.getByLabel("Notifications on this device")).toHaveCount(0);
  expect(await wcagViolations(iphone)).toEqual([]);
  await iphone.context().close();

  const blocked = await newUserPage(browser);
  await blocked.addInitScript(() => Object.defineProperty(Notification, "permission", { get: () => "denied" }));
  await signIn(blocked, member);
  await blocked.goto("/account");
  await expect(blocked.getByText("Notifications are blocked for this site.")).toBeVisible();
  await expect(blocked.getByLabel("Notifications on this device")).toHaveCount(0);
  await blocked.context().close();
});

test("the service worker shows every push, declarative or unreadable", async ({ page }) => {
  await page.goto("/sign-in");
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const cdp = await page.context().newCDPSession(page);
  const origin = new URL(page.url()).origin;
  const { promise: registration, resolve } = Promise.withResolvers<string>();
  cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
    const found = registrations.find((r) => !r.isDeleted && r.scopeURL.startsWith(origin));
    if (found) resolve(found.registrationId);
  });
  await cdp.send("ServiceWorker.enable");
  const registrationId = await registration;
  const declarative = { web_push: 8030, notification: { title: "Task at 14:00", body: "x", navigate: `${origin}/tasks`, tag: "task-sw", lang: "en", silent: false } };
  // Asking for the shown notifications while one is just being shown makes Chrome drop it (about 1 in 80): asked once,
  // after the worker is done.
  const worker = page.context().serviceWorkers()[0];
  await worker.evaluate(() => {
    const scope = self as unknown as { registration: ServiceWorkerRegistration; shown: number };
    const show = scope.registration.showNotification.bind(scope.registration);
    scope.shown = 0;
    scope.registration.showNotification = async (...args) => {
      await show(...args);
      scope.shown += 1;
    };
  });
  const shown = () => worker.evaluate(() => (self as unknown as { shown: number }).shown);
  const titles = () => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => n.title).sort());
  // One push at a time: each is checked once its notification is shown.
  await cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data: JSON.stringify(declarative) });
  await expect.poll(shown, { timeout: 20_000 }).toBe(1);
  expect(await titles()).toEqual(["Task at 14:00"]);
  await cdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId, data: "not json" });
  await expect.poll(shown, { timeout: 20_000 }).toBe(2);
  expect(await titles()).toEqual(["Hydrophone", "Task at 14:00"]);
});
