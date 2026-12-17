import { writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { db } from "@/lib/db";

// Background work (transcription, AI extraction, reminders) runs here, in the same image as the web app.
// Fail at start, not at the first job: stored provider keys need the key material, links need the public URL.
for (const name of ["ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is not set");

const boss = new PgBoss(databaseUrl);
boss.on("error", (error) => console.error("pg-boss error", error instanceof Error ? error.message : error));
await boss.start();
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
