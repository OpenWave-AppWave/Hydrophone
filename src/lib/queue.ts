import { PgBoss } from "pg-boss";

/**
 * Queues shared by the web app (which only sends) and the worker (which works them, `src/worker`). `transcribe`: one
 * job per note at a time (singleton key), 3 runs at most (the note row counts attempts too), retried with backoff.
 */
export const TRANSCRIBE_QUEUE = "transcribe";
export const TRANSCRIBE_OPTIONS = { policy: "stately", retryLimit: 2, retryDelay: 30, retryBackoff: true, expireInSeconds: 300 } as const;
/** `extract` (006): proposed CRM changes from a transcript, one job per note, one retry for a passing provider failure. */
export const EXTRACT_QUEUE = "extract";
export const EXTRACT_OPTIONS = { policy: "stately", retryLimit: 1, retryDelay: 30, expireInSeconds: 300 } as const;
/** 012: a recording of a whole conversation: diarized, up to 2 hours of audio, so a long expiry (one at a time per worker). */
export const CONVERSATION_QUEUE = "transcribe-conversation";
export const CONVERSATION_OPTIONS = { policy: "stately", retryLimit: 2, retryDelay: 60, retryBackoff: true, expireInSeconds: 1800 } as const;
/** 012: the analysis of one deal or person; manual and automatic runs share the subject's key, so never two at once. */
export const INSIGHT_QUEUE = "insight";
export const INSIGHT_OPTIONS = { policy: "stately", retryLimit: 1, retryDelay: 30, expireInSeconds: 300 } as const;
export type Subject = { type: "deal" | "person"; id: string };
/** `company-research` (013): the web part of a company research, one job per research row, one retry. */
export const RESEARCH_QUEUE = "company-research";
export const RESEARCH_OPTIONS = { policy: "stately", retryLimit: 1, retryDelay: 30, expireInSeconds: 300 } as const;
/** 018: reads the logos that are due; also every minute (`src/worker`). */
export const LOGOS_QUEUE = "company-logos";
export const LOGOS_OPTIONS = { policy: "stately", expireInSeconds: 300 } as const;

let started: Promise<PgBoss> | undefined;

/** The web process's pg-boss client: no maintenance or schedules, those run in the worker. */
function boss() {
  started ??= (async () => {
    const client = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
    client.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
    await client.start();
    await client.createQueue(TRANSCRIBE_QUEUE, TRANSCRIBE_OPTIONS);
    await client.createQueue(EXTRACT_QUEUE, EXTRACT_OPTIONS);
    await client.createQueue(CONVERSATION_QUEUE, CONVERSATION_OPTIONS);
    await client.createQueue(INSIGHT_QUEUE, INSIGHT_OPTIONS);
    await client.createQueue(RESEARCH_QUEUE, RESEARCH_OPTIONS);
    await client.createQueue(LOGOS_QUEUE, LOGOS_OPTIONS);
    return client;
  })().catch((error) => {
    started = undefined;
    throw error;
  });
  return started;
}

/** Queues transcription of these voice notes, recordings of conversations on their own queue; never twice at once. */
export async function queueTranscription(notes: { id: string; conversation: boolean }[], client?: PgBoss) {
  if (!notes.length) return;
  const c = client ?? (await boss());
  for (const { id, conversation } of notes) await c.send(conversation ? CONVERSATION_QUEUE : TRANSCRIBE_QUEUE, { noteId: id }, { singletonKey: id });
}

/** Queues the analysis of a deal or person (012), `after` some seconds: then under a key of its own, so that a member's own request still finds its place; dropped when one already waits (it reads the notes when it runs). */
export async function queueAnalysis(subject: Subject, { trigger = "manual", client, after = 0 }: { trigger?: "manual" | "auto"; client?: PgBoss; after?: number } = {}) {
  await (client ?? (await boss())).send(INSIGHT_QUEUE, { subject, trigger }, { singletonKey: `${after ? "later:" : ""}${subject.type}:${subject.id}`, startAfter: after });
}

/** Whether an analysis of this record waits its turn or runs (or waits for its retry). */
export async function analysisQueued(subject: Subject) {
  const jobs = await (await boss()).findJobs(INSIGHT_QUEUE, { key: `${subject.type}:${subject.id}` });
  return jobs.some((job) => job.state === "created" || job.state === "retry" || job.state === "active");
}

/** 012 (FR-008): analyses cleared because a cited note went; queued again later (sweep) if the queue is down now. */
export async function queueAnalyses(subjects: Subject[]) {
  for (const subject of subjects) await queueAnalysis(subject, { trigger: "auto" }).catch((error) => console.error(`analysis queued later (${error instanceof Error ? error.name : "unknown"})`));
}

/** Queues the extraction of proposed changes from a voice note's transcript; `client`: the worker's own pg-boss. */
export async function queueExtraction(id: string, client?: PgBoss) {
  await (client ?? (await boss())).send(EXTRACT_QUEUE, { noteId: id }, { singletonKey: id });
}

/** Queues the web part of a company research (job data: the research id only). */
export async function queueResearch(id: string) {
  await (await boss()).send(RESEARCH_QUEUE, { researchId: id }, { singletonKey: id });
}

/** A company's website may have changed: its logo is read now instead of within the minute. */
export async function queueLogos() {
  await boss().then((c) => c.send(LOGOS_QUEUE)).catch((error) => console.error(`logos read later (${error instanceof Error ? error.name : "unknown"})`));
}
