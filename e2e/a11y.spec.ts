import { randomUUID } from "node:crypto";
import type { BrowserContextOptions, Page } from "@playwright/test";
import { createMember, expect, newUserPage, pipelineId, signIn, sql, stageId, tag, test, wcagViolations } from "./fixtures";

const VARIANTS = [
  { colorScheme: "light", locale: "en-US" },
  { colorScheme: "dark", locale: "en-US" },
  { colorScheme: "light", locale: "pl-PL" },
  { colorScheme: "dark", locale: "pl-PL" },
] as const;

const PUBLIC = ["/sign-in", "/invite/not-a-real-token", "/forgot-password", "/reset-password/not-a-real-token"];
// `:person`, `:company`, `:deal`, `:task`, `:pipeline`: the records seeded for the variant.
const SIGNED_IN = [
  "/",
  "/team",
  "/account",
  "/integrations",
  "/voice",
  "/people",
  "/people/new",
  "/people/:person",
  "/companies",
  "/companies/:company",
  "/companies/:company/edit",
  // The board shows every open deal: runs on a shared database pile up a thousand, so the member's own (same markup).
  "/deals?view=all&f=:mine",
  "/deals?layout=list",
  "/deals/new",
  "/deals/:deal",
  "/deals/:deal/edit",
  "/tasks",
  "/tasks?view=all&f=:done",
  "/tasks/:task",
  "/settings/pipelines",
  "/settings/pipelines/:pipeline",
];

/** 014: the assistant's open and one turn answered from fixed events (cards, a pending change), no providers. */
async function stubAssistant(page: Page) {
  const id = "44444444-4444-4444-8444-444444444444";
  await page.route("**/api/assistant", (route) => route.fulfill({ status: 201, json: { ok: true, conversationId: id, mode: "typed", live: null, tts: { available: false, reason: "not_configured" }, turnsLeft: 5 } }));
  const link = { href: "/deals", label: "Acme – wdrożenie" };
  const events = [
    { type: "card", card: { kind: "deals", count: 1, totals: [{ currency: "PLN", amountMinor: 2_400_000 }], items: [{ ...link, stage: "Kwalifikacja", amountMinor: 2_400_000, currency: "PLN", expectedClose: null }] } },
    { type: "pending", pending: { id, kind: "move_deal", rows: [{ record: "Acme – wdrożenie", field: "stage", before: "Kwalifikacja", after: "Negocjacje" }], readback: "Przesunąć?", requiresTap: false, expiresAt: Date.now() + 120_000 } },
    { type: "say", seq: 0, text: "Przesunąć szansę Acme – wdrożenie z etapu Kwalifikacja do Negocjacje? Powiedz »tak« albo dotknij Potwierdź.", readback: true, speak: false },
    { type: "done", turnsLeft: 5 },
  ];
  await page.route(`**/api/assistant/${id}/**`, (route) => route.fulfill({ status: 200, contentType: "application/x-ndjson", body: events.map((e) => JSON.stringify(e)).join("\n") }));
}

async function audit(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  const violations = await wcagViolations(page);
  expect(violations, `${path}: ${violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")}`).toEqual([]);
}

