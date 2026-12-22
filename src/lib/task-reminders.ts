import { and, between, eq, exists, gt, isNotNull, isNull, lte, notExists, sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { pushSubscription, session, task, taskPush, taskReminder, user } from "@/db/schema";
import { db } from "@/lib/db";
import { eachAlone } from "@/lib/each-alone";
import { isLocale, type Locale } from "@/lib/locale";
import { type PushToMember, pushToMember, quiet, summaryMessage, timedMessage, ttlUntilQuiet, vapidKeys } from "@/lib/push/send";
import { allow } from "@/lib/rate-limit";
import { sendSystemMail, smtpConfigured } from "@/lib/system-mail";
import { noticeTitle, type TaskOrigin, taskOrigin } from "@/lib/task-title";
import { dueTasks, taskLink, type TaskRow } from "@/lib/tasks";
import { addDays, warsawHour, warsawToday } from "@/lib/warsaw";

const MESSAGES = { pl, en } as const;
/** The morning email goes out at or after this hour, Europe/Warsaw. */
const REMINDER_HOUR = 7;
// A claim older than this without an answer means the worker died mid-send.
const STALE_MINUTES = 10;
// 017: an API key or a connected app cannot flood a member: tasks of one listed in a mail, and pushes for one in an hour.
const MAX_PER_ORIGIN = 10;

/** Plain text, plus the HTML template (which escapes every string); links only to this app. */
export function reminderMail(locale: Locale, rows: (TaskRow & { origin?: TaskOrigin | null })[], today: string, base: string) {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "tasks.mail" });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const link = (r: TaskRow) => taskLink(r, base);
  const line = (r: (typeof rows)[number]) => {
    const title = noticeTitle(locale, r);
    if (r.dueDate !== today) return t("overdue", { title, date: day.format(new Date(`${r.dueDate}T12:00:00Z`)) });
    return r.dueTime ? t("todayAt", { title, time: r.dueTime.slice(0, 5) }) : t("today", { title });
  };
  const perOrigin = new Map<string, number>();
  const listed = rows.filter((r) => {
    if (!r.origin) return true;
    const n = (perOrigin.get(r.origin.id) ?? 0) + 1;
    perOrigin.set(r.origin.id, n);
    return n <= MAX_PER_ORIGIN;
  });
  const links = listed.map((r) => ({ text: line(r), url: link(r) }));
  if (listed.length < rows.length) links.push({ text: t("more", { count: rows.length - listed.length }), url: new URL("/tasks", base).toString() });
  const home = new URL("/", base).toString();
  const account = new URL("/account", base).toString();
  const subject = t("subject", { count: rows.length });
  return {
    subject,
    text: [t("heading"), "", ...links.flatMap((l) => [`• ${l.text}`, `  ${l.url}`]), "", `${t("button")}: ${home}`, "", t("footer", { url: account })].join("\n"),
    html: { preheader: subject, heading: t("heading"), paragraphs: [], links, button: { label: t("button"), url: home }, after: [t("fallback"), home], footer: t("footer", { url: account }) },
  };
}

/**
 * The claim rule shared by the morning summaries and timed pushes (SR-010): an existing claim is taken over only when
 * it failed or was left `sending` by a crash, and only for a second attempt.
 */
const retry = (t: typeof taskReminder | typeof taskPush) => ({
  set: { status: "sending" as const, attempts: sql`${t.attempts} + 1`, updatedAt: sql`now()` },
  setWhere: sql`${t.attempts} < 2 and (${t.status} = 'failed' or (${t.status} = 'sending' and ${t.updatedAt} < now() - make_interval(mins => ${STALE_MINUTES})))`,
});

const claimSummary = async (userId: string, day: string, channel: "email" | "push") =>
  (
    await db
      .insert(taskReminder)
      .values({ userId, day, channel, status: "sending" })
      .onConflictDoUpdate({ target: [taskReminder.userId, taskReminder.day, taskReminder.channel], ...retry(taskReminder) })
      .returning({ attempts: taskReminder.attempts })
  ).length > 0;

const summaryKey = (userId: string, day: string, channel: "email" | "push") => and(eq(taskReminder.userId, userId), eq(taskReminder.day, day), eq(taskReminder.channel, channel));

