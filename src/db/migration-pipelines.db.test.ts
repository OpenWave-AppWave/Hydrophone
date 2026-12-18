import { randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, describe, expect, it } from "vitest";

/**
 * 008 SC-001: migration 0011 maps every stored stage slug (deals, stage history, voice history, waiting proposals) to
 * the seeded "Sprzedaż" stages. Runs on scratch databases next to the test database, dropped afterwards.
 */
const SLUG_NAMES = { lead: "Lead", qualified: "Kwalifikacja", proposal: "Oferta", negotiation: "Negocjacje", won: "Wygrana", lost: "Przegrana" } as const;
const scratch: string[] = [];
const dirs: string[] = [];

const url = (name: string) => {
  const u = new URL(process.env.DATABASE_URL!);
  u.pathname = `/${name}`;
  return u.toString();
};
async function admin(sql: string) {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
async function createScratch() {
  const name = `hp_migration_${randomBytes(4).toString("hex")}`;
  await admin(`create database ${name}`);
  scratch.push(name);
  return name;
}
async function migrateTo(name: string, folder: string) {
  const db = drizzle({ connection: { connectionString: url(name) } });
  try {
    await migrate(db, { migrationsFolder: folder });
  } finally {
    await db.$client.end();
  }
}
/** A copy of drizzle/ whose journal ends before 0011. */
function before0011() {
  const dir = mkdtempSync(join(tmpdir(), "hp-migrations-"));
  dirs.push(dir);
  cpSync("drizzle", dir, { recursive: true });
  const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8"));
  journal.entries = journal.entries.filter((e: { idx: number }) => e.idx < 11);
  writeFileSync(join(dir, "meta/_journal.json"), JSON.stringify(journal));
  return dir;
}

afterAll(async () => {
  for (const name of scratch) await admin(`drop database if exists ${name} with (force)`);
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("migration 0011 custom pipelines", () => {
  it("maps deals, stage history, voice changes and waiting proposals to the seeded stages", async () => {
    const name = await createScratch();
    await migrateTo(name, before0011());
    const client = new Client({ connectionString: url(name) });
    await client.connect();
    try {
      const closed = new Date("2026-11-02T10:00:00Z");
      const deals: Record<string, string> = {};
      for (const slug of Object.keys(SLUG_NAMES)) {
        const closing = slug === "won" || slug === "lost";
        const { rows } = await client.query(
          `insert into deal (title, stage, closed_at, lost_reason) values ($1, $2, $3, $4) returning id`,
          [`Deal ${slug}`, slug, closing ? closed : null, slug === "lost" ? "Za drogo" : null],
        );
        deals[slug] = rows[0].id;
        await client.query(`insert into deal_stage_change (deal_id, from_stage, to_stage) values ($1, null, 'lead')`, [deals[slug]]);
        if (slug !== "lead") await client.query(`insert into deal_stage_change (deal_id, from_stage, to_stage) values ($1, 'lead', $2)`, [deals[slug], slug]);
      }
      const { rows: notes } = await client.query(`insert into note (kind, transcript_status, extraction_status) values ('voice', 'done', 'proposed') returning id`);
      const noteId = notes[0].id;
      await client.query(
        `insert into voice_change (note_id, record_type, record_id, field, before, after) values
          ($1, 'deal', $2, 'stage', '"lead"', '"proposal"'), ($1, 'deal', $2, 'stage', 'null', '"won"'), ($1, 'deal', $2, 'amountMinor', '1', '2')`,
        [noteId, deals.proposal],
      );
      await client.query(
        `insert into voice_proposal (note_id, position, kind, target_id, payload) values
          ($1, 0, 'update_deal', $2, $3), ($1, 1, 'create_deal', null, $4), ($1, 2, 'create_deal', null, $5)`,
        [
          noteId,
          deals.lead,
          JSON.stringify({ values: { stage: "negotiation", amount: "5" }, before: { stage: "lead", amount: "1" }, labels: {} }),
          JSON.stringify({ values: { title: "Nowa", stage: "qualified" }, labels: {} }),
          JSON.stringify({ values: { title: "Pusta", stage: "" }, labels: {}, dropped: ["stage", "amount"] }),
        ],
      );
      const counted = Number((await client.query(`select count(*) from deal`)).rows[0].count);
      const history = Number((await client.query(`select count(*) from deal_stage_change`)).rows[0].count);

      await migrateTo(name, "drizzle");

      const stages = (await client.query(`select s.id, s.name, s.kind from pipeline_stage s join pipeline p on p.id = s.pipeline_id where p.name = 'Sprzedaż'`)).rows;
      const id = (slug: keyof typeof SLUG_NAMES) => stages.find((s) => s.name === SLUG_NAMES[slug])!.id as string;
      expect(Number((await client.query(`select count(*) from deal`)).rows[0].count)).toBe(counted);
      expect(Number((await client.query(`select count(*) from deal_stage_change`)).rows[0].count)).toBe(history);
      const after = (await client.query(`select d.id, s.name, d.pipeline_id = s.pipeline_id as same, d.closed_at, d.lost_reason from deal d join pipeline_stage s on s.id = d.stage_id`)).rows;
      for (const [slug, stageName] of Object.entries(SLUG_NAMES)) {
        const row = after.find((r) => r.id === deals[slug])!;
        expect([row.name, row.same]).toEqual([stageName, true]);
        expect(row.closed_at?.toISOString() ?? null).toBe(slug === "won" || slug === "lost" ? closed.toISOString() : null);
        expect(row.lost_reason).toBe(slug === "lost" ? "Za drogo" : null);
      }
      const changes = (await client.query(`select c.deal_id, f.name as "from", t.name as "to" from deal_stage_change c left join pipeline_stage f on f.id = c.from_stage_id join pipeline_stage t on t.id = c.to_stage_id`)).rows;
      expect(changes).toHaveLength(history);
      expect(changes.filter((c) => c.from === null).every((c) => c.to === "Lead")).toBe(true);
      expect(changes.find((c) => c.deal_id === deals.lost && c.from)).toMatchObject({ from: "Lead", to: "Przegrana" });

      const voice = (await client.query(`select field, before, after from voice_change where record_id = $1 order by field, before is null`, [deals.proposal])).rows;
      expect(voice).toEqual([
        { field: "amountMinor", before: 1, after: 2 },
        { field: "stageId", before: id("lead"), after: id("proposal") },
        { field: "stageId", before: null, after: id("won") },
      ]);
      const payloads = (await client.query(`select payload from voice_proposal order by position`)).rows.map((r) => r.payload);
      expect(payloads[0]).toEqual({ values: { stageId: id("negotiation"), amount: "5" }, before: { stageId: id("lead"), amount: "1" }, labels: {} });
      expect(payloads[1]).toEqual({ values: { title: "Nowa", stageId: id("qualified") }, labels: {} });
      expect(payloads[2]).toEqual({ values: { title: "Pusta", stageId: "" }, labels: {}, dropped: ["stageId", "amount"] });
      const columns = (await client.query(`select table_name, column_name from information_schema.columns where table_name in ('deal', 'deal_stage_change') and column_name in ('stage', 'from_stage', 'to_stage')`)).rows;
      expect(columns).toEqual([]);
    } finally {
      await client.end();
    }
  });

  it("refuses, and rolls back, history whose from-stage maps to no stage", async () => {
    const name = await createScratch();
    await migrateTo(name, before0011());
    const client = new Client({ connectionString: url(name) });
    await client.connect();
    try {
      const { rows } = await client.query(`insert into deal (title, stage) values ('Bad history', 'lead') returning id`);
      await client.query(`insert into deal_stage_change (deal_id, from_stage, to_stage) values ($1, 'bogus', 'lead')`, [rows[0].id]);
      await expect(migrateTo(name, "drizzle")).rejects.toThrow();
      // Nothing of 0011 stayed: the old columns are there, the new tables are not.
      expect((await client.query(`select from_stage from deal_stage_change`)).rows).toEqual([{ from_stage: "bogus" }]);
      expect((await client.query(`select to_regclass('pipeline') as t`)).rows[0].t).toBeNull();
    } finally {
      await client.end();
    }
  });

  it("a fresh database gets Sprzedaż with six stages in order", async () => {
    const name = await createScratch();
    await migrateTo(name, "drizzle");
    const client = new Client({ connectionString: url(name) });
    await client.connect();
    try {
      const { rows } = await client.query(`select p.name as pipeline, p.position as pp, s.name, s.position, s.kind from pipeline_stage s join pipeline p on p.id = s.pipeline_id order by s.position`);
      expect(rows.map((r) => [r.pipeline, r.pp, r.name, r.position, r.kind])).toEqual([
        ["Sprzedaż", 0, "Lead", 0, "open"],
        ["Sprzedaż", 0, "Kwalifikacja", 1, "open"],
        ["Sprzedaż", 0, "Oferta", 2, "open"],
        ["Sprzedaż", 0, "Negocjacje", 3, "open"],
        ["Sprzedaż", 0, "Wygrana", 4, "won"],
        ["Sprzedaż", 0, "Przegrana", 5, "lost"],
      ]);
    } finally {
      await client.end();
    }
  });
});
