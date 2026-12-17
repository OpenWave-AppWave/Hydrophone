import { and, eq, exists, isNull, lte, sql } from "drizzle-orm";
import { createTranslator } from "next-intl";
import en from "../../messages/en.json";
import pl from "../../messages/pl.json";
import { task, taskReminder, user } from "@/db/schema";
import { db } from "@/lib/db";
import { isLocale, type Locale } from "@/lib/locale";
import { sendSystemMail, smtpConfigured } from "@/lib/system-mail";
import { dueTasks, type TaskRow } from "@/lib/tasks";
import { warsawHour, warsawToday } from "@/lib/warsaw";

const MESSAGES = { pl, en } as const;
/** The morning email goes out at or after this hour, Europe/Warsaw. */
const REMINDER_HOUR = 7;
// A claim older than this without an answer means the worker died mid-send.
const STALE_MINUTES = 10;

/** Plain text, plus the HTML template (which escapes every string); links only to this app. */
export function reminderMail(locale: Locale, rows: TaskRow[], today: string, base: string) {
  const t = createTranslator({ locale, messages: MESSAGES[locale], namespace: "tasks.mail" });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const link = (r: TaskRow) => new URL(r.dealId ? `/deals/${r.dealId}` : r.personId ? `/people/${r.personId}` : r.companyId ? `/companies/${r.companyId}` : "/tasks", base).toString();
  const line = (r: TaskRow) =>
    r.dueDate === today
      ? r.dueTime
        ? t("todayAt", { title: r.title, time: r.dueTime.slice(0, 5) })
        : t("today", { title: r.title })
      : t("overdue", { title: r.title, date: day.format(new Date(`${r.dueDate}T12:00:00Z`)) });
  const home = new URL("/", base).toString();
  const account = new URL("/account", base).toString();
  const subject = t("subject", { count: rows.length });
  return {
    subject,
    text: [t("heading"), "", ...rows.flatMap((r) => [`• ${line(r)}`, `  ${link(r)}`]), "", `${t("button")}: ${home}`, "", t("footer", { url: account })].join("\n"),
    html: { preheader: subject, heading: t("heading"), paragraphs: [], links: rows.map((r) => ({ text: line(r), url: link(r) })), button: { label: t("button"), url: home }, after: [t("fallback"), home], footer: t("footer", { url: account }) },
  };
}

/**
 * The morning email (SR-007): from 7:00 Warsaw, each active opted-in member with open tasks due today or earlier gets
 * one per Warsaw day. The `task_reminder` row is the claim, so concurrent or repeated runs send nothing twice; a send
 * that failed, or a claim left by a crash, is tried once more on a later run.
 */
export async function sendDueReminders(now = new Date(), send = sendSystemMail, configured = smtpConfigured) {
  const counts = { sent: 0, failed: 0 };
  if (warsawHour(now) < REMINDER_HOUR || !(await configured())) return counts;
  const day = warsawToday(now);
  const base = process.env.BETTER_AUTH_URL;
  if (!base) throw new Error("BETTER_AUTH_URL is not set");
  const members = await db
    .select({ id: user.id, email: user.email, locale: user.locale })
    .from(user)
    .where(
      and(
        isNull(user.deactivatedAt),
        eq(user.taskEmail, true),
        exists(db.select({ one: sql`1` }).from(task).where(and(eq(task.assigneeId, user.id), isNull(task.doneAt), lte(task.dueDate, day)))),
      ),
    );
  for (const member of members) {
    const [claimed] = await db
      .insert(taskReminder)
      .values({ userId: member.id, day, status: "sending" })
      .onConflictDoUpdate({
        target: [taskReminder.userId, taskReminder.day],
        set: { status: "sending", attempts: sql`${taskReminder.attempts} + 1`, updatedAt: sql`now()` },
        setWhere: sql`${taskReminder.attempts} < 2 and (${taskReminder.status} = 'failed' or (${taskReminder.status} = 'sending' and ${taskReminder.updatedAt} < now() - make_interval(mins => ${STALE_MINUTES})))`,
      })
      .returning({ attempts: taskReminder.attempts });
    if (!claimed) continue;
    const rows = await dueTasks(member.id, day);
    // Done meanwhile: nothing to send, and no claim kept, so a task due later today can still bring the email.
    if (!rows.length) {
      await db.delete(taskReminder).where(and(eq(taskReminder.userId, member.id), eq(taskReminder.day, day)));
      continue;
    }
    const failure = await send({ to: member.email, ...reminderMail(isLocale(member.locale) ? member.locale : "en", rows, day, base) });
    await db
      .update(taskReminder)
      .set({ status: failure ? "failed" : "sent", updatedAt: sql`now()` })
      .where(and(eq(taskReminder.userId, member.id), eq(taskReminder.day, day)));
    if (failure) {
      console.error(`task reminder not sent: ${failure}`);
      counts.failed++;
    } else counts.sent++;
  }
  return counts;
}
