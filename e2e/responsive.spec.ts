import { createMember, expect, pipelineId, signIn, sql, stageId, tag, test } from "./fixtures";

// The page never scrolls sideways (DESIGN.md §5), nor down past its content: every main page at six widths. Scroll boxes inside it (tables, tab rows,
// the deals board) may; the document may not. Seeds its own records with long names, a long custom value and a second
// pipeline, so every page shows its widest content.
test.describe.configure({ mode: "serial" });

const WIDTHS = [320, 390, 768, 1024, 1440, 1920];

test("no page scrolls sideways or past its end at any width", async ({ page, browser }) => {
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
    const task = sql(`insert into task (title, due_date, assignee_id, deal_id, created_by_id) values ('Zadzwonić w sprawie ${long}', current_date, ${me}, '${deal}', ${me}) returning id;`).trim();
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
      `/tasks/${task}`,
      `/tasks/${task}/edit`,
      "/voice",
      "/settings/fields",
      "/settings/pipelines",
      "/integrations",
      "/team",
      "/account",
    ];
    const wide: string[] = [];
    const check = async (target: typeof page, path: string, open?: () => Promise<void>) => {
      for (const width of WIDTHS) {
        await target.setViewportSize({ width, height: width < 768 ? 844 : 900 });
        await target.goto(path);
        await target.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => {});
        await open?.();
        const over = await target.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        if (over > 0) wide.push(`${path}${open ? " (editor open)" : ""} @${width}px: ${over}px wider`);
        const below = await target.evaluate(() => {
          const end = (document.querySelector("main")?.getBoundingClientRect().bottom ?? Infinity) + window.scrollY;
          return Math.floor(document.documentElement.scrollHeight - Math.max(end, document.documentElement.clientHeight));
        });
        if (below > 0) wide.push(`${path}${open ? " (editor open)" : ""} @${width}px: ${below}px of nothing below`);
      }
    };
    for (const path of pages) await check(page, path);
    // 016: with an inline editor open, in Polish: the longest custom field label on the record page, and a list cell.
    sql(`update "user" set locale = 'pl' where email = '${member.email}';`);
    const label = `Opis działalności z bardzo długą etykietą ${t}`;
    await check(page, `/companies/${company}`, async () => {
      await page.getByRole("button", { name: new RegExp(`^Edytuj: ${label}`) }).click();
      await expect(page.getByRole("textbox", { name: label })).toBeFocused();
    });
    await check(page, `/companies?cols=city,website,phone,people,updatedAt,cf:${field}`, async () => {
      // By keyboard: on narrow screens the sticky name column covers a cell until the table is scrolled.
      await page.getByRole("row").filter({ hasText: long }).getByRole("button", { name: /^Edytuj: Miasto/ }).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("row").getByRole("textbox", { name: "Miasto" })).toBeVisible();
    });
    const signedOut = await browser.newPage();
    for (const path of ["/sign-in", "/forgot-password", "/oauth/error"]) await check(signedOut, path);
    await signedOut.close();
    expect(wide).toEqual([]);
  } finally {
    sql(`delete from custom_field where id = '${field}'; delete from pipeline_stage where pipeline_id = '${second}'; delete from pipeline where id = '${second}';`);
  }
});

// 014: the assistant's typed panel at the six widths: no sideways scroll, the input visible, 44 px targets below md. The
// open is stubbed (the instance-wide AI settings belong to the "assistant" project).
test("the assistant panel fits every width", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, createMember("panel"));
  const id = "55555555-5555-4555-8555-555555555555";
  await page.route("**/api/assistant", (route) => route.fulfill({ status: 201, json: { ok: true, conversationId: id, mode: "typed", live: null, tts: { available: false, reason: "not_configured" }, turnsLeft: 5 } }));
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 768 ? 844 : 900 });
    await page.goto("/");
    await page.keyboard.press("ControlOrMeta+k");
    const panel = page.locator("[data-assistant-panel]");
    await expect(panel).toHaveAttribute("data-state", "typed");
    const input = panel.getByRole("textbox");
    await expect(input).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    const box = await panel.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    if (width < 768) for (const control of await panel.getByRole("button").all()) expect((await control.boundingBox())!.height, `${width}px`).toBeGreaterThanOrEqual(44);
  }
});
