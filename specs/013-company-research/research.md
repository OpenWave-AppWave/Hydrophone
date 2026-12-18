# Research: company research from NIP or website (2026-12-18)

Starts from the ResearchSalesAI brief (agent://ResearchSalesAI, part B) and checks it against primary sources the same
day. Where this file and the brief disagree, this file wins (the VAT list host date, the web part, see §4 and §7).
Live calls made for this research: VAT list search for two public NIPs, KRS current extract for two public KRS numbers
(no key needed, one request each). No AI or GUS production calls were made.

## 1. MF VAT list ("Biała lista")

- **Host moved.** MF (gov.pl, page version 31, 05.11.2026): since 15.10.2026 `https://wl-api.mf.gov.pl` redirects to
  `https://wykazpodatnikowvat.mf.gov.pl/api`; the old address was served until 1.12.2026. On 11.12.2026 MF announced
  that the old addresses (`wl-api`, `wl-test`, `plikplaski`) are being switched off.
  Sources: https://www.gov.pl/web/kas/api-wykazu-podatnikow-vat ,
  https://podatki.gov.pl/aktualnosci/wygaszanie-starych-adresow-wykazu-podatnikow-vat-111226
  Checked 2026-12-18: `wl-api.mf.gov.pl` no longer resolves in DNS; the new host answers. (The brief's secondary source
  said "moved on 1 Dec"; the primary source says redirected 15 Oct, old host served until 1 Dec.)
- **Addresses** (valid from 15.10.2026): production `https://wykazpodatnikowvat.mf.gov.pl/api/`, test
  `https://wykazpodatnikowvat-test.mf.gov.pl/api/`; status-only API WL2 at `/api2`.
- **Endpoint** (Swagger v1.6.2, 05.11.2026, `servers: /`): `GET /api/search/nip/{nip}?date=YYYY-MM-DD` (date required).
  Full URL: `https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/5260250274?date=2026-12-18`.
  Source: https://www.gov.pl/attachment/a4ef85db-b8ae-47b0-becf-ca18673c8826 (SwaggerAPI_v1_6_2)
- **Answer** (live, abbreviated):
  ```json
  { "result": { "subject": { "name": "FUNDACJA WIELKA ORKIESTRA ŚWIĄTECZNEJ POMOCY", "nip": "5213003700",
      "statusVat": "Zwolniony", "regon": "010168068", "pesel": null, "krs": "0000030897",
      "residenceAddress": "DOMINIKAŃSKA 19C, 02-738 WARSZAWA", "workingAddress": null,
      "representatives": [], "authorizedClerks": [], "partners": [], "registrationLegalDate": "2004-04-19",
      "removalDate": null, "accountNumbers": ["…"], "hasVirtualAccounts": true },
    "requestDateTime": "18-12-2026 07:22:45", "requestId": "WvAtJ-99i0lkl" } }
  ```
  `statusVat` enum: `Czynny`, `Zwolniony`, `Niezarejestrowany`. `subject` is null when the NIP is not in the list.
  `residenceAddress` is the seat (legal entities), `workingAddress` the place of business (natural persons).
  We keep: name, statusVat, regon, krs, address, requestId. We drop: accountNumbers, pesel, representatives,
  authorizedClerks, partners (personal data we do not need; spec SR-004).
- **Errors**: `400 {"message":"Nieprawidłowy NIP.","code":"WL-115"}` (live). Error codes list:
  https://www.gov.pl/attachment/0e0722a4-6313-4259-9c6c-6a4b13a79800 (KOD_Bledu_API_v1_6_2.xls). The list includes
  "Limit zapytań dla tego adresu IP został na dziś wyczerpany" and "Trwa aktualizacja bazy danych. Spróbuj ponownie
  później"; the code-to-message pairing could not be read reliably from the extracted text, so T001 reads it from the
  sheet. Map: `WL-115` (and other 400 NIP codes) → `nip_invalid`; the limit code, HTTP 429 or a message matching
  `/limit/i` → `registry_limit`; 5xx, timeout, "aktualizacja" → `registry_unavailable`.
- **T001 (2026-12-18, read from the sheet)**: `WL-191` "Limit żądań dla tego adresu IP został na dziś wyczerpany.",
  HTTP **429**. NIP codes `WL-112`–`WL-115` (400). `WL-195` "Zaktualizowaliśmy bazę danych…" and `WL-196` "Trwa
  aktualizacja bazy danych…" are 400s that mean "try again" → `registry_unavailable`; `WL-100`, `WL-197` are 500.
- **Limits** (MF page): `search` 100 requests a day (up to 30 entities each); `check` 5,000; WL2 50,000. Over a limit
  access may be blocked until 0:00, including the MF website search. Spec SR-012 caps us at 90 per Warsaw day, counted in Postgres.
  WL2 returns only the VAT status, so `search` is the right call for research.
- **Test data**: https://www.gov.pl/attachment/0daec8b8-5ff3-4e92-852d-b7a49fd80bff (DaneTestowe-API_v1_6_2).

## 2. KRS open API (Ministry of Justice)

- `GET https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/{krs}?rejestr={P|S}&format=json` (current extract);
  `P` entrepreneurs, `S` associations and foundations; 200 / 404 not found / 5xx. No key.
  Source: https://prs.ms.gov.pl/krs/openApi (legal basis stated there: art. 4b(2) KRS act with art. 24(1) of the open
  data act of 11.08.2021).
