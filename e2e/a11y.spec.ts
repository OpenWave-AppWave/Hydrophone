import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { createMember, expect, newUserPage, signIn, sql, tag, test } from "./fixtures";

const WCAG_21_AA = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];
const VARIANTS = [
  { colorScheme: "light", locale: "en-US" },
  { colorScheme: "dark", locale: "en-US" },
  { colorScheme: "light", locale: "pl-PL" },
  { colorScheme: "dark", locale: "pl-PL" },
] as const;

async function audit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG_21_AA).analyze();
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
    const dealId = sql(`insert into deal (title, amount_minor, company_id, person_id, owner_id) values ('A11y deal ${t}', 2400050, '${companyId}', '${personId}', (select id from "user" where email = '${member.email}')) returning id;`).trim();
    sql(`insert into deal_stage_change (deal_id, to_stage) values ('${dealId}', 'lead');`);
    for (const path of ["/", "/team", "/account", "/integrations", "/people", "/people/new", `/people/${personId}`, "/companies", `/companies/${companyId}`, `/companies/${companyId}/edit`, "/deals", "/deals?view=list", "/deals/new", `/deals/${dealId}`, `/deals/${dealId}/edit`]) {
      await audit(page, path);
    }
  });
}
