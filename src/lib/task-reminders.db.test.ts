import { randomBytes } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { taskReminder, user } from "@/db/schema";
import { taskInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import type { sendSystemMail } from "@/lib/system-mail";
import { systemMailHtml } from "@/lib/system-mail-html";
import { reminderMail, sendDueReminders } from "@/lib/task-reminders";
import { createTask } from "@/lib/tasks";
import { createMember, deactivateMember } from "@/lib/team";
import { addDays, warsawToday } from "@/lib/warsaw";

const tag = () => randomBytes(4).toString("hex");
type Mail = Parameters<typeof sendSystemMail>[0];
let previousUrl: string | undefined;

beforeAll(() => {
  previousUrl = process.env.BETTER_AUTH_URL;
  process.env.BETTER_AUTH_URL = "https://crm.firma.test";
});
afterAll(async () => {
  process.env.BETTER_AUTH_URL = previousUrl;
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