- Live 2026-12-18: KRS `0000030897` (a foundation) → 404 in `P`, 200 in `S`; KRS `0000028860` (a joint-stock company)
  → 200 in `P`, about 63 KB, 0.17 s.
- Paths we read:
  - `odpis.dane.dzial1.danePodmiotu.formaPrawna` ("SPÓŁKA AKCYJNA", "FUNDACJA") → `legal_form`;
  - `odpis.dane.dzial1.danePodmiotu.nazwa` → `legal_name` when the VAT list had none;
  - `odpis.dane.dzial1.siedzibaIAdres.adres` {ulica, nrDomu, nrLokalu, kodPocztowy, miejscowosc} → `registered_address`;
  - `odpis.dane.dzial1.siedzibaIAdres.adresStronyInternetowej` ("WWW.ORLEN.PL") → website when empty;
  - `odpis.dane.dzial3.przedmiotDzialalnosci.przedmiotPrzewazajacejDzialalnosci[0]` {opis, kodDzial, kodKlasa,
    kodPodklasa} → `pkd` "19.20.Z Wytwarzanie i przetwarzanie…" (null for foundations).
- Board members' names and PESEL are masked (`"O*****"`, `"5**********"`); we do not read section 2 at all.

## 3. GUS REGON BIR 1.2 (optional key)

- Free; production key by e-mail to `regon_bir@stat.gov.pl` with the organisation's details and, where relevant, the
  server IP addresses. Versions 1.1 (May 2019) and 1.2 (December 2024, PKD 2025). Limits by time of day, e.g.
  08:00–16:59 at most 3/s, 120/min, 6,000/h; exceeding them is not an immediate block.
  Source: https://api.stat.gov.pl/Home/RegonApi
