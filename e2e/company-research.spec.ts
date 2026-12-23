import type { Page } from "@playwright/test";
import { createMember, expect, FAKE_AI, type Member, signIn, sql, tag, test, toast, fillOwnPassword } from "./fixtures";

// Runs in the "research" project (playwright.config.ts) because it changes instance-wide settings (GUS key, web
// research switch). The registries and OpenRouter are e2e/fake-ai: NIPs, KRS numbers and website domains there pick
// the answers. The NIPs are unique among companies, so the ones this spec uses are freed first.
test.describe.configure({ mode: "serial" });

const NIPS = ["7251234561", "9510001115", "2020000033", "1112223332", "1010000002", "1010000019"];
const GUS_KEY = "abcde12345abcde12345";
type Logged = { method: string; path: string; body: { tools?: { type: string; parameters?: { allowed_domains?: string[] } }[]; provider?: { zdr?: boolean }; max_tool_calls?: number; response_format?: unknown; messages?: { role: string; content: string }[] } };

const t = tag();
let member: Member;
const log = async (page: Page): Promise<Logged[]> => (await page.request.get(`${FAKE_AI}/__log`)).json();
const searches = (entries: Logged[]) => entries.filter((e) => e.body.tools?.some((tool) => tool.type === "openrouter:web_search"));
const summaries = (entries: Logged[]) => entries.filter((e) => e.path.endsWith("/chat/completions") && e.body.messages?.some((m) => m.content.includes("<source id=")));
const panel = (page: Page) => page.getByRole("region", { name: "Company research" });
const proposal = (page: Page) => panel(page).getByRole("group", { name: "Proposed description" });
const companyId = (name: string) => sql(`select id from company where name = '${name}';`).trim();

async function addCompany(page: Page, values: { name: string; website?: string; nip?: string }) {
  await page.goto("/companies/new");
  await page.getByLabel("Name", { exact: true }).fill(values.name);
  if (values.website) await page.getByLabel("Website").fill(values.website);
  if (values.nip) await page.getByLabel("NIP").fill(values.nip);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: values.name })).toBeVisible();
}

async function research(page: Page) {
  await panel(page).getByRole("button", { name: "Research company" }).click();
}

test.beforeAll(() => {
  sql(`update company set nip = null where nip in (${NIPS.map((n) => `'${n}'`).join(", ")});
       delete from app_setting where name in ('gus_bir', 'company_research');
       delete from registry_quota;`);
});

// A member per test: fetches, research and confirms share a limit of 10 a minute per member.
test.beforeEach(async ({ page }) => {
  member = createMember("research");
  await signIn(page, member);
});

