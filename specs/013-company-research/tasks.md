# Tasks: Company research from NIP or website

Input: `spec.md`, `plan.md`, `research.md` in this folder. `[P]` = can run in parallel with the other `[P]` tasks of the
same group (different files, no dependency). Each task ends with `pnpm lint && pnpm typecheck && pnpm test` green
(plus `pnpm test:db` where the task adds db tests or changes the schema).

## Phase 1: Verify and lay the data

- [x] T001 Verify against the live services and record in `research.md` §1 and §4 (no code committed, the owner's
  OpenRouter key from the panel, nothing logged): one Chat Completions request with `tools: [openrouter:web_search
  {engine: exa, allowed_domains, max_results 5, max_total_results 10}]`, `max_tool_calls: 3` and `provider: {zdr: true,
  require_parameters: true}` on the default LLM — accepted or refused, the `annotations` shape, `usage.cost`; and the
  VAT list error code that carries "Limit zapytań…" from `KOD_Bledu_API_v1_6_2.xls`. If the tool request is refused
  under ZDR routing for the default model, record which suggested models accept it and update spec Assumptions.
- [x] T002 Schema (`src/db/schema.ts`): company registry columns, `description`, `description_sources`,
  `company_research`, `registry_quota`, `SETTING_NAMES` + `gus_bir`, `company_research`, `ACCOUNT_EVENT_TYPES` + three events;
  `pnpm db:generate`; review the SQL (CHECKs, partial unique indexes, cascade); db test: deleting a company deletes its
  research rows; NIP unique index refuses a duplicate.

## Phase 2: Registry (User Stories 1 and 2)

- [x] T003 [P] `src/lib/crm-input.ts`: `nip` (normalise, checksum → `nip_invalid`), `description` (≤ 2,000), export
  `isValidNip`; unit tests in `crm-input.test.ts` (valid, wrong check digit, remainder 10, `PL` prefix, dashes and
  spaces, 9 and 11 digits, letters).
- [x] T004 [P] `src/lib/registry/clients.ts`: `registryBases` with the `AI_TEST_HOST` rule, HTTP helper (10 s,
  `redirect: "error"`, 2 MB), VAT list and KRS clients with zod; unit tests `registry/clients.test.ts` with recorded
  answers (VAT: active, exempt, not registered, subject null, WL-115, limit, 500, oversize; KRS: `P`, `S` after 404,
  null PKD, website normalised; test-base misconfigurations throw).
- [x] T005 [P] `src/lib/registry/gus.ts`: login, search by NIP, full and PKD reports by `Typ`, logout; MTOM envelope
  extraction and flat XML reader; unit tests `registry/gus.test.ts` (recorded MTOM answers, entity decoding, empty sid
  → `invalid_key`, `KomunikatKod` 4 → not found, main PKD picked).
- [x] T006 `src/lib/registry/lookup.ts`: chain, merge with precedence, city from address, VAT cap of 90 per Warsaw day
  claimed atomically in `registry_quota` before each VAT-list call (not in-memory `allow()`), sealed token (seal/open,
  30 min, NIP-bound); unit tests `registry/lookup.test.ts` (precedence, partial failure keeps the failed source's
  columns, city title case for "02-738 WARSZAWA" and "KĘDZIERZYN-KOŹLE", refused claim → `registry_limit` without a
  request, tampered/expired/other-NIP token ignored); db test `registry/quota.db.test.ts` (90th claim passes, 91st
  refused, next Warsaw day starts again, two concurrent claims at 89 → exactly one passes, count kept across a new
  connection pool, i.e. a restart).
