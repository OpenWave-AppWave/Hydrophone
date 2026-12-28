import { writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { cleanupConversations } from "@/lib/assistant/conversations";
import { cleanupInbox } from "@/lib/connect/inbox";
import { cleanupOutbox, deliverEvents } from "@/lib/connect/outbox";
import { expireProposals } from "@/lib/connect/proposals";
import { downloadRecordings } from "@/lib/connect/recordings";
import { cleanupTokens } from "@/lib/connect/tokens";
import { db, withoutQueryValues } from "@/lib/db";
import { extractVoiceNote } from "@/lib/extraction/run";
import { analyse, postponed } from "@/lib/insights/run";
import { AUTO_PER_HOUR } from "@/lib/insights/schema";
import { dueAnalyses } from "@/lib/insights/sources";
import { refreshLogos } from "@/lib/logo/store";
import { cleanupLiveSessions } from "@/lib/live/settings";
import {
  CONVERSATION_OPTIONS,
  CONVERSATION_QUEUE,
  EXTRACT_OPTIONS,
  EXTRACT_QUEUE,
  INSIGHT_OPTIONS,
  INSIGHT_QUEUE,
  LOGOS_OPTIONS,
  LOGOS_QUEUE,
  queueAnalysis,
  queueExtraction,
  queueTranscription,
  RESEARCH_OPTIONS,
  RESEARCH_QUEUE,
  type Subject,
  TRANSCRIBE_OPTIONS,
  TRANSCRIBE_QUEUE,
} from "@/lib/queue";
import { allow, secondsLeft } from "@/lib/rate-limit";
import { freeBytes } from "@/lib/recordings";
import { cleanUpOauth } from "@/lib/oauth-grants";
import { failResearch, runResearch } from "@/lib/research/run";
import { sendDueReminders, sendSummaryPushes, sendTimedPushes } from "@/lib/task-reminders";
import { safely } from "@/worker/safely";
import { cleanupRecordings, resumeExtractions, resumeTranscriptions, transcribeVoiceNote } from "@/lib/voice-notes";

// Background work (transcription, AI extraction, reminders) runs here, in the same image as the web app.
// Fail at start, not at the first job: stored provider keys need the key material, links need the public URL.
for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
await boss.start();

// Every 15 minutes: from 7:00 Warsaw, the morning task summary by email and by push (once per member, day and channel,
// so a worker that was down at 7:00 still sends that day's on start). One run at a time, at most one more waiting.
await boss.createQueue("task-reminders", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("task-reminders", "*/15 * * * *", null, { tz: "Europe/Warsaw" });
await boss.work("task-reminders", safely(async () => {
  const s = await withoutQueryValues(sendDueReminders());
  if (s.sent || s.failed) console.log(`task-reminders: ${s.sent} sent, ${s.failed} failed`);
  const p = await withoutQueryValues(sendSummaryPushes());
  if (p.sent || p.failed) console.log(`push summaries: ${p.sent} sent, ${p.failed} failed`);
}));
await boss.send("task-reminders");

// Every minute: timed task reminders by push (010), once per task, assignee and due moment.
await boss.createQueue("push-reminders", { policy: "stately", expireInSeconds: 120 });
await boss.schedule("push-reminders", "* * * * *", null, { tz: "Europe/Warsaw" });
await boss.work("push-reminders", safely(async () => {
  const s = await withoutQueryValues(sendTimedPushes());
  if (s.sent || s.failed) console.log(`push-reminders: ${s.sent} sent, ${s.failed} failed`);
}));

// Voice notes: two transcriptions at a time per worker (SR-003). Job data is only the note id; the job logs codes only.
await boss.createQueue(TRANSCRIBE_QUEUE, TRANSCRIBE_OPTIONS);
await boss.createQueue(EXTRACT_QUEUE, EXTRACT_OPTIONS);
await boss.work<{ noteId: string }>(TRANSCRIBE_QUEUE, { localConcurrency: 2 }, safely(async ([job]) => {
  const outcome = await withoutQueryValues(transcribeVoiceNote(job.data.noteId));
  if (outcome === "done") await queueExtraction(job.data.noteId, boss);
  else if (outcome !== "skipped") console.log(`transcribe: ${outcome}`);
}));
// Proposed CRM changes from a transcript (006): the job logs its outcome and cost (a number), never content.
await boss.work<{ noteId: string }>(EXTRACT_QUEUE, { localConcurrency: 2 }, safely(async ([job]) => {
  const { outcome, cost } = await withoutQueryValues(extractVoiceNote(job.data.noteId, job.retryCount < EXTRACT_OPTIONS.retryLimit));
  if (outcome !== "skipped") console.log(`extract: ${outcome}${cost === undefined ? "" : `, cost ${cost}`}`);
}));
// 012: recordings of whole conversations, diarized, up to 2 hours of audio: one at a time per worker (SR-008).
await boss.createQueue(CONVERSATION_QUEUE, CONVERSATION_OPTIONS);
await boss.work<{ noteId: string }>(CONVERSATION_QUEUE, { localConcurrency: 1 }, safely(async ([job]) => {
  const outcome = await withoutQueryValues(transcribeVoiceNote(job.data.noteId));
  if (outcome !== "skipped") console.log(`transcribe-conversation: ${outcome}`);
}));
// 012: analyses of deals and people; one per record at a time (stately key). Logs the outcome and cost, never content.
await boss.createQueue(INSIGHT_QUEUE, INSIGHT_OPTIONS);
await boss.work<{ subject: Subject; trigger?: "manual" | "auto" }>(INSIGHT_QUEUE, { localConcurrency: 2 }, safely(async ([job]) => {
  // shortcut: counted in this process, correct for the single worker; move to Postgres if it scales out.
  if (job.data.trigger === "auto" && !allow("insight-auto", AUTO_PER_HOUR, 3_600_000)) {
    await withoutQueryValues(postponed(job.data.subject));
    return queueAnalysis(job.data.subject, { trigger: "auto", client: boss, after: secondsLeft("insight-auto") });
  }
  const { outcome, cost } = await withoutQueryValues(analyse(job.data.subject, { trigger: job.data.trigger, canRetry: job.retryCount < INSIGHT_OPTIONS.retryLimit }));
  if (outcome !== "skipped") console.log(`insight: ${outcome}${cost === undefined ? "" : `, cost ${cost}`}`);
}));
// Every minute: open deals whose notes have been quiet for 3 minutes and are not yet analysed (FR-006), at most 20.
await boss.createQueue("insights-sweep", { policy: "stately", expireInSeconds: 120 });
await boss.schedule("insights-sweep", "* * * * *", null, { tz: "Europe/Warsaw" });
await boss.work("insights-sweep", safely(async () => {
  const due = await withoutQueryValues(dueAnalyses());
  for (const id of due) await queueAnalysis({ type: "deal", id }, { trigger: "auto", client: boss });
  if (due.length) console.log(`insights-sweep: ${due.length} queued`);
}));

// Company research, the web part (013): logs the outcome code and cost only, never names, URLs or excerpts (SR-014).
await boss.createQueue(RESEARCH_QUEUE, RESEARCH_OPTIONS);
await boss.work<{ researchId: string }>(RESEARCH_QUEUE, { localConcurrency: 2 }, safely(async ([job]) => {
  const canRetry = job.retryCount < RESEARCH_OPTIONS.retryLimit;
  try {
    const { outcome, error, cost } = await withoutQueryValues(runResearch(job.data.researchId, canRetry));
    if (outcome !== "skipped") console.log(`research: ${error ?? outcome}${cost === undefined ? "" : `, cost ${cost}`}`);
  } catch (error) {
    // The last attempt: the run must not stay pending for the panel.
    if (!canRetry) await withoutQueryValues(failResearch(job.data.researchId, "worker"));
    throw error;
  }
}));
const queueUntranscribed = async () => {
  await queueTranscription(await withoutQueryValues(resumeTranscriptions()), boss);
  for (const id of await withoutQueryValues(resumeExtractions())) await queueExtraction(id, boss);
};
// Notes whose job was lost (the web app stopped between saving and queueing) are picked up at start and daily.
await queueUntranscribed();

// Every minute: how sent deals are doing, and what was deleted here, for the app each came from (017). Counts only.
await boss.createQueue("ocean-outbox", { policy: "stately", expireInSeconds: 600 });
await boss.schedule("ocean-outbox", "* * * * *", null, { tz: "Europe/Warsaw" });
await boss.work("ocean-outbox", safely(async () => {
  const sent = await withoutQueryValues(deliverEvents());
  if (sent) console.log(`ocean-outbox: ${sent} tried`);
}));

// Every minute: recordings the other apps sent (017), fetched in parts for at most ten minutes at a time. Counts only.
await boss.createQueue("ocean-files", { policy: "stately", expireInSeconds: 900 });
await boss.schedule("ocean-files", "* * * * *", null, { tz: "Europe/Warsaw" });
await boss.work("ocean-files", safely(async () => {
  const { ready, failed } = await withoutQueryValues(downloadRecordings());
  if (ready || failed) console.log(`ocean-files: ${ready} ready, ${failed} failed`);
}));
const logRoom = async () => console.log(`recordings volume: ${await freeBytes()} bytes free`);
await logRoom();

// Every minute, and when a company is saved (018): logos from the companies' own websites. Counts only.
await boss.createQueue(LOGOS_QUEUE, LOGOS_OPTIONS);
await boss.schedule(LOGOS_QUEUE, "* * * * *", null, { tz: "Europe/Warsaw" });
await boss.work(LOGOS_QUEUE, safely(async () => {
  const { read, found } = await withoutQueryValues(refreshLogos());
  if (read) console.log(`company-logos: ${read} read, ${found} found`);
}));

// Daily at 03:30 Warsaw: audio past the retention setting and files without a note are deleted.
await boss.createQueue("recordings-cleanup", { policy: "stately", expireInSeconds: 3600 });
await boss.schedule("recordings-cleanup", "30 3 * * *", null, { tz: "Europe/Warsaw" });
await boss.work("recordings-cleanup", safely(async () => {
  const { expired, stray } = await withoutQueryValues(cleanupRecordings());
  console.log(`recordings-cleanup: ${expired} expired, ${stray} without a note`);
  console.log(`live-sessions-cleanup: ${await withoutQueryValues(cleanupLiveSessions())} deleted`);
  console.log(`assistant-conversations-cleanup: ${await withoutQueryValues(cleanupConversations())} deleted`);
  await withoutQueryValues(cleanupInbox());
  await withoutQueryValues(cleanupOutbox());
  await withoutQueryValues(cleanupTokens());
  await withoutQueryValues(cleanUpOauth());
  await expireProposals();
  await queueUntranscribed();
  await logRoom();
}));
console.log("worker ready");

// Heartbeat for the container healthcheck (compose.yaml): rewritten every 30 s while the database answers.
const HEARTBEAT_FILE = "/tmp/worker-heartbeat";
async function heartbeat() {
  try {
    await db.execute(sql`select 1`);
    await writeFile(HEARTBEAT_FILE, new Date().toISOString());
  } catch (error) {
    console.error("worker heartbeat failed", error instanceof Error ? error.message : error);
  }
}
await heartbeat();
const heartbeatTimer = setInterval(heartbeat, 30_000);

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, async () => {
    console.log(`${signal} received, stopping worker`);
    clearInterval(heartbeatTimer);
    await boss.stop();
  });
}