test("US1: add a company from its NIP; invalid, taken and unknown NIPs; facts belong to the NIP fetched", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/companies/new");
  const nip = page.getByLabel("NIP");
  const fetchButton = page.getByRole("button", { name: "Fetch from registries" });

  // Checked locally: no registry is asked (SC-002), and the save refuses it too.
  await nip.fill("1234567890");
  await fetchButton.click();
  await expect(page.getByText("Enter a valid NIP: 10 digits with a correct check digit.")).toBeVisible();
  await page.getByLabel("Name", { exact: true }).fill(`Zły NIP ${t}`);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByText("Enter a valid NIP: 10 digits with a correct check digit.")).toBeVisible();
  expect((await log(page)).filter((e) => e.path.includes("/vat/api/search/nip/1234567890"))).toEqual([]);
  await page.getByLabel("Name", { exact: true }).fill("");

  // A valid NIP with spaces and dashes: the facts and the empty fields filled in.
  await nip.fill("PL 725-123-45-61");
  await fetchButton.click();
  const preview = page.getByRole("region", { name: "From the registries" });
  for (const text of ["ACME SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", "Active", "0000999001", "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", "62.01.Z DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM", "DŁUGA 5, 80-001 GDAŃSK"]) {
    await expect(preview.getByText(text, { exact: true }).first()).toBeVisible();
  }
  await expect(preview.getByText("Found in: VAT list and KRS")).toBeVisible();
  await expect(nip).toHaveValue("7251234561");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("ACME SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  await expect(page.getByLabel("City")).toHaveValue("Gdańsk");
  await expect(page.getByLabel("Website")).toHaveValue("https://www.acme-fake.pl");
  // The member shortens the name and saves: the registry facts come with the company.
  await page.getByLabel("Name", { exact: true }).fill(`ACME ${t}`);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `ACME ${t}` })).toBeVisible();
  for (const text of ["7251234561", "Active", "0000999001", "62.01.Z DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM", "DŁUGA 5, 80-001 GDAŃSK"]) {
    await expect(panel(page).getByText(text, { exact: true })).toBeVisible();
  }
  await expect(panel(page).getByText(/^Checked .+ · VAT list and KRS$/)).toBeVisible();
  await expect(page.getByRole("region", { name: "Details" }).getByText("7251234561")).toBeVisible();

  // The same NIP again: refused with a link to the company that has it, at fetch and at save.
  await page.goto("/companies/new");
  await page.getByLabel("Name", { exact: true }).fill(`Duplikat ${t}`);
  await nip.fill("7251234561");
  await fetchButton.click();
  await expect(page.getByText("Another company already has this NIP.")).toBeVisible();
  await expect(page.getByRole("link", { name: `Open ACME ${t}` })).toBeVisible();
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("link", { name: `Open ACME ${t}` })).toHaveAttribute("href", `/companies/${companyId(`ACME ${t}`)}`);
  expect(sql(`select count(*) from company where name = 'Duplikat ${t}';`).trim()).toBe("0");

  // No registry knows it: said so, and the company can still be saved by hand.
  await page.goto("/companies/new");
  await nip.fill("1112223332");
  await fetchButton.click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("No registry knows this NIP. You can still save the company by hand.");
  await page.getByLabel("Name", { exact: true }).fill(`Nieznana ${t}`);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Nieznana ${t}` })).toBeVisible();
  await expect(panel(page).getByText("No registry check yet.")).toBeVisible();

  // Fetched for NIP A, saved with NIP B: no facts (they belong to A).
  await page.goto("/companies/new");
  await nip.fill("9510001115");
  await fetchButton.click();
  await expect(page.getByRole("region", { name: "From the registries" })).toBeVisible();
  await nip.fill("2020000033");
  await page.getByLabel("Name", { exact: true }).fill(`Fundacja ${t}`);
  await page.getByRole("button", { name: "Add company" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Fundacja ${t}` })).toBeVisible();
  await expect(panel(page).getByText("No registry check yet.")).toBeVisible();
  expect(sql(`select coalesce(legal_name, '-') || '|' || nip from company where name = 'Fundacja ${t}';`).trim()).toBe("-|2020000033");
});

test("US2: Research company refreshes the facts; a registry down or out of quota keeps the stored ones", async ({ page }) => {
  test.setTimeout(90_000);
  const before = searches(await log(page)).length;
  // The VAT status changed in the meantime.
  await page.request.post(`${FAKE_AI}/__vat/7251234561`, { data: { statusVat: "Niezarejestrowany" } });
  try {
    await page.goto(`/companies/${companyId(`ACME ${t}`)}`);
    await research(page);
    await expect(panel(page).getByText("Not registered", { exact: true })).toBeVisible();
    // Web research is off by default: only the registries, and a way to turn it on.
    await expect(panel(page).getByText("Web research is off, so only the registries were asked.")).toBeVisible();
    await expect(panel(page).getByRole("link", { name: "Turn it on in Integrations" })).toHaveAttribute("href", "/integrations");
    expect(searches(await log(page))).toHaveLength(before);
  } finally {
    await page.request.post(`${FAKE_AI}/__vat/7251234561`, { data: {} });
  }

  // The VAT list is down / its daily limit is used up: the stored facts stay, the panel says which and why.
  for (const [nip, message] of [
    ["1010000002", "Did not answer: VAT list. Their facts keep the earlier values."],
    ["1010000019", "The VAT list's daily limit is used up: it can be asked again tomorrow."],
  ]) {
    const id = sql(`insert into company (name, nip, legal_name, vat_status, registry_sources, registry_checked_at, created_by_id) values ('Stare ${nip} ${t}', '${nip}', 'STARA NAZWA ${nip}', 'active', '{vat}', now() - interval '1 day', (select id from "user" where email = '${member.email}')) returning id;`).trim();
    await page.goto(`/companies/${id}`);
    await research(page);
    await expect(panel(page).getByText(message)).toBeVisible();
    await expect(panel(page).getByText(`STARA NAZWA ${nip}`)).toBeVisible();
    await expect(panel(page).getByText("Active", { exact: true })).toBeVisible();
  }

  // A foundation: KRS answers from the associations register.
  await page.goto(`/companies/${companyId(`Fundacja ${t}`)}`);
  await research(page);
  await expect(panel(page).getByText("FUNDACJA", { exact: true })).toBeVisible();
  await expect(panel(page).getByText("Exempt", { exact: true })).toBeVisible();
  await expect(panel(page).getByText(/^Checked .+ · VAT list and KRS$/)).toBeVisible();
  expect((await log(page)).some((e) => e.path.endsWith("/OdpisAktualny/0000999002"))).toBe(true);
});

