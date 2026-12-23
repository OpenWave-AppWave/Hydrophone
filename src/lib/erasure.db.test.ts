import { randomBytes, randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { afterAll, expect, it } from "vitest";
import { appConnection, company, deal, externalRef, note, oceanProposal, person, savedView, task, voiceChange, voiceProposal } from "@/db/schema";
import { personInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { saveForm } from "@/lib/inline-edit";
import { unknownSignals } from "@/lib/insights/schema";
import { deletePerson, staysWithout, updatePerson } from "@/lib/people";
import { createMember } from "@/lib/team";
import { sales } from "@/test/sales";
import { safely } from "@/worker/safely";

afterAll(() => db.$client.end());

/**
 * Where a deleted person's data may stay, each for a reason a member is told. Anything else in the whole database is a
 * leak: a new table or column that keeps a copy has to be cleared by `deletePerson`, or explained here.
 */
const STAYS = [
  // Deals a member named; the dialog lists them. Those another app sent are renamed.
  "deal.title",
  // The text of notes on other records; the dialog says so.
  "note.body",
  // Open tasks; the dialog lists them.
  "task.title",
];

it("a deleted person is nowhere in the database but where the dialog says", async () => {
  const letters = randomBytes(4).toString("hex").replace(/\d/g, (d) => "ghijklmnop"[Number(d)]);
  const [first, last, former] = ["Zenobia", `Erasowa${letters}`, `Dawna${letters}`];
  const digits = `6${String(randomBytes(4).readUInt32BE()).padStart(8, "0").slice(-8)}`;
  const [email, phone] = [`zenobia.${letters}@klient.example`, `+48 ${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`];
  const member = await createMember(`erasure.${letters}@db-test.example`, "Anna Testowa", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  const st = await sales();
  const name = `${first} ${last}`;
  const [{ id: firm }] = await db.insert(company).values({ name: `Firma ${letters.slice(0, 3)}` }).returning({ id: company.id });
  const [{ id, at }] = await db.insert(person).values({ firstName: first, lastName: former, email, phone, companyId: firm }).returning({ id: person.id, at: person.updatedAt });

  // Renamed in the Edit form: the history keeps both names, and an assistant is not told the former one.
  const renamed = personInput.parse({ firstName: first, lastName: last, email, phone, title: "", companyId: firm });
  expect(await saveForm(member.userId, "person", id, at.toISOString(), (tx) => updatePerson(id, renamed, tx))).toMatchObject({ ok: true });

  const newDeal = async (title: string, personId: string | null) => (await db.insert(deal).values({ title, pipelineId: st.id, stageId: st.lead, currency: "PLN", personId }).returning({ id: deal.id }))[0].id;
  const [named, reached, other] = [await newDeal(`Oferta: ${name}`, id), await newDeal(`${email}, ${digits.slice(0, 3)}-${digits.slice(3)}`, id), await newDeal("Inna szansa", null)];
  // Named by a member, and one whose title was corrected before: its history keeps no name.
  await newDeal(`Umowa ${name}`, id);
  const corrected = await newDeal("Umowa z klientką", id);
  const connectionId = randomUUID();
  await db.insert(appConnection).values({ id: connectionId, app: "adtsunami", baseUrl: "https://ads.example", state: "closed" });
  for (const dealId of [named, reached]) {
    const remoteId = randomUUID();
    const [{ title }] = await db.select({ title: deal.title }).from(deal).where(eq(deal.id, dealId));
    await db.insert(externalRef).values([
      { connectionId, remoteType: "person", remoteId, localType: "person", localId: id, status: { name } },
      { connectionId, remoteType: "lead", remoteId, localType: "deal", localId: dealId, status: { title } },
    ]);
  }

  // Their own notes go with them; another record's note proposed a change of them and offers them in its lists.
  await db.insert(note).values([{ personId: id, body: `${name}, ${phone}` }, { personId: id, kind: "voice", clientId: randomUUID(), body: `Dzwonić do ${name}`, transcriptStatus: "done" }]);
  const [{ id: about }] = await db.insert(note).values({ companyId: firm, kind: "voice", body: `Rozmowa: ${name}`, transcriptStatus: "done", extractionStatus: "proposed" }).returning({ id: note.id });
  const values = { firstName: first, lastName: last, email, phone };
  const option = { id, label: name, before: { phone } };
  await db.insert(voiceProposal).values([
    { noteId: about, position: 0, kind: "update_person", targetId: id, payload: { values, before: { lastName: former }, labels: { [id]: name } } },
    { noteId: about, position: 1, kind: "create_person", status: "applied", resultId: id, payload: { values, labels: {} } },
    { noteId: about, position: 2, kind: "update_person", payload: { values: { title: "x" }, labels: { [id]: name } }, candidates: { target: { options: [option, { id: randomUUID(), label: "Ktoś inny" }] } } },
    { noteId: about, position: 3, kind: "create_task", payload: { values: { title: "Oddzwonić", link: `person:${id}` }, labels: { [`person:${id}`]: name } }, candidates: { link: { options: [{ id: `person:${id}`, label: name }] } } },
  ]);
  const insight = (named: string[], sources: string[]) => ({ summary: [{ text: `Decyduje ${name}`, cites: [] }], signals: unknownSignals(), risks: [], nextSteps: [], sources, named, omitted: 0, dropped: 0, trigger: "manual" as const, model: "m", at: "2026-12-20T10:00:00Z" });
  const [{ id: analysis }] = await db.insert(note).values({ dealId: other, kind: "analysis", extractionStatus: "applied", insight: insight([id], []) }).returning({ id: note.id });
  await db.insert(voiceProposal).values((["applied", "skipped", "proposed"] as const).map((status, position) => ({ noteId: analysis, position, status, kind: "create_task" as const, payload: { values: { title: `Zadzwonić do ${name}` }, why: `${name} prosi`, labels: {} } })));
  await db.insert(oceanProposal).values({ source: "mcp", sourceId: randomUUID(), sourceName: "Claude", kind: "update_person", subjectType: "person", subjectId: id, params: { values: { lastName: last } }, expiresAt: new Date(Date.now() + 86_400_000) });
  await db.insert(task).values([{ title: `Wysłać umowę: ${name}`, personId: id }, { title: `Zrobione dla ${name}`, personId: id, doneAt: new Date() }]);
  const [{ id: open }] = await db.insert(task).values({ title: "Zadzwonić do klientki", personId: id }).returning({ id: task.id });
  await db.insert(voiceChange).values([{ recordType: "task", recordId: open, field: "title", before: `Zadzwonić do ${name}`, after: "Zadzwonić do klientki", source: "inline" }, { recordType: "deal", recordId: corrected, field: "title", before: `Umowa ${name}`, after: "Umowa z klientką", source: "inline" }]);
  const many = await db.insert(task).values(Array.from({ length: 25 }, (_, i) => ({ title: `Zadanie ${i}`, personId: id }))).returning({ id: task.id });
  const stays = await staysWithout(id);
  expect([stays.titles.length, stays.titles.length + stays.more]).toEqual([20, 25 + 6]);
  await db.delete(task).where(inArray(task.id, many.map((m) => m.id)));
  expect(await staysWithout(id)).toMatchObject({ titles: expect.arrayContaining([`Wysłać umowę: ${name}`, `Umowa ${name}`]), more: 0 });
  const view = (label: string, filters: unknown[]) => ({ entity: "person" as const, name: label, ownerId: member.userId, shared: true, config: { columns: [], sort: [], filters } as never });
  await db.insert(savedView).values([{ ...view(`Szanse ${letters.slice(0, 2)}`, [{ field: "title", op: "contains", value: name }]), entity: "deal" as const }, view(`Klientka ${last}`, [{ field: "name", op: "contains", value: last.toLowerCase() }]), view(`Telefon ${letters.slice(0, 2)}`, [{ field: "phone", op: "contains", value: digits }, { field: "email", op: "eq", value: email }, { field: "title", op: "contains", value: "Prezes" }])]);

  // A job that fails while it handles them, as the worker runs it.
  const boss = new PgBoss({ connectionString: process.env.DATABASE_URL!, supervise: false, schedule: false });
  await boss.start();
  await boss.createQueue("erasure", { retryLimit: 0 });
  const fails = Object.assign(new Error(`Key (email)=(${email}) already exists.`), { code: "23505", detail: name, cause: new Error(phone) });
  await boss.work("erasure", { pollingIntervalSeconds: 0.5 }, safely(async () => Promise.reject(fails)));
  const job = (await boss.send("erasure", { personId: id }))!;
  await expect.poll(async () => (await boss.getJobById("erasure", job))?.output, { timeout: 10_000 }).toMatchObject({ message: "Error (23505)" });
  await boss.stop({ graceful: false });

  const where = async () => {
    // Every schema of ours: pg-boss keeps the errors of failed jobs in its own.
    const { rows } = await db.execute<{ s: string; t: string; c: string }>(sql`select table_schema as s, table_name as t, column_name as c from information_schema.columns where table_schema not in ('pg_catalog', 'information_schema') and data_type in ('text', 'character varying', 'jsonb', 'json', 'ARRAY') order by 1, 2, 3`);
    expect(new Set(rows.map((r) => r.s))).toEqual(new Set(["drizzle", "pgboss", "public"]));
    const found: string[] = [];
    for (const { s, t, c } of rows) {
      const column = sql`${sql.identifier(c)}::text`;
      const { rows: hits } = await db.execute(sql`select 1 from ${sql.identifier(s)}.${sql.identifier(t)} where ${column} ilike any(${sql.param([last, former, email].map((v) => `%${v}%`))}::text[]) or regexp_replace(${column}, '\\D', '', 'g') like ${`%${digits}%`} limit 1`);
      if (hits.length) found.push(`${s === "public" ? "" : `${s}.`}${t}.${c}`);
    }
    return found;
  };
  // The scan sees every kind of place filled above.
  expect(await where()).toEqual(expect.arrayContaining(["deal.title", "external_ref.status", "note.body", "note.insight", "ocean_proposal.params", "person.email", "saved_view.config", "saved_view.name", "task.title", "voice_change.before", "voice_proposal.candidates", "voice_proposal.payload"]));
  expect(await deletePerson(id)).toBe(true);
  expect(await where()).toEqual(STAYS);
  // What is not about them stays.
  expect((await db.select({ config: savedView.config }).from(savedView).where(eq(savedView.ownerId, member.userId))).flatMap((v) => v.config.filters)).toEqual([{ field: "title", op: "contains", value: "Prezes" }]);
  expect(await db.$count(voiceProposal, eq(voiceProposal.noteId, about))).toBe(2);
});

it("views that look for somebody else of that name, or for a common word, stay", async () => {
  const t = randomBytes(4).toString("hex");
  const member = await createMember(`views.${t}@db-test.example`, "Anna Testowa", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  const [relative, , office] = await db.insert(person).values([{ firstName: "Jan", lastName: `Nowak${t}` }, { firstName: "Ewa", lastName: `Nowak${t}` }, { firstName: `Biuro${t}` }]).returning({ id: person.id });
  const filter = (field: string, value: string) => ({ field, op: "contains", value });
  const filters = [filter("name", `Nowak${t}`), filter("name", `Biuro${t}`), filter("name", `Jan Nowak${t}`)];
  const base = { ownerId: member.userId, shared: true };
  await db.insert(savedView).values([{ ...base, entity: "person", name: `Biuro${t} i Nowak${t}`, config: { columns: [], sort: [], filters } as never }, { ...base, entity: "company", name: `Firmy ${t}`, config: { columns: [], sort: [], filters: [filter("name", `Biuro${t}`)] } as never }]);
  for (const { id } of [relative, office]) expect(await deletePerson(id)).toBe(true);
  const now = await db.select({ name: savedView.name, config: savedView.config }).from(savedView).where(eq(savedView.ownerId, member.userId)).orderBy(savedView.name);
  expect(now.map((v) => [v.name, v.config.filters])).toEqual([[`Biuro${t} i Nowak${t}`, filters.slice(0, 2)], [`Firmy ${t}`, [filter("name", `Biuro${t}`)]]]);
});