- [x] T007 `src/lib/companies.ts`: `getCompany` new columns, `nip_taken` on create/update, `writeRegistry` (only
  answering sources' columns; city and website only when empty; name never), `updateCompany` clears
  `description_sources` when the description changes; `src/lib/extraction/context.ts:171-176` returns `nip` and
  `description`; db tests in `companies.db.test.ts` and `extraction/extraction.db.test.ts` (voice `update_company` keeps
  NIP and description — FR-015).
- [x] T007b [P] 009 field catalog: add the company registry fields to `src/lib/views/fields.ts` — `nip`, `regon`,
  `krs`, `legalName`, `legalForm`, `pkd`, `registeredAddress`, `description` (text), `vatStatus` (enum `active`,
  `exempt`, `not_registered`, `not_found`, labels from messages), `registrySources`, `registryCheckedAt` (date) — with
  pl/en labels; test in `src/lib/views/fields.test.ts` (each field present with its type and operators, `vatStatus`
  values, compiled filter binds values as params, `cf:` keys unaffected). Depends on T002 and 009 being merged.
- [x] T008 Company form (US1): `lookupNipAction` and the registry token in `saveCompanyAction`
  (`src/app/(app)/companies/actions.ts`), `lookupNip` in `LONG_ACTIONS`; `company-form.tsx`: NIP field, "Fetch from
  registries" with result preview, prefill of empty name/city/website, hidden token, description `Textarea`; strings
  pl/en (`companies.fields.nip`, `companies.registry.*`, `errors.nip_invalid`, `nip_taken`, `registry_*`).
  Tests: unit for the action guards (signed out, rate limit, invalid NIP → no lookup); e2e in T016 (US1 scenarios).

## Phase 3: Integrations (User Story 4)

- [x] T009 `src/lib/research/settings.ts` (GUS key save with login check, remove, status; `webSearch` read/save; audit
  events); Integrations "Company research" section (`page.tsx`, `actions.ts`, `research-settings.tsx`) reusing
  `ProviderKeyForm` (widened to take its save/remove actions) and the checkbox pattern of `retention-form.tsx`, with the
  ZDR notice and price; `saveGusKey` in `LONG_ACTIONS`; strings pl/en. Tests: db `research/settings.db.test.ts` (key
  stored as ciphertext with AAD `app_setting:gus_bir:key`, status without the key, `account_event` rows, default
  `webSearch` false); e2e in T016 (US4 scenarios).

## Phase 4: Website summary (User Stories 3 and 5)

- [x] T010 [P] `chatSearch` in `src/lib/ai/chat.ts` (request with the web search tool, no schema; annotations and
  cost; error mapping shared with `chatJson`); unit tests in `ai/chat.test.ts` (request body, annotations parsed,
  200-with-error, timeout, cost summed).
- [x] T011 [P] `src/lib/research/prompt.ts` (search messages, summary messages with `<source>` blocks, `summarySchema(ids)`),
  export `plain` from `src/lib/extraction/prompt.ts`; unit tests `research/prompt.test.ts` (no `<` or `>` from page
  text, only name + domain + excerpts sent, ids as enum, locale instruction).
- [x] T012 `src/lib/research/run.ts` (`sourcesFrom`, job), `RESEARCH_QUEUE` in `src/lib/queue.ts`, worker registration
  in `src/worker/index.ts` (log outcome and cost only); unit tests `research/run.test.ts` (`sourcesFrom`: off-domain,
  `evil-acme.pl` vs `acme.pl`, subdomain kept, non-http dropped, duplicates, cap 8, excerpt cut; invalid or unchanged
  NIP dropped); db tests (job writes only while `pending`; web off or key removed at job time → `failed` without a
  request; retryable error throws while `canRetry`).
- [x] T013 `src/lib/research/apply.ts` (`startResearch`, `confirmResearch`, `dismissResearch`, latest research for the
  page); db tests `research/research.db.test.ts` (one pending per company, older proposal dismissed, confirm writes
  description + sources + before/after + resolver, edited description kept, double confirm → `changed`, NIP clash rolls
  the whole confirm back, dismiss leaves the company unchanged).
- [x] T014 Company page (US2, US3, US5): `research-panel.tsx` (facts, check date, sources, description with links and
  "Confirmed by" and, for a description that came from web research, the FR-013 notice "From web search, outside zero
  data retention"), `research-actions.tsx` ("Research company" via `runLong`, pending state refreshing every 4 s for at
  most 3 minutes, proposal card with editable text, NIP checkbox, Confirm/Dismiss, ZDR notice, failure + Retry, "web
  research is off" link), actions `researchCompanyAction`, `confirmResearchAction`, `dismissResearchAction`
  (`researchCompany`, `confirmResearch` in `LONG_ACTIONS`); strings pl/en. Tests: unit for action guards; e2e in T016
  (US2, US3, US5 scenarios).

## Phase 5: Fakes, e2e, docs

- [x] T015 Fakes: registry routes (VAT list, KRS, GUS SOAP in MTOM) in `e2e/fake-ai/server.mjs`, matched **before** the
  provider key check at `:69-86` (which refuses keyless calls) and still logged in `/__log`; web search answers and
  research summaries (plan "Fake endpoints"); `VAT_API_URL`, `KRS_API_URL`, `GUS_API_URL` in `compose.dev.yaml`
  `local-env`; `company-research.spec.ts` in `SETTINGS_SPECS` and project `research` depending on `insights` in
  `e2e/playwright.config.ts`, giving the chain `voice-crm → live-voice → insights → research`.
- [x] T016 E2E `e2e/company-research.spec.ts` (serial; fake registry + fake LLM; asserts on `/__log` where noted):
  - US1: invalid NIP `1234567890` → field error and no `/vat` request; Fetch `725-123-45-61` → preview and prefill,
    save → company page shows NIP, VAT "Active", KRS, legal form, PKD, address, "Checked … · VAT list, KRS";
    a second company with the same NIP → `nip_taken` with a link; `1112223332` → "No registry knows this NIP" and the
    company can still be saved; Fetch A then change to NIP B and save → no registry facts.
  - US2: "Research company" refreshes facts; `1010000002` (VAT down) → message naming the VAT list, other facts kept;
    `1010000019` → daily-limit message, nothing overwritten; foundation `2020000033` → KRS answered from `S`.
  - US4: wrong GUS key refused; working key → "Connected" with last four, key absent from the HTML; sole trader
    `9510001115` with the key → PKD from GUS; web research checkbox shows the ZDR notice, saves, audit event exists.
  - US3: web research off → only registry requests, panel links to Integrations, no `openrouter:web_search` in
    `/__log`; on with `acme-fake.pl` → pending, then (no reload) the proposal with two acme-fake.pl links and the ZDR
    notice; edit and confirm → description, links (`rel` includes `noopener noreferrer nofollow`), "Confirmed by" and
    the ZDR notice on the confirmed description; a description typed in the form shows no notice and no links;
    the search request had `allowed_domains: ["acme-fake.pl"]` and `provider.zdr: true`; the summary request had no
    `tools`; dismiss on a second run leaves the description; `empty-fake.pl` → "nothing usable found".
  - US3 injection: `inject-fake.pl` → no `evil.example` link, no NIP offered, the summary prompt in `/__log` has the
    excerpt inside a `<source` block and no `</source><system>` from the page.
  - Sole trader (SR-010): company with NIP `9510001115` (no KRS) and website `acme-fake.pl` → the search and summary
    requests in `/__log` contain the domain but not "JAN TESTOWY" nor the company's display name; a legal entity
    (`7251234561`, KRS known) → its name is sent.
  - US5: website-only company `nip-fake.pl` → NIP 9510001115 offered with its page; confirm → registry facts appear;
    with that NIP already on another company → `nip_taken`, description confirmable without the NIP.
  - `e2e/a11y.spec.ts`: company page with the research panel and an open proposal; Integrations with the new section.
- [x] T017 [P] `AGENTS.md`: Layout (`src/lib/registry`, `src/lib/research`) and Conventions (registry hosts are fixed;
  test overrides only through `AI_TEST_HOST`; web research leaves ZDR and is off by default).
- [x] T018 Security gate (constitution II): differential review of the branch, Semgrep, security review against spec
  SR-001…SR-015 and AC-01…AC-09, `pnpm audit` (no new dependencies expected); no high or critical finding left open.
- [x] T019 Phone (390 px) and desktop check, light and dark: company form with Fetch and preview (Polish strings),
  research panel in each state (no NIP, facts, pending, proposal, failed, confirmed), Integrations section; touch
  targets ≥ 44 px, focus order, screen-reader names of the source links. Then full checks: `pnpm lint && pnpm typecheck
  && pnpm test && pnpm test:db && pnpm test:smoke && pnpm test:e2e` green.

## Dependencies

T001 → T010/T012 (request shape). T002 → T006, T007, T007b, T009, T012, T013. T003–T005 → T006 → T007 → T008. T010, T011 → T012 →
T013 → T014. T015 → T016. T019 last.
