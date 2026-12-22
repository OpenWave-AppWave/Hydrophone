import { createMember, expect, pipelineId, signIn, sql, stageId, tag, test, toast, wcagViolations } from "./fixtures";

// 017: what a connected app sent, on the person's and the deal's timeline. Seeded in the database: nothing writes these
// entries yet.
const long = "bardzodlugaetykietabezspacji".repeat(8);
const MARKUP = `<img src=x onerror="document.title='hacked'"><b>pogrubienie</b>`;
const quoted = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'`;

function seed(t: string) {
  const personId = sql(`insert into person (first_name, last_name) values ('Ewa', 'Odbiorcza ${t}') returning id;`).trim();
  const dealId = sql(`insert into deal (title, person_id, pipeline_id, stage_id) values ('Lead ${t}', '${personId}', '${pipelineId()}', '${stageId("Lead")}') returning id;`).trim();
  const email = { type: "email", dealId, sentBy: "Anna Nowak", subject: `Oferta ${t} ${MARKUP}`, from: `Obcy <obcy@${long}.example.com>`, receivedAt: "2026-12-20T10:00:00Z", verified: false, truncated: true };
  const lead = {
    type: "ad_lead", dealId, sentBy: null, createdAt: "2026-12-19T10:00:00Z", platform: "facebook", organic: true, form: "Kontakt", campaign: long, adset: "Zestaw A", ad: "Reklama 1", company: "Firma z formularza",
    answers: [{ question: `${long}?`, answer: long }, { question: "Budżet?", answer: "" }],
  };
  const origin = "'connection', gen_random_uuid(), 'MailOcean'";
  const body = `Pierwszy wiersz ${MARKUP}\n${"Kolejny wiersz wiadomości.\n".repeat(40)}Ostatni wiersz`;
  sql(`insert into note (kind, person_id, body, received, origin_kind, origin_id, origin_name) values
    ('email', '${personId}', '${body.replaceAll("'", "''")}', ${quoted(email)}, ${origin}), ('ad_lead', '${personId}', '', ${quoted(lead)}, ${origin});
    insert into note (deal_id, body, origin_kind, origin_id, origin_name) values ('${dealId}', 'Notatka z integracji', 'api_key', gen_random_uuid(), 'ERP');`);
  return { personId, dealId };
}

test("received entries show their facts as text, fold a long email and can be deleted", async ({ page }) => {
  const t = tag();
  const { personId, dealId } = seed(t);
  await signIn(page, createMember("received"));
  await page.goto(`/deals/${dealId}`);
  const timeline = page.getByRole("region", { name: "Timeline" });
  const email = timeline.getByRole("listitem").filter({ hasText: "Sender not verified" });
  await expect(email).toContainText("MailOcean, sent by Anna Nowak");
  await expect(email).toContainText(`Oferta ${t} ${MARKUP}`);
  await expect(email).toContainText("This message was cut. The full text is in MailOcean.");
  await expect(page).not.toHaveTitle("hacked");
  await expect(timeline.locator("img, b")).toHaveCount(0);

  const more = email.getByRole("button", { name: "Show all" });
  const folded = (await email.boundingBox())!.height;
  await more.press("Enter");
  await expect(email.getByRole("button", { name: "Show less" })).toHaveAttribute("aria-expanded", "true");
  expect((await email.boundingBox())!.height).toBeGreaterThan(folded + 200);

  const lead = timeline.getByRole("listitem").filter({ hasText: "Ad lead" });
  for (const text of ["Not from a paid ad", "Zestaw A", "Reklama 1", "Firma z formularza", "Budżet?"]) await expect(lead).toContainText(text);

  // Undo of a deleted note keeps where it came from.
  const note = timeline.getByRole("listitem").filter({ hasText: "Notatka z integracji" });
  await note.getByRole("button", { name: /^Delete note/ }).click();
  await toast(page, "Note deleted").getByRole("button", { name: "Undo" }).click();
  await page.reload();
  await expect(note).toContainText("API: ERP");

  await page.goto(`/people/${personId}`);
  await email.getByRole("button", { name: /^Delete entry: MailOcean/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete entry" }).click();
  await expect(toast(page, "Entry deleted")).toBeVisible();
  await expect(email).toHaveCount(0);
  await expect(lead).toBeVisible();
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`received entries fit every width and pass axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    const { dealId } = seed(tag());
    await signIn(page, createMember("received"));
    await page.goto(`/deals/${dealId}`);
    await expect(page.getByText("Sender not verified")).toBeVisible();
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await wcagViolations(page)).toEqual([]);
  });
}
