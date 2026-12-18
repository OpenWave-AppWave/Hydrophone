import { createMember, expect, pipelineId, signIn, sql, stageId, tag, test } from "./fixtures";

// The page never scrolls sideways (DESIGN.md §5): every main page at six widths. Scroll boxes inside it (tables, tab rows,
// the deals board) may; the document may not. Seeds its own records with long names, a long custom value and a second
// pipeline, so every page shows its widest content.
test.describe.configure({ mode: "serial" });

const WIDTHS = [320, 390, 768, 1024, 1440, 1920];

test("no page scrolls sideways at any width", async ({ page, browser }) => {
  test.setTimeout(15 * 60_000);
  const member = createMember("responsive");
  await signIn(page, member);
  const t = tag();
  const me = `(select id from "user" where email = '${member.email}')`;
  const long = `Przedsiębiorstwo Handlowo-Usługowe Wielkopolskie Hurtownie Spożywcze ${t}`;
  const field = sql(`insert into custom_field (entity, label, type, position) values ('company', 'Opis działalności z bardzo długą etykietą ${t}', 'text', 31000) returning id;`).trim();
  const second = sql(`insert into pipeline (name, position) values ('Partnerstwa strategiczne ${t}', 903) returning id;`).trim();
  sql(`insert into pipeline_stage (pipeline_id, name, position, kind) values ('${second}', 'Pierwsza rozmowa', 0, 'open'), ('${second}', 'Wygrana', 1, 'won'), ('${second}', 'Przegrana', 2, 'lost');`);
  try {
    const company = sql(
      `insert into company (name, website, phone, city, custom, created_by_id) values ('${long}', 'https://bardzo-dluga-domena-internetowa-przedsiebiorstwa.example.com', '+48 600 100 200', 'Konstancin-Jeziorna', '{"${field}": "${"Hurt i dystrybucja ".repeat(8)}"}', ${me}) returning id;`,
    ).trim();
    const person = sql(
      `insert into person (first_name, last_name, email, title, company_id, created_by_id) values ('Maksymilian', 'Wierzbicki-Szczepańczyk ${t}', 'maksymilian.wierzbicki-szczepanczyk.${t}@bardzo-dluga-domena.example.com', 'Dyrektor ds. Rozwoju Sprzedaży Regionalnej', '${company}', ${me}) returning id;`,
    ).trim();
    const deal = sql(
      `insert into deal (title, amount_minor, owner_id, company_id, person_id, pipeline_id, stage_id, created_by_id) values ('Wdrożenie systemu CRM w oddziałach regionalnych ${long}', 99999999900, ${me}, '${company}', '${person}', '${pipelineId()}', '${stageId("Lead")}', ${me}) returning id;`,
    ).trim();
    sql(`insert into task (title, due_date, assignee_id, deal_id, created_by_id) values ('Zadzwonić w sprawie ${long}', current_date, ${me}, '${deal}', ${me});`);
    const pages = [
      "/",
      "/tasks",
      "/deals",
      "/deals?layout=list",
      "/people",
      `/companies?cols=city,website,phone,people,updatedAt,cf:${field}`,
      `/people/${person}`,
      `/companies/${company}`,
      `/deals/${deal}`,
      "/voice",
      "/settings/fields",
      "/settings/pipelines",
      "/integrations",
      "/team",
      "/account",
    ];
    const wide: string[] = [];
    const check = async (target: typeof page, path: string) => {
      for (const width of WIDTHS) {
        await target.setViewportSize({ width, height: width < 768 ? 844 : 900 });
        await target.goto(path);
        await target.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
        const over = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) wide.push(`${path} @${width}px: ${over}px wider`);
      }
    };
    for (const path of pages) await check(page, path);
    const signedOut = await browser.newPage();
    for (const path of ["/sign-in", "/forgot-password"]) await check(signedOut, path);
    await signedOut.close();
    expect(wide).toEqual([]);
  } finally {
    sql(`delete from custom_field where id = '${field}'; delete from pipeline_stage where pipeline_id = '${second}'; delete from pipeline where id = '${second}';`);
  }
});
