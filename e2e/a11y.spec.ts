import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, signIn, sql, tag, test, wcagViolations } from "./fixtures";

const VARIANTS = [
  { colorScheme: "light", locale: "en-US" },
  { colorScheme: "dark", locale: "en-US" },
  { colorScheme: "light", locale: "pl-PL" },
  { colorScheme: "dark", locale: "pl-PL" },
] as const;

async function audit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const violations = await wcagViolations(page);
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

for (const variant of VARIANTS) {
  test(`pages have no WCAG 2.1 AA violations (${variant.colorScheme}, ${variant.locale})`, async ({ browser }) => {
    test.setTimeout(120_000);
    const visitor = await newUserPage(browser, variant);
    await audit(visitor, "/sign-in");
    await audit(visitor, "/invite/not-a-real-token");
    await audit(visitor, "/forgot-password");
    await audit(visitor, "/reset-password/not-a-real-token");

    const member = createMember("a11y");
    const page = await newUserPage(browser, variant);
    await signIn(page, member);
    await expect(page).toHaveURL(/\/$/);
    const t = tag();
    const companyId = sql(`insert into company (name, website, city) values ('A11y ${t}', 'https://a11y.example', 'Gdańsk') returning id;`).trim();
    const personId = sql(`insert into person (first_name, last_name, title, company_id) values ('Łucja', 'A11y ${t}', 'CTO', '${companyId}') returning id;`).trim();
    sql(`insert into note (body, person_id) values ('Called about the offer', '${personId}');`);
    const voice = (parent: string, status: string, body: string | null, error: string | null = null) =>
      sql(`insert into note (kind, body, person_id, author_id, audio_path, audio_mime, duration_ms, transcript_status, transcript_error) values ('voice', ${body ? `'${body}'` : "null"}, ${parent}, (select id from "user" where email = '${member.email}'), gen_random_uuid() || '.webm', 'audio/webm', 42000, '${status}', ${error ? `'${error}'` : "null"});`);
    voice(`'${personId}'`, "done", "Rozmowa o ofercie, oddzwonić w piątek");
    voice(`'${personId}'`, "waiting_provider", null);
    voice("null", "failed", null, "http_500");
    const dealId = sql(`insert into deal (title, amount_minor, company_id, person_id, owner_id) values ('A11y deal ${t}', 2400050, '${companyId}', '${personId}', (select id from "user" where email = '${member.email}')) returning id;`).trim();
    sql(`insert into deal_stage_change (deal_id, to_stage) values ('${dealId}', 'lead');`);
    const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date(Date.now() + offset * 86_400_000));
    const me = `(select id from "user" where email = '${member.email}')`;
    const taskId = sql(`insert into task (title, due_date, assignee_id, deal_id) values ('Send the offer ${t}', '${day(-1)}', ${me}, '${dealId}'), ('Call back ${t}', '${day(0)}', ${me}, null), ('Plan ${t}', '${day(3)}', ${me}, null) returning id;`).trim().split("\n")[0];
    // A voice note waiting for review (006): an update with values before, a choice between records, a possible duplicate.
    const proposed = sql(
      `insert into note (kind, body, person_id, author_id, audio_path, audio_mime, duration_ms, transcript_status, extraction_status, extraction_version) values ('voice', 'Acme chce ofertę na 24 tysiące', '${personId}', ${me}, gen_random_uuid() || '.webm', 'audio/webm', 9000, 'done', 'proposed', 1) returning id;`,
    ).trim();
    sql(`insert into voice_proposal (note_id, position, kind, target_id, payload, candidates) values
      ('${proposed}', 0, 'update_deal', '${dealId}', '{"values":{"amount":"25000","stage":"proposal"},"before":{"amount":"24000.50","stage":"lead"},"labels":{"${dealId}":"A11y deal ${t}"}}', null),
      ('${proposed}', 1, 'create_task', null, '{"values":{"title":"Wyślij ofertę","dueDate":"${day(2)}","dueTime":"","link":""},"labels":{}}', '{"link":{"options":[{"id":"person:${personId}","label":"Łucja A11y ${t}"},{"id":"company:${companyId}","label":"A11y ${t}"}]}}'),
      ('${proposed}', 2, 'create_person', '${personId}', '{"values":{"firstName":"Łucja","lastName":"A11y ${t}","email":"","phone":"+48 600 100 200","title":"","companyId":"${companyId}"},"labels":{"${companyId}":"A11y ${t}"},"dropped":["email"]}', '{"target":{"options":[{"id":"${personId}","label":"Łucja A11y ${t}"}],"allowNew":true}}');`);
    sql(`insert into voice_change (note_id, record_type, record_id, field, before, after, actor_id) values ('${proposed}', 'deal', '${dealId}', 'amountMinor', '2000000', '2400050', ${me}), ('${proposed}', 'deal', '${dealId}', 'stage', '"qualified"', '"lead"', ${me});`);
    for (const path of ["/", "/team", "/account", "/integrations", "/voice", "/people", "/people/new", `/people/${personId}`, "/companies", `/companies/${companyId}`, `/companies/${companyId}/edit`, "/deals", "/deals?view=list", "/deals/new", `/deals/${dealId}`, `/deals/${dealId}/edit`, "/tasks", "/tasks?status=done&assignee=anyone", `/tasks/${taskId}`]) {
      await audit(page, path);
    }
  });
}