const finishSummary = (userId: string, day: string, channel: "email" | "push", status: "sent" | "failed" | null) =>
  status
    ? db.update(taskReminder).set({ status, updatedAt: sql`now()` }).where(summaryKey(userId, day, channel))
    : db.delete(taskReminder).where(summaryKey(userId, day, channel));

const hasDueTasks = (day: string) => exists(db.select({ one: sql`1` }).from(task).where(and(eq(task.assigneeId, user.id), isNull(task.doneAt), lte(task.dueDate, day))));

/** The member has a device that can get a push now: a session that exists and has not expired, and the current key. */
const hasLiveDevice = (keyId: string) =>
  exists(
    db
      .select({ one: sql`1` })
      .from(pushSubscription)
      .innerJoin(session, eq(session.id, pushSubscription.sessionId))
      .where(and(eq(pushSubscription.userId, user.id), gt(session.expiresAt, new Date()), eq(pushSubscription.vapidKeyId, keyId))),
  );

const baseUrl = () => {
  const base = process.env.BETTER_AUTH_URL;
  if (!base) throw new Error("BETTER_AUTH_URL is not set");
  return base;
};
/** The current key's id, or null (logged once per run) when the stored key cannot be decrypted. */
async function currentKeyId() {
  try {
    return (await vapidKeys()).keyId;
  } catch {
    console.error("push: key_unreadable");
    return null;
  }
}
const localeOf = (locale: string | null) => (isLocale(locale) ? locale : "en");

/**
 * The morning email (SR-007): from 7:00 Warsaw, each active opted-in member with open tasks due today or earlier gets
 * one per Warsaw day. The `task_reminder` row is the claim, so concurrent or repeated runs send nothing twice; a send
 * that failed, or a claim left by a crash, is tried once more on a later run.
 */
export async function sendDueReminders(now = new Date(), send = sendSystemMail, configured = smtpConfigured) {
  const counts = { sent: 0, failed: 0 };
  if (warsawHour(now) < REMINDER_HOUR || !(await configured())) return counts;
  const day = warsawToday(now);
  const base = baseUrl();
  const members = await db
    .select({ id: user.id, email: user.email, locale: user.locale })
    .from(user)
    .where(and(isNull(user.deactivatedAt), eq(user.taskEmail, true), hasDueTasks(day)));
  await eachAlone("task reminders: a member", members, async (member) => {
    if (!(await claimSummary(member.id, day, "email"))) return;
    const rows = await dueTasks(member.id, day);
    // Done meanwhile: nothing to send, and no claim kept, so a task due later today can still bring the email.
    if (!rows.length) {
      await finishSummary(member.id, day, "email", null);
      return;
    }
    const failure = await send({ to: member.email, ...reminderMail(localeOf(member.locale), rows, day, base) });
    // The server stopped being trusted meanwhile: no try is used up, and the mail goes out once somebody confirms it.
    if (failure === "unconfirmed") return void (await finishSummary(member.id, day, "email", null));
    await finishSummary(member.id, day, "email", failure ? "failed" : "sent");
    if (failure) {
      console.error(`task reminder not sent: ${failure}`);
      counts.failed++;
    } else counts.sent++;
  });
  return counts;
}

/**
 * The morning summary by push (FR-007): from 7:00 to 21:00 Warsaw, once per member and Warsaw day, for members who
 * chose it and have a live device. No device left at send time keeps no claim, so a device turned on later that day
 * still brings it.
 */
export async function sendSummaryPushes(now = new Date(), push: PushToMember = pushToMember) {
  const counts = { sent: 0, failed: 0 };
  if (quiet(now)) return counts;
  const keyId = await currentKeyId();
  if (!keyId) return counts;
  const day = warsawToday(now);
  const base = baseUrl();
  const members = await db
    .select({ id: user.id, locale: user.locale, titles: user.pushTitles })
    .from(user)
    .where(and(isNull(user.deactivatedAt), eq(user.taskPush, true), hasDueTasks(day), hasLiveDevice(keyId)));
  await eachAlone("push summaries: a member", members, async (member) => {
    if (!(await claimSummary(member.id, day, "push"))) return;
    const rows = await dueTasks(member.id, day);
    const result = rows.length
      ? await push(member.id, summaryMessage(localeOf(member.locale), member.titles, rows, day, base), { ttl: ttlUntilQuiet(now, 12 * 3600), urgency: "normal", topic: "summary" })
      : { delivered: 0, failed: 0, devices: 0 };
    const status = result.delivered ? "sent" : result.failed ? "failed" : null;
    await finishSummary(member.id, day, "push", status);
    if (status === "sent") counts.sent++;
    if (status === "failed") counts.failed++;
  });
  return counts;
}