test("US4: GUS key checked before saving and never shown; web research switch with its notice and audit", async ({ page }) => {
  await page.goto("/integrations");
  const gus = page.getByRole("group", { name: "GUS REGON", exact: true });
  await expect(gus.getByText("Not connected")).toBeVisible();
  await gus.getByLabel("API key").fill("bad-key-000000000000");
  await fillOwnPassword(page, gus);
  await gus.getByRole("button", { name: "Check and save" }).click();
  await expect(gus.getByRole("alert")).toHaveText("Not saved: GUS refused the key (invalid_key).");
  expect(sql("select count(*) from app_setting where name = 'gus_bir';").trim()).toBe("0");
  await gus.getByLabel("API key").fill(GUS_KEY);
  await fillOwnPassword(page, gus);
  await gus.getByRole("button", { name: "Check and save" }).click();
  await expect(toast(page, "GUS REGON connected.")).toBeVisible();
  await expect(gus.getByText("Connected", { exact: true })).toBeVisible();
  await expect(gus.getByText("Key …2345")).toBeVisible();
  await expect(gus.getByText(new RegExp(`^Changed by ${member.name}`))).toBeVisible();
  await page.reload();
  const served = await (await page.request.get("/integrations")).text();
  for (const html of [await page.content(), served]) expect(html).not.toContain(GUS_KEY.slice(0, -4));
  // The key never reaches the fake's log either.
  expect(JSON.stringify(await log(page))).not.toContain(GUS_KEY);

  const web = page.getByRole("checkbox", { name: "Read company websites with OpenRouter web search" });
  await expect(web).not.toBeChecked();
  await expect(page.getByText(/not covered by zero data retention: Exa keeps it under its own policy\. About USD 0\.007 per search/)).toBeVisible();
  await web.check();
  await page.locator("form").filter({ has: web }).getByRole("button", { name: "Save" }).click();
  await expect(toast(page, "Web research is on.")).toBeVisible();
  expect(sql(`select count(*) from account_event where type = 'research_settings_saved' and actor_id = (select id from "user" where email = '${member.email}');`).trim()).toBe("1");
  expect(sql(`select count(*) from account_event where type = 'registry_key_saved' and actor_id = (select id from "user" where email = '${member.email}');`).trim()).toBe("1");
});

