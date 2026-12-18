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
/** `company-research` (013): the web part of a company research, one job per research row, one retry. */
export const RESEARCH_QUEUE = "company-research";
export const RESEARCH_OPTIONS = { policy: "stately", retryLimit: 1, retryDelay: 30, expireInSeconds: 300 } as const;

let started: Promise<PgBoss> | undefined;

/** The web process's pg-boss client: no maintenance or schedules, those run in the worker. */
function boss() {
  started ??= (async () => {
    const client = new PgBoss({ connectionString: process.env.DATABASE_URL, supervise: false, schedule: false });
    client.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
    await client.start();
    await client.createQueue(TRANSCRIBE_QUEUE, TRANSCRIBE_OPTIONS);
    await client.createQueue(EXTRACT_QUEUE, EXTRACT_OPTIONS);
    await client.createQueue(RESEARCH_QUEUE, RESEARCH_OPTIONS);
    return client;
  })().catch((error) => {
    started = undefined;
    throw error;
  });
  return started;
}

/** Queues transcription of these voice notes; a note already queued is not queued twice. */
export async function queueTranscription(ids: string[]) {
  if (!ids.length) return;
  const client = await boss();
  for (const id of ids) await client.send(TRANSCRIBE_QUEUE, { noteId: id }, { singletonKey: id });
}

/** Queues the extraction of proposed changes from a voice note's transcript; `client`: the worker's own pg-boss. */
export async function queueExtraction(id: string, client?: PgBoss) {
  await (client ?? (await boss())).send(EXTRACT_QUEUE, { noteId: id }, { singletonKey: id });
}

/** Queues the web part of a company research (job data: the research id only). */
export async function queueResearch(id: string) {
  await (await boss()).send(RESEARCH_QUEUE, { researchId: id }, { singletonKey: id });
}