- Technical manual (BIR 1.2, documentation v1.4 zip:
  https://api.stat.gov.pl/Content/files/regon/GUS-Regon-UslugaBIRver1.2-dokumentacjaVer1.4.zip):
  - SOAP 1.2 with MTOM answers; production `https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc`,
    test `https://wyszukiwarkaregontest.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc`, public test key `abcde12345abcde12345`.
  - Actions (namespace `http://CIS/BIR/PUBL/2014/07/IUslugaBIRzewnPubl/`): `Zaloguj(pKluczUzytkownika)` → session id
    (empty for a wrong key), sent afterwards in the HTTP header `sid`; `DaneSzukajPodmioty(pParametryWyszukiwania{Nip})`
    → escaped XML with `Regon`, `Nazwa`, address parts, `Typ` (P legal entity, F natural person, LP/LF local units),
    `SilosID`; `DanePobierzPelnyRaport(pRegon, pNazwaRaportu)`; `Wyloguj(pIdentyfikatorSesji)`;
    `GetValue(pNazwaParametru)` (e.g. `KomunikatKod` 4 = not found, 7 = no session).
  - Report names 1.2: `BIR12OsPrawna`, `BIR12OsPrawnaPkd` (`praw_pkdKod`, `praw_pkdNazwa`, `praw_pkdPrzewazajace`,
    `praw_pkdWersja`), `BIR12OsFizycznaDzialalnoscCeidg`, `BIR12OsFizycznaPkd` (`fiz_pkd…`, `fiz_pkdWersja`).
  - The session id is bound to the server instance behind GUS's load balancer: log in and query from the same process.
- Answers are SOAP envelopes inside a multipart MTOM body: take the text between `<s:Envelope` and `</s:Envelope>`,
  read the `…Result` element, unescape it and read flat `<dane>` elements. Flat XML: a small regex reader with entity
  decoding is enough (no XML package; plan "Packages").

## 4. OpenRouter web search (`openrouter:web_search` server tool)

- The `web` plugin and the `:online` suffix are deprecated; use the server tool in `tools`:
  `{ "type": "openrouter:web_search", "parameters": { … } }`. It "works with both the Chat Completions and Responses
  APIs via the `tools` array". Server tools are **beta** ("API and behavior may change").
  Sources: https://openrouter.ai/docs/guides/features/server-tools/web-search ,
  https://openrouter.ai/docs/guides/features/server-tools , https://openrouter.ai/docs/api_reference/responses/web-search
- The model decides whether and how often to search; OpenRouter runs the search. Parameters we use: `engine: "exa"`
  (predictable price, checks a key's spend limit before each paid search), `allowed_domains: [domain]`,
  `max_results: 5`, `max_total_results: 10`. Top-level `max_tool_calls` (default and maximum 30) bounds the server-tool
  steps; we send 3. `max_uses` is forwarded only to Anthropic native search, so it is not relied on.
- **Price** (2026-12-18): Exa `auto`/`fast`/`instant` USD 0.007 per search, up to 10 results, then 0.001 per extra
  result; plus normal token cost for the excerpts. Exa returns "highlights", typically 2,000–4,000 characters per result.
- **Results**: `message.annotations[]` of `{ type: "url_citation", url_citation: { url, title, content, start_index,
  end_index } }` ("standardized for all models"); `usage.server_tool_use_details.web_search_requests`; search cost is
  part of `usage.cost`. Source: https://openrouter.ai/docs/guides/features/plugins/web-search (Parsing web search results)
- **Privacy**: "Model-provider ZDR enforcement and IRR apply to the inference request. A tool backend is covered only
  where the table below states it." For Web Search: "Firecrawl is rejected when ZDR is enforced. Exa, Parallel,
  Perplexity, and provider-native search apply their own retention policies." So with `provider.zdr: true` the model
  endpoint is ZDR, the search query (company name, domain) goes to Exa under Exa's policy. Exa offers ZDR only per
  Exa enterprise team (https://exa.ai/docs/admin/security/zero-data-retention), which we cannot switch on through
  OpenRouter [inference]. This is the notice the spec requires (FR-012, FR-013).
- **Not documented**: combining `tools` (server tool) with `response_format: json_schema` in one Chat Completions
  request, and whether `require_parameters: true` counts `tools` (it narrows routing to endpoints with tool calling).
  Hence the two-step design (§7) and plan task T001, which confirms the request and answer shapes with one real call.
- **T001 (2026-12-18, one live Chat Completions call, owner's key)**: `google/gemini-3.8-flash` (the default LLM)
  **accepted** `tools: [openrouter:web_search {engine: exa, allowed_domains: [comarch.pl], max_results 5,
  max_total_results 10}]` with `max_tool_calls: 3`, `max_tokens: 2000` and `provider: {zdr: true, require_parameters:
  true}`; routed to Google. Answer: `choices[0].message.annotations[]` of `{ type: "url_citation", url_citation: { url,
  title, start_index, end_index, content, uncited } }` — 5 annotations, all on the allowed domain or its subdomains
  (`sklep.comarch.pl`), `content` 1.6–5.2 k characters, `uncited: true` with indexes 0 when the prose does not cite them
  (we keep cited and uncited alike: the prose is discarded). `usage.cost` 0.0118 (includes the search),
  `usage.server_tool_use_details.web_search_requests` 1. Spec Assumptions unchanged.
- `openrouter:web_fetch` (fetch a given URL) exists as another server tool; not used (owner chose web search).

## 5. NIP check digit

Ten digits; weights 6, 5, 7, 2, 3, 4, 5, 6, 7 for digits 1–9; sum mod 11 must equal digit 10; a remainder of 10 is never
valid. Source: https://pl.wikipedia.org/wiki/Numer_identyfikacji_podatkowej . Checked: `5260250274` (MF) and
`5213003700` valid, `1234567890` invalid (MF answers WL-115 for it). Test NIPs for the fake registry (valid check digit,
not real companies we know of): `7251234561`, `9510001115`, `1112223332`, `1010000002`, `1010000019`, `2020000033`.

## 6. Personal data

The registers are public and reusable (open data act, cited by MS). A sole trader's name and address are personal data
(GDPR art. 4(1)); collecting them from a public source triggers the information duty of art. 14 (data not obtained from
the data subject), as the brief notes: https://eur-lex.europa.eu/eli/reg/2016/679/oj (art. 14). Spec open question 6.

## 7. Decisions

1. Registry chain as the owner decided: checksum → VAT list (no key) → GUS if a key is saved → KRS by number (`P`, then
   `S` on 404). The VAT list `requestId` is stored as proof of the check.
2. Registry calls run in the web process inside a long action (`runLong`, seconds); the web part runs in the worker
   (tens of seconds, retryable), as the constitution asks for slow work.
3. Website knowledge: OpenRouter web search (owner, overriding the brief's own-fetch recommendation). Consequence: we
   never connect to member-supplied hosts, so no SSRF surface; net-guard is used only to validate the domain string.
4. Two requests instead of one: (a) search request with the tool, no schema; we keep only the citations' URLs and
   excerpts, filtered to the company's domain; the model's prose is discarded; (b) the summary request through
   `chatJson` (strict schema, ZDR, **no tools**) over the excerpts as delimited data. This isolates injected text from
   any tool, works without relying on the undocumented tools + `response_format` combination, and reuses 006's
   validation and correction round.
5. The summary is a proposal stored in its own `company_research` row, confirmed in a small card (one text, optional
   NIP), not through 006's `voice_proposal`, which is tied to voice notes (plan, Complexity tracking).
6. No new packages.