for (const variant of VARIANTS) {
  test.describe(`WCAG 2.1 AA (${variant.colorScheme}, ${variant.locale})`, () => {
    let session: BrowserContextOptions["storageState"];
    let ids: Record<string, string> = {};

    // A member signed in once with the variant's language, and records that fill every page with real content.
    test.beforeAll(async ({ browser }) => {
      // A sign-in and some twenty SQL seeds through `docker compose exec`.
      test.setTimeout(60_000);
      const member = createMember("a11y");
      const page = await newUserPage(browser, variant);
      await signIn(page, member);
      await expect(page).toHaveURL(/\/$/);
      session = await page.context().storageState();
      await page.context().close();

      const t = tag();
      const companyId = sql(`insert into company (name, website, city) values ('A11y ${t}', 'https://a11y.example', 'Gdańsk') returning id;`).trim();
      // 013: registry facts, a confirmed web summary and an open proposal in the company's research panel.
      sql(`update company set legal_name = 'A11Y SPÓŁKA Z O.O.', vat_status = 'active', krs = '0000999001', legal_form = 'SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ', pkd = '62.01.Z DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM', registered_address = 'DŁUGA 5, 80-001 GDAŃSK', registry_sources = '{vat,krs}', registry_checked_at = now(), description = 'Robi oprogramowanie.', description_sources = '[{"url":"https://a11y.example/o-nas","title":"O nas"}]' where id = '${companyId}';`);
      sql(`insert into company_research (company_id, status, domain, locale, proposal, resolved_at, resolved_by_id, created_at) values ('${companyId}', 'applied', 'a11y.example', 'pl', null, now(), (select id from "user" where email = '${member.email}'), now() - interval '1 hour'), ('${companyId}', 'proposed', 'a11y.example', 'pl', '{"description":"Robi oprogramowanie dla sklepów.","sources":[{"id":"S1","url":"https://a11y.example/o-nas","title":"O nas"}],"nip":"7251234561","nipSource":"S1"}', null, null, now());`);
      const personId = sql(`insert into person (first_name, last_name, title, company_id) values ('Łucja', 'A11y ${t}', 'CTO', '${companyId}') returning id;`).trim();
      sql(`insert into note (body, person_id) values ('Called about the offer', '${personId}');`);
      const voice = (parent: string, status: string, body: string | null, error: string | null = null) =>
        sql(`insert into note (kind, body, person_id, author_id, audio_path, audio_mime, duration_ms, transcript_status, transcript_error) values ('voice', ${body ? `'${body}'` : "null"}, ${parent}, (select id from "user" where email = '${member.email}'), gen_random_uuid() || '.webm', 'audio/webm', 42000, '${status}', ${error ? `'${error}'` : "null"});`);
      voice(`'${personId}'`, "done", "Rozmowa o ofercie, oddzwonić w piątek");
      voice(`'${personId}'`, "waiting_provider", null);
      voice("null", "failed", null, "http_500");
      const sales = pipelineId();
      const [lead, qualified, offer] = ["Lead", "Kwalifikacja", "Oferta"].map((name) => stageId(name));
      const dealId = sql(
        `insert into deal (title, amount_minor, company_id, person_id, owner_id, pipeline_id, stage_id) values ('A11y deal ${t}', 2400050, '${companyId}', '${personId}', (select id from "user" where email = '${member.email}'), '${sales}', '${lead}') returning id;`,
      ).trim();
      sql(`insert into deal_stage_change (deal_id, to_stage_id) values ('${dealId}', '${lead}');`);
      const day = (offset: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Warsaw" }).format(new Date(Date.now() + offset * 86_400_000));
      const me = `(select id from "user" where email = '${member.email}')`;
      const taskId = sql(`insert into task (title, due_date, assignee_id, deal_id) values ('Send the offer ${t}', '${day(-1)}', ${me}, '${dealId}'), ('Call back ${t}', '${day(0)}', ${me}, null), ('Plan ${t}', '${day(3)}', ${me}, null) returning id;`).trim().split("\n")[0];
      // A voice note waiting for review (006): an update with values before, a choice between records, a possible duplicate.
      const proposed = sql(
        `insert into note (kind, body, person_id, author_id, audio_path, audio_mime, duration_ms, transcript_status, extraction_status, extraction_version) values ('voice', 'Acme chce ofertę na 24 tysiące', '${personId}', ${me}, gen_random_uuid() || '.webm', 'audio/webm', 9000, 'done', 'proposed', 1) returning id;`,
      ).trim();
      sql(`insert into voice_proposal (note_id, position, kind, target_id, payload, candidates) values
        ('${proposed}', 0, 'update_deal', '${dealId}', '{"values":{"amount":"25000","stageId":"${offer}"},"before":{"amount":"24000.50","stageId":"${lead}"},"labels":{"${dealId}":"A11y deal ${t}"}}', null),
        ('${proposed}', 1, 'create_task', null, '{"values":{"title":"Wyślij ofertę","dueDate":"${day(2)}","dueTime":"","link":""},"labels":{}}', '{"link":{"options":[{"id":"person:${personId}","label":"Łucja A11y ${t}"},{"id":"company:${companyId}","label":"A11y ${t}"}]}}'),
        ('${proposed}', 2, 'create_person', '${personId}', '{"values":{"firstName":"Łucja","lastName":"A11y ${t}","email":"","phone":"+48 600 100 200","title":"","companyId":"${companyId}"},"labels":{"${companyId}":"A11y ${t}"},"dropped":["email"]}', '{"target":{"options":[{"id":"${personId}","label":"Łucja A11y ${t}"}],"allowNew":true}}');`);
      sql(`insert into voice_change (note_id, record_type, record_id, field, before, after, actor_id) values ('${proposed}', 'deal', '${dealId}', 'amountMinor', '2000000', '2400050', ${me}), ('${proposed}', 'deal', '${dealId}', 'stageId', '"${qualified}"', '"${lead}"', ${me});`);
      // 012: a labelled recording and the deal's analysis with citations, signals and a next step to confirm.
      const diarization = { turns: [{ speaker: "speaker_0", start: 0, end: 1.2, text: "Dzień dobry." }, { speaker: "speaker_1", start: 1.4, end: 3, text: "Budżet mamy zatwierdzony." }], labels: { speaker_0: { role: "member" } } };
      const recording = sql(
        `insert into note (kind, body, deal_id, author_id, audio_path, audio_mime, duration_ms, transcript_status, notice_version, diarization) values ('voice', 'Dzień dobry. Budżet mamy zatwierdzony.', '${dealId}', ${me}, gen_random_uuid() || '.webm', 'audio/webm', 3000, 'done', 1, '${JSON.stringify(diarization)}') returning id;`,
      ).trim();
      const unknown = { status: "unknown", text: null, cites: [] };
      const step = randomUUID();
      const insight = {
        summary: [{ text: "Budget approved.", cites: [{ note: recording, turn: 2 }] }],
        signals: { budget: { status: "known", text: "Approved.", cites: [{ note: recording, turn: 2 }] }, authority: unknown, need: unknown, timeline: unknown, decisionProcess: unknown, champion: unknown, competition: { status: "risk", text: "Another vendor.", cites: [{ note: recording }] } },
        risks: [{ text: "Another vendor may be cheaper.", cites: [{ note: recording }] }],
        nextSteps: [{ title: "Send the offer", why: "They are waiting.", dueDate: null, cites: [{ note: recording, turn: 2 }], proposal: step }],
        sources: [recording],
        omitted: 0,
        dropped: 1,
        trigger: "manual",
        model: "google/gemini-3.8-flash",
        at: new Date().toISOString(),
      };
      const analysis = sql(`insert into note (kind, deal_id, extraction_status, extraction_version, recorded_at, insight) values ('analysis', '${dealId}', 'proposed', 1, now(), '${JSON.stringify(insight)}') returning id;`).trim();
      sql(`insert into voice_proposal (id, note_id, position, kind, payload) values ('${step}', '${analysis}', 0, 'create_task', '${JSON.stringify({ values: { title: "Send the offer", dueDate: "", dueTime: "", link: `deal:${dealId}` }, labels: { [`deal:${dealId}`]: `A11y deal ${t}` }, why: "They are waiting.", cites: [{ note: recording, turn: 2 }] })}');`);
      const f = (filters: unknown) => Buffer.from(JSON.stringify(filters)).toString("base64url");
      ids = {
        person: personId,
        company: companyId,
        deal: dealId,
        task: taskId,
        pipeline: sales,
        mine: f([{ field: "ownerId", op: "any_of", value: ["me"] }]),
        done: f([{ field: "status", op: "any_of", value: ["done"] }]),
      };
    });

    // 009: the view picker and the Filters and Columns sheets, open over a filtered list.
    for (const [button, dialog] of [
      [/^View: /, "Views"],
      [/^Filters/, "Filters"],
      [/^Columns/, "Columns and sort"],
    ] as const) {
      test(`/companies with ${dialog} open`, async ({ browser }) => {
        const page = await newUserPage(browser, { ...variant, storageState: session });
        try {
          await page.goto(`/companies?f=${Buffer.from(JSON.stringify([{ field: "city", op: "contains", value: "Gda" }])).toString("base64url")}`);
          await page.getByRole("button", { name: variant.locale === "pl-PL" ? { "Views": /^Widok: /, "Filters": /^Filtry/, "Columns and sort": /^Kolumny/ }[dialog] : button }).click();
          await expect(page.getByRole("dialog")).toBeVisible();
          if (dialog === "Filters") await page.getByRole("dialog").getByRole("button").filter({ hasText: /Add condition|Dodaj warunek/ }).click();
          const violations = await wcagViolations(page);
          expect(violations, violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")).toEqual([]);
        } finally {
          await page.context().close();
        }
      });
    }

    // 012: the recording notice, open over a deal, and a citation chip opened.
    test("/deals/:deal with the recording notice and a citation open", async ({ browser }) => {
      const page = await newUserPage(browser, { ...variant, storageState: session });
      try {
        await page.goto(`/deals/${ids.deal}`);
        const insights = page.locator("[data-insights]");
        await insights.locator('[data-signal="budget"] button[aria-expanded]').click();
        await expect(insights.locator('[data-signal="budget"] a[href*="#note-"]')).toBeVisible();
        let violations = await wcagViolations(page);
        expect(violations, violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")).toEqual([]);
        await insights.getByRole("button", { name: variant.locale === "pl-PL" ? "Nagraj rozmowę" : "Record a conversation" }).click();
        await expect(page.getByRole("alertdialog")).toBeVisible();
        violations = await wcagViolations(page);
        expect(violations, violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    // 014: the assistant's typed panel with a pending change and an applied card (the open is stubbed: instance-wide AI
    // settings belong to the "assistant" project, which runs meanwhile; scenario 17 audits the live states).
    test("/ with the assistant panel open", async ({ browser }) => {
      const page = await newUserPage(browser, { ...variant, storageState: session });
      try {
        await stubAssistant(page);
        await page.goto("/");
        await page.keyboard.press("ControlOrMeta+k");
        await expect(page.locator("[data-assistant-panel]")).toHaveAttribute("data-state", "typed");
        const input = page.locator("[data-assistant-panel] input[type=text], [data-assistant-panel] input:not([type])").first();
        await input.fill("Przesuń Acme do negocjacji");
        await input.press("Enter");
        await expect(page.locator("[data-pending-card]")).toBeVisible();
        const violations = await wcagViolations(page);
        expect(violations, violations.map((v) => `${v.id} (${v.nodes.length})`).join(", ")).toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    for (const path of [...PUBLIC, ...SIGNED_IN]) {
      test(path, async ({ browser }) => {
        const page = await newUserPage(browser, PUBLIC.includes(path) ? variant : { ...variant, storageState: session });
        try {
          await audit(page, path.replace(/:(\w+)/g, (_, key: string) => ids[key]));
        } finally {
          await page.context().close();
        }
      });
    }
  });
}
