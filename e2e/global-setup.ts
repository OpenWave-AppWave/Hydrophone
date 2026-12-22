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
      // Pipelines of the data-layer tests, also fresh ones: with more than four active, the board's switcher turns into a
      // select and the pipeline specs fail.
      "-c",
      `update pipeline set archived_at = now() where archived_at is null and position > 0 and created_by_id in (select id from "user" where email like '%@db-test.example');`,
      // Deals, people, companies, pipelines and views of the test members just deactivated (created over 15 minutes ago: an earlier run), with their notes
      // (cascade) and tasks, in one transaction: the shared board otherwise grows by hundreds of deals a day.
      "-c",
      `begin;
       create temporary table gone on commit drop as select id from "user" where (email like '%@example.com' or email like '%@db-test.example') and deactivated_at is not null and created_at < now() - interval '15 minutes';
       delete from saved_view where owner_id in (select id from gone);
       create temporary table gone_deal on commit drop as select id from deal where created_by_id in (select id from gone) or owner_id in (select id from gone)
         -- Specs insert fixture deals by SQL without a creator or owner; the app always sets the creator, so such a deal from an earlier run is a fixture.
         or (created_by_id is null and owner_id is null and created_at < now() - interval '15 minutes');
       create temporary table gone_person on commit drop as select id from person where created_by_id in (select id from gone);
       create temporary table gone_company on commit drop as select id from company where created_by_id in (select id from gone);
       delete from task where created_by_id in (select id from gone) or assignee_id in (select id from gone) or deal_id in (select id from gone_deal) or person_id in (select id from gone_person) or company_id in (select id from gone_company);
       delete from deal where id in (select id from gone_deal);
       delete from person where id in (select id from gone_person);
       delete from company where id in (select id from gone_company);
       create temporary table gone_pipeline on commit drop as select id from pipeline where created_by_id in (select id from gone) and position > 0;
       delete from deal where pipeline_id in (select id from gone_pipeline) or id in (select c.deal_id from deal_stage_change c join pipeline_stage s on s.id in (c.from_stage_id, c.to_stage_id) where s.pipeline_id in (select id from gone_pipeline));
       delete from pipeline_stage where pipeline_id in (select id from gone_pipeline);
       delete from pipeline where id in (select id from gone_pipeline);
       commit;`,
    ],
    { encoding: "utf8" },
  );
}
