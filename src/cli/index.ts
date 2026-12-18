import { parseArgs } from "node:util";
import { z } from "zod";
import { db } from "@/lib/db";
import { validateNewPassword } from "@/lib/passwords";
import { sendDueReminders, sendSummaryPushes, sendTimedPushes } from "@/lib/task-reminders";
import { createMember, memberName } from "@/lib/team";

const USAGE = "usage: create-member --email <email> --name <name> [--password-stdin]\n       send-task-reminders [--now <ISO date-time>]\n       send-push-reminders [--now <ISO date-time>]";

function promptHidden(label: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) return reject(new Error("no terminal for the password prompt; use --password-stdin"));
    process.stdout.write(label);
    let value = "";
    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        value = char === "\u007f" || char === "\b" ? value.slice(0, -1) : value + char;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function readPasswordFromStdin() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  return input.split(/\r?\n/)[0];
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { email: { type: "string" }, name: { type: "string" }, "password-stdin": { type: "boolean" }, now: { type: "string" } },
  });
  if (positionals[0] === "send-task-reminders" || positionals[0] === "send-push-reminders") {
    // `--now` pins the clock (e2e, catching up a missed day); the worker always uses the real time.
    const now = z.iso.datetime({ offset: true }).optional().safeParse(values.now);
    if (!now.success) {
      console.error(`invalid --now\n${USAGE}`);
      return 1;
    }
    const at = now.data ? new Date(now.data) : new Date();
    if (positionals[0] === "send-push-reminders") {
      // Same sweep as the worker's one-minute job: timed reminders, once per task, assignee and due moment.
      const { sent, failed } = await sendTimedPushes(at);
      console.log(`push reminders: ${sent} sent, ${failed} failed`);
      return failed ? 1 : 0;
    }
    // Same run as the worker's 15-minute job: nothing before 7:00 Warsaw, at most one summary per member, day and channel.
    const mail = await sendDueReminders(at);
    const push = await sendSummaryPushes(at);
    console.log(`task reminders: ${mail.sent} sent, ${mail.failed} failed; push summaries: ${push.sent} sent, ${push.failed} failed`);
    return mail.failed || push.failed ? 1 : 0;
  }
  if (positionals[0] !== "create-member") {
    console.error(USAGE);
    return 1;
  }
  const email = z.email().max(254).safeParse(values.email?.trim());
  const name = memberName.safeParse(values.name);
  if (!email.success || !name.success) {
    console.error(`invalid ${email.success ? "name" : "email"}\n${USAGE}`);
    return 1;
  }

  let password: string;
  if (values["password-stdin"]) {
    password = await readPasswordFromStdin();
  } else {
    password = await promptHidden("Password: ");
    if ((await promptHidden("Repeat password: ")) !== password) {
      console.error("passwords do not match");
      return 1;
    }
  }
  const passwordError = await validateNewPassword(password);
  if (passwordError) {
    console.error(passwordError.replaceAll("_", " "));
    return 1;
  }

  const result = await createMember(email.data, name.data, password);
  if (!result.ok) {
    console.error("a member with this email already exists");
    return 2;
  }
  console.log(`member created: ${email.data.toLowerCase()}`);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  // Drizzle query errors embed the query parameters (password hashes); print only the database's own message.
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  console.error(cause instanceof Error ? cause.message : "unexpected error");
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
