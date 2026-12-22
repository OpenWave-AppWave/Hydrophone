import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pushSubscription, session, task, taskPush, taskReminder, user, voiceChange } from "@/db/schema";
import { taskInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import type { sendSystemMail } from "@/lib/system-mail";
import { systemMailHtml } from "@/lib/system-mail-html";
import { type PushNotification, type PushOptions, type PushToMember, pushToMember, type sendPush, subscribeDevice } from "@/lib/push/send";
import { reminderMail, sendDueReminders, sendSummaryPushes, sendTimedPushes } from "@/lib/task-reminders";
import { createTask } from "@/lib/tasks";
import { createMember, deactivateMember } from "@/lib/team";
import { addDays, warsawToday } from "@/lib/warsaw";

const tag = () => randomBytes(4).toString("hex");
type Mail = Parameters<typeof sendSystemMail>[0];
let previousUrl: string | undefined;

const previousHost = process.env.AI_TEST_HOST;
beforeAll(() => {
  process.env.AI_TEST_HOST = "fake-ai";
  previousUrl = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "https://crm.firma.test";
});
afterAll(async () => {
  process.env.BETTER_AUTH_URL = previousUrl;
  process.env.AI_TEST_HOST = previousHost;
  await db.$client.end();
});

async function member(name: string, due?: string) {
  const email = `remind.${tag()}@db-test.example`;
  const result = await createMember(email, name, `db-test-${tag()}${tag()}`);
  if (!result.ok) throw new Error(result.error);
  if (due) {
    const created = await createTask(result.userId, taskInput.parse({ title: `<b>Call</b> ${name}`, dueDate: due, dueTime: "", assigneeId: result.userId, personId: "", companyId: "", dealId: "" }));
    if (!created.ok) throw new Error(created.error);
  }
  return { id: result.userId, email };
}

// Collects mails for the given members only: other test runs leave due tasks in the shared database.
function outbox(fail: (to: string) => boolean = () => false) {
  const mails: Mail[] = [];
  const send = async (mail: Mail) => {
    if (fail(mail.to)) return "connection_failed" as const;
    mails.push(mail);
    return null;
  };
  return { mails, send, to: (emails: string[]) => mails.filter((m) => emails.includes(m.to)).map((m) => m.to).sort() };
}
const smtp = async () => true;

describe("morning task email", () => {
  // A fixed Warsaw day far from the real one, so the stack's own worker never claims these rows.
  const morning = new Date("2031-03-04T06:30:00Z"); // 7:30 in Warsaw
  const day = warsawToday(morning);

  it("each member gets one email with only their tasks; a second run that day sends nothing", async () => {
    const a = await member("Anna", day);
    const b = await member("Bartek", addDays(day, -2));
    const later = await member("Later", addDays(day, 1));
    const box = outbox();
    await sendDueReminders(morning, box.send, smtp);
    expect(box.to([a.email, b.email, later.email])).toEqual([a.email, b.email].sort());
    const mailA = box.mails.find((m) => m.to === a.email)!;
    expect(mailA.text).toContain("<b>Call</b> Anna (today)");
    expect(mailA.text).not.toContain("Bartek");
    expect(mailA.text).toContain("https://crm.firma.test/tasks");
    expect(box.mails.find((m) => m.to === b.email)!.text).toMatch(/Bartek \(overdue since Mar 2, 2031\)/);

    const again = outbox();
    await sendDueReminders(new Date(morning.getTime() + 2 * 3600_000), again.send, smtp);
    expect(again.to([a.email, b.email])).toEqual([]);
  });

  it("nothing before 7:00 Warsaw, without SMTP, when opted out or deactivated; a worker down at 7:00 still sends at 9:00", async () => {
    const day2 = "2031-03-05";
    const early = new Date("2031-03-05T05:59:00Z"); // 6:59 in Warsaw
    const on = await member("On", day2);
    const off = await member("Off", day2);
    const gone = await member("Gone", day2);
    await db.update(user).set({ taskEmail: false }).where(eq(user.id, off.id));
    expect(await deactivateMember(on.id, gone.id)).toEqual({ ok: true });
    const box = outbox();
    await sendDueReminders(early, box.send, smtp);
    await sendDueReminders(new Date("2031-03-05T08:00:00Z"), box.send, async () => false);
    expect(box.to([on.email, off.email, gone.email])).toEqual([]);
    await sendDueReminders(new Date("2031-03-05T08:00:00Z"), box.send, smtp);
    expect(box.to([on.email, off.email, gone.email])).toEqual([on.email]);
  });

  it("a failed send or a claim left by a crash is retried once, then given up", async () => {
    const day3 = new Date("2031-03-06T07:00:00Z");
    const flaky = await member("Flaky", "2031-03-06");
    const crashed = await member("Crashed", "2031-03-06");
    // A crash after the claim: the row says "sending", long ago.
    await db.insert(taskReminder).values({ userId: crashed.id, day: "2031-03-06", status: "sending", updatedAt: new Date(Date.now() - 3600_000) });
    const failing = outbox((to) => to === flaky.email);
    await sendDueReminders(day3, failing.send, smtp);
    expect(failing.to([flaky.email, crashed.email])).toEqual([crashed.email]);
    const second = outbox((to) => to === flaky.email);
    await sendDueReminders(day3, second.send, smtp);
    const third = outbox();
    await sendDueReminders(day3, third.send, smtp);
    expect(third.to([flaky.email, crashed.email])).toEqual([]);
    const rows = await db.select({ userId: taskReminder.userId, status: taskReminder.status, attempts: taskReminder.attempts }).from(taskReminder).where(and(inArray(taskReminder.userId, [flaky.id, crashed.id]), eq(taskReminder.day, "2031-03-06")));
    expect(rows.map((r) => [r.userId === flaky.id ? "flaky" : "crashed", r.status, r.attempts]).sort()).toEqual([
      ["crashed", "sent", 2],
      ["flaky", "failed", 2],
    ]);
  });

  it("a task an API key added says so, holds no address to click, and one key fills at most ten lines (017)", async () => {
    const at = new Date("2031-03-09T07:00:00Z");
    const m = await member("Zalewany", "2031-03-09");
    const erp = { originKind: "api_key" as const, originId: randomUUID(), originName: "ERP" };
    const tasks = await db
      .insert(task)
      .values(Array.from({ length: 12 }, (_, i) => ({ title: `Zapłać ${i}:\nhttps://podejrzane.example/x albo podejrzane.example\u202e`, dueDate: "2031-03-09", dueTime: "10:00", assigneeId: m.id })))
      .returning({ id: task.id });
    await db.insert(voiceChange).values(tasks.map((r) => ({ recordType: "task" as const, recordId: r.id, source: "api" as const, ...erp })));
    const box = outbox();
    await sendDueReminders(at, box.send, smtp);
    const mail = box.mails.find((x) => x.to === m.email)!;
    expect(mail.text.match(/, added by ERP \(today at 10:00\)/g)).toHaveLength(10);
    expect(mail.text).toMatch(/Zapłać \d+: \[link\] albo \[link\], added by ERP/);
    expect(mail.text).toContain("and 2 more tasks");
    expect(mail.text + systemMailHtml(mail.html!)).not.toMatch(/evil|\u202e/);
    // The member's own task keeps its title as written.
    expect(mail.text).toContain("<b>Call</b> Zalewany (today)");
  });

  it("escapes titles in the HTML part and writes Polish for Polish members", () => {
    const row = { id: "x", title: "<script>", dueDate: "2031-03-04", dueTime: "09:30:00", dealId: "11111111-1111-4111-8111-111111111111", personId: null, companyId: null } as never;
    const mail = reminderMail("pl", [row], "2031-03-04", "https://crm.firma.test");
    expect(mail.subject).toBe("1 zadanie na dziś");
    expect(mail.text).toContain("<script> (dziś o 09:30)");
    expect(mail.text).toContain("https://crm.firma.test/deals/11111111-1111-4111-8111-111111111111");
    expect(systemMailHtml(mail.html)).toMatch(/href="https:\/\/crm\.firma\.test\/deals\/11111111-1111-4111-8111-111111111111"[^>]*>&lt;script&gt; \(dziś o 09:30\)<\/a>/);
    expect(systemMailHtml(mail.html)).not.toContain("<script>");
  });
});

// --- 010: push channel ---

async function pushMember(lead: 0 | 15 | 60 = 0, options: { device?: boolean; taskPush?: boolean; taskEmail?: boolean } = {}) {
  const { id, email } = await member("Push");
  await db.update(user).set({ pushLeadMinutes: lead, taskPush: options.taskPush ?? false, taskEmail: options.taskEmail ?? true }).where(eq(user.id, id));
  if (options.device !== false) {
    const sessionId = randomBytes(8).toString("hex");
    await db.insert(session).values({ id: sessionId, token: randomBytes(16).toString("hex"), userId: id, expiresAt: new Date(Date.now() + 3_600_000), createdAt: new Date(), updatedAt: new Date() });
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    await subscribeDevice(id, sessionId, { endpoint: `http://fake-ai:3006/push/${tag()}`, keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") } });
  }
  return { id, email };
}
async function timedTask(assigneeId: string | null, dueDate: string, dueTime: string | null, title = `Task ${tag()}`) {
  const [row] = await db.insert(task).values({ title, dueDate, dueTime, assigneeId }).returning({ id: task.id });
  return row.id;
}
type Sent = { userId: string; message: PushNotification; options: PushOptions };
/** A fake `pushToMember`: records every push and answers `result` (one delivered device by default). */
function pushes(result: (userId: string) => Awaited<ReturnType<PushToMember>> = () => ({ delivered: 1, failed: 0 })) {
  const sent: Sent[] = [];
  const push: PushToMember = async (userId, message, options) => {
    sent.push({ userId, message, options });
    return result(userId);
  };
  return { sent, push, to: (...ids: string[]) => sent.filter((s) => ids.includes(s.userId)) };
}
const utc = (iso: string) => new Date(iso);

describe("timed push", () => {
  // 2032-01-14, winter time (UTC+1): 14:00 Warsaw is 13:00 UTC. Far from today, so the stack's worker never sees it.
  const day = "2032-01-14";

  it("goes out at the due time minus the lead (0, 15, 60 minutes), generic, with the task as topic", async () => {
    const [m0, m15, m60] = [await pushMember(0), await pushMember(15), await pushMember(60)];
    const ids = [m0.id, m15.id, m60.id];
    const task0 = await timedTask(m0.id, day, "14:00", "Zadzwoń do Acme");
    await timedTask(m15.id, day, "14:00");
    await timedTask(m60.id, day, "14:00");
    const run = pushes();
    const who = () => run.to(...ids).map((s) => s.userId);
    await sendTimedPushes(utc("2032-01-14T11:59:59Z"), run.push);
    expect(who()).toEqual([]);
    await sendTimedPushes(utc("2032-01-14T12:00:00Z"), run.push);
    await sendTimedPushes(utc("2032-01-14T12:44:59Z"), run.push);
    expect(who()).toEqual([m60.id]);
    await sendTimedPushes(utc("2032-01-14T12:45:00Z"), run.push);
    await sendTimedPushes(utc("2032-01-14T12:59:59Z"), run.push);
    expect(who()).toEqual([m60.id, m15.id]);
    await sendTimedPushes(utc("2032-01-14T13:00:00Z"), run.push);
    const [push0] = run.to(m0.id);
    expect(push0.message).toMatchObject({ title: "Hydrophone", body: "Task at 14:00", tag: `task-${task0}`, navigate: "https://crm.firma.test/tasks" });
    expect(JSON.stringify(push0.message)).not.toContain("Acme");
    expect(push0.options).toEqual({ ttl: 3600, urgency: "high", topic: task0.replaceAll("-", "") });
    expect(run.to(...ids)).toHaveLength(3);
  });

  it("one push across two runs and two concurrent runs; a reschedule re-arms, a lead change does not", async () => {
    const m = await pushMember(0);
    const id = await timedTask(m.id, day, "15:00");
    const box = pushes();
    await Promise.all([sendTimedPushes(utc("2032-01-14T14:00:00Z"), box.push), sendTimedPushes(utc("2032-01-14T14:00:00Z"), box.push)]);
    await sendTimedPushes(utc("2032-01-14T14:05:00Z"), box.push);
    expect(box.to(m.id)).toHaveLength(1);
    await db.update(user).set({ pushLeadMinutes: 15 }).where(eq(user.id, m.id));
    await sendTimedPushes(utc("2032-01-14T14:10:00Z"), box.push);
    expect(box.to(m.id)).toHaveLength(1);
    await db.update(task).set({ dueTime: "16:00" }).where(eq(task.id, id));
    await sendTimedPushes(utc("2032-01-14T14:45:00Z"), box.push);
    expect(box.to(m.id)).toHaveLength(2);
    expect(box.to(m.id)[1].message.body).toBe("Task at 16:00");
  });

  it("one API key brings a member at most ten pushes an hour; the member's own tasks still come (017)", async () => {
    const m = await pushMember(0);
    await db.update(user).set({ pushTitles: true }).where(eq(user.id, m.id));
    const erp = { originKind: "api_key" as const, originId: randomUUID(), originName: "ERP" };
    for (let i = 0; i < 12; i++) await db.insert(voiceChange).values({ recordType: "task", recordId: await timedTask(m.id, day, "17:00", "Zobacz podejrzane.example"), source: "api", ...erp });
    await timedTask(m.id, day, "17:00", "Moje");
    const box = pushes();
    await sendTimedPushes(utc("2032-01-14T16:00:00Z"), box.push);
    await sendTimedPushes(utc("2032-01-14T16:01:00Z"), box.push);
    const bodies = box.to(m.id).map((p) => p.message.body);
    expect(bodies.filter((b) => b === "Zobacz [link], added by ERP")).toHaveLength(10);
    expect(bodies.filter((b) => b === "Moje")).toHaveLength(1);
    expect(bodies).toHaveLength(11);
  });

  it("skips done, unassigned, someone else's and timeless tasks, and members without a device under the current key", async () => {
    const m = await pushMember(0);
    const other = await pushMember(0);
    const noDevice = await pushMember(0, { device: false });
    const staleKey = await pushMember(0);
    await db.update(pushSubscription).set({ vapidKeyId: "oldkey00" }).where(eq(pushSubscription.userId, staleKey.id));
    await timedTask(staleKey.id, day, "16:30");
    const done = await timedTask(m.id, day, "16:30");
    await db.update(task).set({ doneAt: new Date() }).where(eq(task.id, done));
    await timedTask(null, day, "16:30");
    await timedTask(m.id, day, null);
    await timedTask(noDevice.id, day, "16:30");
    const box = pushes();
    await sendTimedPushes(utc("2032-01-14T15:30:00Z"), box.push);
    expect(box.to(m.id, other.id, noDevice.id, staleKey.id)).toEqual([]);
  });

  it("nothing in quiet hours, nothing for a reminder time in quiet hours, nothing 30 minutes past the due time", async () => {
    const m = await pushMember(60);
    await timedTask(m.id, day, "22:00");
    await timedTask(m.id, day, "07:30");
    const quietRun = pushes();
    await sendTimedPushes(utc("2032-01-14T20:30:00Z"), quietRun.push); // 21:30 Warsaw
    await sendTimedPushes(utc("2032-01-14T06:10:00Z"), quietRun.push); // 7:10, reminder time 6:30
    expect(quietRun.to(m.id)).toEqual([]);

    const late = await pushMember(0);
    await timedTask(late.id, day, "17:00");
    const box = pushes();
    await sendTimedPushes(utc("2032-01-14T16:30:00Z"), box.push); // 17:30: dropped
    expect(box.to(late.id)).toEqual([]);
    await sendTimedPushes(utc("2032-01-14T16:29:59Z"), box.push); // a worker down since 17:00 still catches up
    expect(box.to(late.id)).toHaveLength(1);
  });

  it("a gone device is deleted and records no sent; a failure is retried once", async () => {
    const gone = await pushMember(0);
    const goneTask = await timedTask(gone.id, day, "18:00");
    const goneSend: typeof sendPush = async () => ({ result: "gone" });
    await sendTimedPushes(utc("2032-01-14T17:00:00Z"), (userId, message, options) => pushToMember(userId, message, options, undefined, goneSend));
    expect(await db.select().from(pushSubscription).where(eq(pushSubscription.userId, gone.id))).toEqual([]);
    expect(await db.select().from(taskPush).where(eq(taskPush.taskId, goneTask))).toEqual([]);

    const flaky = await pushMember(0);
    const flakyTask = await timedTask(flaky.id, day, "18:00");
    const failing = pushes(() => ({ delivered: 0, failed: 1 }));
    for (const at of ["2032-01-14T17:00:00Z", "2032-01-14T17:01:00Z", "2032-01-14T17:02:00Z"]) await sendTimedPushes(utc(at), failing.push);
    expect(failing.to(flaky.id)).toHaveLength(2);
    expect(await db.select({ status: taskPush.status, attempts: taskPush.attempts }).from(taskPush).where(eq(taskPush.taskId, flakyTask))).toEqual([{ status: "failed", attempts: 2 }]);
  });
});

describe("morning summary by push", () => {
  // 2032-01-20, 7:30 Warsaw.
  const morning = utc("2032-01-20T06:30:00Z");
  const day = "2032-01-20";

  it("push-only, email-only and both claim separately", async () => {
    const pushOnly = await pushMember(0, { taskPush: true, taskEmail: false });
    const emailOnly = await pushMember(0, { taskPush: false, taskEmail: true });
    const both = await pushMember(0, { taskPush: true, taskEmail: true });
    for (const m of [pushOnly, emailOnly, both]) {
      await timedTask(m.id, day, null);
      await timedTask(m.id, addDays(day, -3), null);
    }
    const box = outbox();
    const push = pushes();
    await sendDueReminders(morning, box.send, smtp);
    await sendSummaryPushes(morning, push.push);
    expect(box.to([pushOnly.email, emailOnly.email, both.email])).toEqual([emailOnly.email, both.email].sort());
    expect(push.to(pushOnly.id, emailOnly.id, both.id).map((s) => s.userId).sort()).toEqual([pushOnly.id, both.id].sort());
    expect(push.to(pushOnly.id)[0].message).toMatchObject({ title: "Hydrophone", body: "1 task for today, 1 overdue", tag: `summary-${day}`, navigate: "https://crm.firma.test/" });
    expect(push.to(pushOnly.id)[0].options).toEqual({ ttl: 12 * 3600, urgency: "normal", topic: "summary" });
    const claims = await db.select({ channel: taskReminder.channel }).from(taskReminder).where(and(eq(taskReminder.userId, both.id), eq(taskReminder.day, day)));
    expect(claims.map((c) => c.channel).sort()).toEqual(["email", "push"]);

    const again = pushes();
    await sendSummaryPushes(utc("2032-01-20T08:00:00Z"), again.push);
    expect(again.to(pushOnly.id, both.id)).toEqual([]);
  });

  it("no device keeps no claim; nothing after 21:00", async () => {
    const m = await pushMember(0, { taskPush: true, taskEmail: false });
    await timedTask(m.id, "2032-01-21", null);
    const none = pushes(() => ({ delivered: 0, failed: 0 }));
    await sendSummaryPushes(utc("2032-01-21T06:30:00Z"), none.push);
    expect(none.to(m.id)).toHaveLength(1);
    expect(await db.select().from(taskReminder).where(eq(taskReminder.userId, m.id))).toEqual([]);
    const late = pushes();
    await sendSummaryPushes(utc("2032-01-21T20:00:00Z"), late.push); // 21:00 Warsaw
    expect(late.to(m.id)).toEqual([]);
    const later = pushes();
    await sendSummaryPushes(utc("2032-01-21T19:59:00Z"), later.push); // a device turned on later that day
    expect(later.to(m.id)).toHaveLength(1);
    expect(later.to(m.id)[0].options.ttl).toBe(60);
  });
});