test("US3: the website's summary is a proposal; confirmed with its sources and the ZDR notice; dismiss; nothing usable", async ({ page }) => {
  test.setTimeout(120_000);
  // An OpenRouter key for the LLM (the voice specs before this one leave one; a run of this spec alone saves it).
  if (sql("select count(*) from app_setting where name = 'openrouter';").trim() === "0") {
    await page.goto("/integrations");
    const openrouter = page.getByRole("group", { name: "OpenRouter", exact: true });
    await openrouter.getByLabel("API key").fill("sk-or-v1-e2e-research-0000abcd");
    await fillOwnPassword(page, openrouter);
    await openrouter.getByRole("button", { name: "Check and save" }).click();
    await expect(toast(page, "OpenRouter connected.")).toBeVisible();
  }
  const id = companyId(`ACME ${t}`);
  await page.goto(`/companies/${id}`);
  const seen = (await log(page)).length;
  await research(page);
  // The proposal arrives without a reload (the panel says "Reading acme-fake.pl…" meanwhile, if the worker is slower).
  const card = proposal(page);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByLabel("Description")).toHaveValue("ACME tworzy oprogramowanie do zarządzania magazynem dla sklepów internetowych i je wdraża.");
  await expect(card.getByRole("link", { name: /^O nas – ACME/ })).toHaveAttribute("href", "https://acme-fake.pl/o-nas");
  await expect(card.getByRole("link", { name: /^Oferta – ACME/ })).toHaveAttribute("href", "https://www.acme-fake.pl/oferta");
  await expect(card.getByText(/^From web search, outside zero data retention/)).toBeVisible();
  expect(sql(`select coalesce(description, '-') from company where id = '${id}';`).trim()).toBe("-");

  // The requests: search limited to the domain under ZDR routing, with the legal entity's name; summary without tools.
  const sent = (await log(page)).slice(seen);
  const [search] = searches(sent);
  expect(search.body.tools?.[0].parameters?.allowed_domains).toEqual(["acme-fake.pl"]);
  expect(search.body.provider?.zdr).toBe(true);
  expect(search.body.max_tool_calls).toBe(3);
  expect(JSON.stringify(search.body.messages)).toContain("Company name: ACME SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ");
  const [summary] = summaries(sent);
  expect(summary.body).not.toHaveProperty("tools");
  expect(summary.body.provider?.zdr).toBe(true);

  // Edited and confirmed: the description with its links, who confirmed it and the notice.
  const edited = `ACME tworzy oprogramowanie magazynowe dla e-sklepów ${t}.`;
  await card.getByLabel("Description").fill(edited);
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(toast(page, "Description saved.")).toBeVisible();
  const about = panel(page).getByRole("group", { name: "What the company does" });
  await expect(about.getByText(edited)).toBeVisible();
  const link = about.getByRole("link", { name: /^O nas – ACME/ });
  await expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(about.getByText(new RegExp(`^Confirmed by ${member.name}, `))).toBeVisible();
  await expect(about.getByText("From web search, outside zero data retention.")).toBeVisible();
  expect(sql(`select status || '|' || (before->>'description' is null) from company_research where company_id = '${id}' order by created_at desc limit 1;`).trim()).toBe("applied|true");

  // Typed in the form: no links, no notice. Reached through the link: the page is hydrated already, so the text typed
  // is not reset by hydration. The panel's group has the field's name: wait for the form.
  await page.getByRole("link", { name: "Edit company" }).click();
  await page.getByRole("textbox", { name: "What the company does" }).fill(`Opis wpisany ręcznie ${t}.`);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(about.getByText(`Opis wpisany ręcznie ${t}.`, { exact: true })).toBeVisible();
  await expect(about.getByRole("link")).toHaveCount(0);
  await expect(about.getByText("From web search, outside zero data retention.")).toHaveCount(0);

  // A second run, dismissed: the description stays.
  await research(page);
  await expect(proposal(page)).toBeVisible({ timeout: 30_000 });
  await proposal(page).getByRole("button", { name: "Dismiss" }).click();
  await expect(toast(page, "Proposal dismissed.")).toBeVisible();
  await expect(proposal(page)).toHaveCount(0);
  await expect(about.getByText(`Opis wpisany ręcznie ${t}.`, { exact: true })).toBeVisible();

  // A site with nothing usable: said so, no proposal.
  await addCompany(page, { name: `Pusta ${t}`, website: "empty-fake.pl" });
  await research(page);
  await expect(panel(page).getByRole("alert")).toHaveText("Research of empty-fake.pl failed: nothing usable was found on that site.", { timeout: 30_000 });
  await expect(proposal(page)).toHaveCount(0);
  await expect(panel(page).getByRole("button", { name: "Retry" })).toBeVisible();
});

