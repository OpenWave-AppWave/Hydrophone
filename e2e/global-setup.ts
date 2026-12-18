import { execFileSync } from "node:child_process";

/**
 * Specs create a fresh member each (unique @example.com address; data-layer tests use @db-test.example) and never
 * remove them. Members left by earlier runs
 * still receive every team email (notifications go to all active members), which slows mail tests down run after run:
 * they are deactivated here, and the Team page stays short enough to answer within the specs' 5 s. Members created in
 * the last 15 minutes are kept: a run that is still going may use them (a full run takes about 6 minutes).
 */
export default function globalSetup() {
  // Another target (production smoke) has no local database to tidy.
  if (process.env.BASE_URL) return;
  execFileSync(
    "docker",
    [
      "compose",
      "exec",
      "-T",
      "db",
      "psql",
      "-U",
      "hydrophone",
      "-d",
      "hydrophone",
      "-c",
      `update "user" set deactivated_at = now() where deactivated_at is null and (email like '%@example.com' or email like '%@db-test.example') and created_at < now() - interval '15 minutes';`,
      // Voice notes left by earlier runs pile up in the instance-wide Voice inbox, whose page then grows past what the specs
      // can read in time. Their files go with the worker's daily sweep of recordings without a note.
      "-c",
      `delete from note where kind = 'voice' and created_at < now() - interval '15 minutes' and author_id in (select id from "user" where email like '%@example.com' or email like '%@db-test.example');`,
    ],
    { encoding: "utf8" },
  );
}