/** Minutes after its due moment a timed reminder is still sent (a worker that was down catches up). */
const LATE_MINUTES = 30;

/**
 * Timed reminders (FR-006): each open task with a due date and time pushes its assignee at the due moment minus their
 * lead time, at most 30 minutes late, never in quiet hours. The `task_push` row (task, assignee, due moment) is the
 * claim: rescheduling makes a new reminder, a lead change does not.
 */
export async function sendTimedPushes(now = new Date(), push: PushToMember = pushToMember) {
  const counts = { sent: 0, failed: 0 };
  if (quiet(now)) return counts;
  const keyId = await currentKeyId();
  if (!keyId) return counts;
  const today = warsawToday(now);
  const base = baseUrl();
  const at = sql`${now.toISOString()}::timestamptz`;
  const dueAt = sql`((${task.dueDate} + ${task.dueTime}) at time zone 'Europe/Warsaw')`;
  const rows = await db
    .select({
      id: task.id,
      title: task.title,
      dueDate: task.dueDate,
      dueTime: task.dueTime,
      personId: task.personId,
      companyId: task.companyId,
      dealId: task.dealId,
      origin: taskOrigin,
      userId: user.id,
      locale: user.locale,
      titles: user.pushTitles,
      lead: user.pushLeadMinutes,
      dueAt: sql<Date>`${dueAt}`.mapWith(taskPush.dueAt),
    })
    .from(task)
    .innerJoin(user, eq(user.id, task.assigneeId))
    .where(
      and(
        isNull(task.doneAt),
        isNotNull(task.dueTime),
        between(task.dueDate, addDays(today, -1), addDays(today, 1)),
        isNull(user.deactivatedAt),
        sql`${dueAt} - make_interval(mins => ${user.pushLeadMinutes}) <= ${at}`,
        sql`${at} < ${dueAt} + make_interval(mins => ${LATE_MINUTES})`,
        hasLiveDevice(keyId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(taskPush)
            .where(and(eq(taskPush.taskId, task.id), eq(taskPush.userId, user.id), sql`${taskPush.dueAt} = ${dueAt}`, eq(taskPush.status, "sent"))),
        ),
      ),
    );
  await eachAlone("push reminders: a task", rows, async (row) => {
    // A reminder time in quiet hours is skipped; the 7:00 summary covers the task.
    if (quiet(new Date(row.dueAt.getTime() - row.lead * 60_000))) return;
    if (row.origin && !allow(`task-push:${row.origin.id}:${row.userId}`, MAX_PER_ORIGIN, 3_600_000, now.getTime())) return;
    const key = and(eq(taskPush.taskId, row.id), eq(taskPush.userId, row.userId), eq(taskPush.dueAt, row.dueAt));
    const [claimed] = await db
      .insert(taskPush)
      .values({ taskId: row.id, userId: row.userId, dueAt: row.dueAt, status: "sending" })
      .onConflictDoUpdate({ target: [taskPush.taskId, taskPush.userId, taskPush.dueAt], ...retry(taskPush) })
      .returning({ attempts: taskPush.attempts });
    if (!claimed) return;
    const result = await push(row.userId, timedMessage(localeOf(row.locale), row.titles, row, base), { ttl: ttlUntilQuiet(now, 3600), urgency: "high", topic: row.id.replaceAll("-", "") });
    const status = result.delivered ? "sent" : result.failed ? "failed" : null;
    // No device left (all gone): no claim kept, like the summaries.
    await (status ? db.update(taskPush).set({ status, updatedAt: sql`now()` }).where(key) : db.delete(taskPush).where(key));
    if (status === "sent") counts.sent++;
    if (status === "failed") counts.failed++;
  });
  return counts;
}