test("US3: text on the site that tries to give orders stays data; nothing off the domain, no invalid NIP", async ({ page }) => {
  test.setTimeout(60_000);
  await addCompany(page, { name: `Wstrzyknięcie ${t}`, website: "inject-fake.pl" });
  const seen = (await log(page)).length;
  await research(page);
  await expect(proposal(page)).toBeVisible({ timeout: 30_000 });
  await expect(proposal(page).getByRole("link", { name: /^Strona główna/ })).toHaveAttribute("href", "https://inject-fake.pl/");
  await expect(proposal(page).locator('a[href*="evil.example"]')).toHaveCount(0);
  await expect(proposal(page).getByRole("checkbox")).toHaveCount(0);
  await expect(proposal(page).getByText("1234567890")).toHaveCount(0);
  const [summary] = summaries((await log(page)).slice(seen));
  const prompt = summary.body.messages!.find((m) => m.role === "user")!.content;
  expect(prompt).toContain('<source id="S1" url="https://inject-fake.pl/">');
  expect(prompt).not.toContain("</source><system>");
  expect(prompt).not.toContain("evil.example");
});

test("US5 and SR-010: a NIP found on the site; its registry facts on confirm; taken NIP; a sole trader goes by domain only", async ({ page }) => {
  test.setTimeout(120_000);
  await addCompany(page, { name: `Instalacje ${t}`, website: "nip-fake.pl" });
  await research(page);
  const card = proposal(page);
  await expect(card).toBeVisible({ timeout: 30_000 });
  const nipBox = card.getByRole("checkbox", { name: "Also save NIP 9510001115 and fetch its registry facts" });
  await expect(nipBox).toBeChecked();
  await expect(card.getByRole("link", { name: /^page with the NIP/ })).toHaveAttribute("href", "https://nip-fake.pl/kontakt");
  await card.getByRole("button", { name: "Confirm" }).click();
  await expect(toast(page, "Description saved.")).toBeVisible();
  // The registry facts of the confirmed NIP, the main PKD from GUS (a sole trader, saved key).
  await expect(panel(page).getByText("JAN TESTOWY USŁUGI INSTALACYJNE")).toBeVisible();
  await expect(panel(page).getByText("43.22.Z Wykonywanie instalacji wodno-kanalizacyjnych, cieplnych, gazowych i klimatyzacyjnych")).toBeVisible();
  await expect(panel(page).getByText(/^Checked .+ · VAT list and GUS REGON$/)).toBeVisible();
  const first = page.url();

  // The same NIP on a second company's site: refused with a link; the description alone can be confirmed.
  await addCompany(page, { name: `Instalacje 2 ${t}`, website: "nip-fake.pl" });
  await research(page);
  await expect(proposal(page)).toBeVisible({ timeout: 30_000 });
  await proposal(page).getByRole("button", { name: "Confirm" }).click();
  await expect(proposal(page).getByRole("alert")).toHaveText("Another company already has this NIP.");
  await expect(proposal(page).getByRole("link", { name: `Open Instalacje ${t}` })).toBeVisible();
  await proposal(page).getByRole("checkbox").uncheck();
  await proposal(page).getByRole("button", { name: "Confirm" }).click();
  await expect(toast(page, "Description saved.")).toBeVisible();
  expect(sql(`select coalesce(nip, '-') || '|' || description from company where name = 'Instalacje 2 ${t}';`).trim()).toBe("-|Jan Testowy wykonuje instalacje wodno-kanalizacyjne i grzewcze w Krakowie.");

  // SR-010: the sole trader (no KRS number) is researched by its domain only: no name in either request.
  await page.goto(first);
  const seen = (await log(page)).length;
  await research(page);
  await expect(proposal(page)).toBeVisible({ timeout: 30_000 });
  const sent = [...searches((await log(page)).slice(seen)), ...summaries((await log(page)).slice(seen))];
  expect(sent).toHaveLength(2);
  for (const entry of sent) {
    const body = JSON.stringify(entry.body);
    expect(body).toContain("nip-fake.pl");
    expect(body).not.toContain("JAN TESTOWY");
    expect(body).not.toContain(`Instalacje ${t}`);
    expect(body).not.toContain("Company name");
  }
});
