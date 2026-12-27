import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import en from "../messages/en.json" with { type: "json" };
import { createMember, expect, fillOwnPassword, choose, hitHeight, signIn, sql, tag, test, toast, wcagViolations } from "./fixtures";

const t = en.integrations.ocean;
const named = (text: string, name = "MailOcean") => text.replaceAll("{name}", name);
const fake = async (path: string, body?: object) => (await fetch(`http://127.0.0.1:3006/__ocean/${path}`, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined)).json();

// 017 (US1)
test("two Ocean apps connect with a code from either side, talk and disconnect", async ({ page }) => {
  const member = createMember("ocean");
  sql("delete from external_ref; delete from app_connection; delete from connection_code");
  await signIn(page, member);
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "MailOcean", exact: true });
  await expect(app.getByText(t.off)).toBeVisible();

  // The code made here, pasted in the other app.
  await fillOwnPassword(page, app);
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  await expect(app.getByRole("alert")).toHaveText(t.errors.invalid_address);
  await app.getByLabel(named(t.theirAddress)).fill("http://fake-ai:3006");
  await fillOwnPassword(page, app);
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  await expect(app.getByRole("textbox", { name: named(t.addressNamed) })).toHaveValue("http://web:3000");
  const code = await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue();
  expect(await fake("join", { app: "adtsunami", code })).toEqual({ status: 403, error: "wrong_app" });
  expect(await fake("join", { app: "mailocean", code })).toEqual({ status: 403, error: "code_invalid" });
  await fillOwnPassword(page, app);
  await app.getByRole("button", { name: `${t.makeAgain}: MailOcean` }).click();
  await expect(app.getByRole("textbox", { name: named(t.codeNamed) })).not.toHaveValue(code);
  expect(await fake("join", { app: "mailocean", code: await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue() })).toEqual({ status: 200, error: null });
  await page.reload();
  await expect(app.getByText(t.connected, { exact: true })).toBeVisible();
  await app.getByRole("button", { name: named(t.testNamed) }).click();
  await expect(page.getByText(named(t.tested)).first()).toBeVisible();

  // The other app disconnects.
  expect(await fake("emit", { type: "connection.closed", data: {} })).toEqual({ status: 200, body: { status: "applied", result: {} } });
  await page.reload();
  await expect(app.getByText(t.off)).toBeVisible();

  // A code from the other app, pasted here.
  const { address } = await fake("expect", { app: "mailocean", code: "ocp_from_the_other_app" });
  const connect = async (at: string, given: string) => {
    await app.getByLabel(named(t.theirAddress)).fill(at);
    await app.getByRole("form").getByLabel(t.theirCode, { exact: true }).fill(given);
    await fillOwnPassword(page, app);
    await app.getByRole("button", { name: named(t.connectNamed) }).click();
  };
  await connect("https://10.0.0.1", "ocp_x");
  await expect(app.getByRole("alert")).toHaveText(t.errors.address_not_allowed);
  await connect(address, "ocp_wrong");
  await expect(app.getByRole("alert")).toHaveText(t.errors.code_invalid);
  await connect(address, "ocp_from_the_other_app");
  await expect(page.getByText(named(t.connectedNow)).first()).toBeVisible();
  await expect(app.getByText(address)).toBeVisible();

  await app.getByRole("button", { name: named(t.disconnectNamed) }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: t.disconnect }).click();
  await expect(page.getByText(named(t.disconnected)).first()).toBeVisible();
  await expect(app.getByText(t.off)).toBeVisible();
  expect((await fake("events")).at(-1)).toMatchObject({ type: "connection.closed", origin: "hydrophone", data: {} });

  await page.goto("/team");
  await expect(page.getByRole("row").filter({ hasText: "Ocean app connected" }).first()).toBeVisible();
});

// 017 (US2): what the other app sends is a person, a deal and an entry at once.
test("a lead sent by MailOcean opens as a person with a deal and the reply", async ({ page }) => {
  const n = tag();
  sql("delete from external_ref; delete from app_connection; delete from connection_code");
  await signIn(page, createMember("oceanlead"));
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "MailOcean", exact: true });
  await app.getByLabel(named(t.theirAddress)).fill("http://fake-ai:3006");
  await fillOwnPassword(page, app);
  await app.getByRole("button", { name: `${t.make}: MailOcean` }).click();
  expect(await fake("join", { app: "mailocean", code: await app.getByRole("textbox", { name: named(t.codeNamed) }).inputValue() })).toEqual({ status: 200, error: null });

  const { body: options } = await fake("emit", { type: "options.get", data: { kind: "deals" } });
  const pipeline = options.result.pipelines.find((p: { name: string }) => p.name === "Sprzedaż");
  const lead = {
    ref: { type: "contact", id: `contact-${n}` },
    url: `http://fake-ai:3006/contacts/${n}`,
    person: { name: `Łucja Wysłana${n}`, email: `lucja.${n}@klient.example`, phone: null, company: "Ogrody Żółć", title: null },
    target: { pipelineId: pipeline.id, stageId: pipeline.stages[0].id, ownerId: null },
    deal: { title: `Odpowiedź: Łucja Wysłana${n}`, amountMinor: 120000, currency: "PLN" },
    attribution: null,
    answers: [],
    email: { id: `reply-${n}`, subject: "Re: oferta", from: `lucja.${n}@klient.example`, receivedAt: "2026-12-20T10:00:00Z", body: `Proszę o ofertę ${n}`, truncated: false, verified: true },
  };
  const { status, body } = await fake("emit", { type: "record.send", data: lead, actor: { name: "Anna Testowa", email: "anna@firma.example" } });
  expect([status, body.status, body.result.created]).toEqual([200, "applied", { person: true, deal: true }]);
  expect((await fake("emit", { type: "record.send", data: lead, actor: null })).body.result).toMatchObject({ deal: { id: body.result.deal.id }, created: { person: false, deal: false } });

  await page.goto(new URL(body.result.deal.url).pathname);
  await expect(page.getByRole("heading", { level: 1, name: lead.deal.title })).toBeVisible();
  const timeline = page.getByRole("region", { name: "Timeline" });
  await expect(timeline.getByRole("listitem").filter({ hasText: "Re: oferta" })).toHaveCount(1);
  for (const text of [`Proszę o ofertę ${n}`, "MailOcean, sent by Anna Testowa", "Ogrody Żółć"]) await expect(timeline).toContainText(text);
  await expect(page.getByRole("link", { name: "MailOcean" })).toHaveAttribute("href", lead.url);

  // US3: how it goes is told to MailOcean; the minute of waiting is skipped, the worker looks once a minute.
  test.setTimeout(240_000);
  await choose(page.getByRole("region", { name: "Details" }).getByLabel("Stage"), "Wygrana");
  await expect.poll(() => sql(`select state from ocean_outbox where subject_id = '${body.result.deal.id}'`).trim()).toBe("pending");
  sql("update ocean_outbox set not_before = now()");
  const told = async () => (await fake("events")).filter((e: { type: string; data: { deal?: { id: string } } }) => e.type === "record.status" && e.data.deal?.id === body.result.deal.id).map((e: { data: object }) => e.data);
  await expect.poll(told, { timeout: 100_000 }).toMatchObject([{ ref: lead.ref, state: "won", stage: { name: "Wygrana" }, amountMinor: 120000, currency: "PLN" }]);

  // FR-023: what never got through.
  sql("update ocean_outbox set state = 'dead'");
  await page.goto("/integrations#ocean");
  await expect(app.getByText("1 change did not reach MailOcean.")).toBeVisible();
  await app.getByRole("button", { name: named(t.sendAgainNamed) }).click();
  await expect(app.getByText("did not reach")).toHaveCount(0);

  await page.goto(new URL(body.result.person.url).pathname);
  await expect(page.getByRole("heading", { level: 1, name: `Łucja Wysłana${n}` })).toBeVisible();
  await expect(page.getByRole("region", { name: "Timeline" })).toContainText("Created MailOcean");

  // US4: deleted in MailOcean, a member decides; deleted here, MailOcean hears of it by ids.
  const second = { ...lead, ref: { type: "contact", id: `contact2-${n}` }, person: { ...lead.person, name: `Iga Druga${n}`, email: `iga.${n}@klient.example` }, email: null };
  const other = (await fake("emit", { type: "record.send", data: second })).body.result;
  for (const { ref } of [lead, second]) await fake("emit", { type: "record.erased", data: { scope: "person", ref, peer: null } });
  await page.goto("/confirm");
  const asks = (name: string) => page.getByRole("listitem").filter({ hasText: name });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await wcagViolations(page)).toEqual([]);
  }
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const name of ["Delete here too", "Keep"]) expect(await hitHeight(asks(`Iga Druga${n}`).getByRole("button", { name }))).toBeGreaterThanOrEqual(44);
  await asks(`Iga Druga${n}`).getByRole("button", { name: "Keep" }).click();
  // Answered, it keeps its place without buttons.
  await expect(asks(`Iga Druga${n}`)).toContainText("Kept: it stays in the CRM");
  await expect(asks(`Iga Druga${n}`).getByRole("button")).toHaveCount(0);
  await asks(`Łucja Wysłana${n}`).getByRole("button", { name: "Delete here too" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  // The dialog hides the list from roles until it has closed: only the message says that the deletion is done.
  await expect(toast(page, `Łucja Wysłana${n}`)).toBeVisible();
  expect(sql(`select count(*) from person where id = '${body.result.person.id}'`).trim()).toBe("0");
  expect(sql(`select title from deal where id = '${body.result.deal.id}'`).trim()).toBe("Odpowiedź: Usunięta osoba");
  expect(sql(`select state from ocean_proposal where subject_id = '${other.person.id}'`).trim()).toBe("rejected");
  expect(sql("select count(*) from ocean_outbox where type = 'record.erased'").trim()).toBe("0");
});

// 017 (US9): a call and a video from ADTsunami, fetched by the worker and played on the person's page.
test("recordings sent by ADTsunami play next to their transcript", async ({ page }) => {
  test.setTimeout(240_000);
  const n = tag();
  sql("delete from note where kind = 'recording'; delete from external_ref; delete from app_connection; delete from connection_code; delete from ocean_proposal where kind like 'erase_%'");
  await signIn(page, createMember("oceanrec"));
  await page.goto("/integrations#ocean");
  const app = page.getByRole("region", { name: "ADTsunami", exact: true });
  await app.getByLabel(named(t.theirAddress, "ADTsunami")).fill("http://fake-ai:3006");
  await fillOwnPassword(page, app);
  await app.getByRole("button", { name: `${t.make}: ADTsunami` }).click();
  expect(await fake("join", { app: "adtsunami", code: await app.getByRole("textbox", { name: named(t.codeNamed, "ADTsunami") }).inputValue() })).toEqual({ status: 200, error: null });
  const { body: options } = await fake("emit", { type: "options.get", data: { kind: "deals" } });
  const ref = { type: "lead", id: `lead-${n}` };
  const sent = await fake("emit", { type: "record.send", data: { ref, url: `http://fake-ai:3006/leads/${n}`, person: { name: `Zofia Nagrana${n}`, email: null, phone: "+48 600 700 800", company: null, title: null }, target: { pipelineId: options.result.pipelines[0].id, stageId: options.result.pipelines[0].stages[0].id, ownerId: null }, deal: { title: `Nagrana ${n}`, amountMinor: null, currency: null }, attribution: null, answers: [], email: null } });

  // Two seconds of a tone, 8 kHz.
  const pcm = Buffer.alloc(32_000);
  for (let i = 0; i < 16_000; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 3) * 3_000), i * 2);
  const head = Buffer.from("524946460000000057415645666d74201000000001000100401f0000803e0000020010006461746100000000", "hex");
  head.writeUInt32LE(36 + pcm.length, 4);
  head.writeUInt32LE(pcm.length, 40);
  const media = { call: Buffer.concat([head, pcm]), video: readFileSync("e2e/clip.webm"), odd: Buffer.concat([Buffer.from("#!AMR\n"), Buffer.alloc(100)]) };
  for (const [name, bytes] of Object.entries(media)) {
    const id = `${name}-${n}`;
    await fake("file", { id, base64: bytes.toString("base64") });
    const transcript = name === "call" ? { text: "Dzień dobry. Ile to kosztuje?", segments: [{ speaker: 1, start: 0, end: 0.8, text: "Dzień dobry." }, { speaker: 2, start: 1, end: 1.9, text: "Ile to kosztuje?" }] } : null;
    const summary = name === "call" ? { summary: "Pytała o cenę.", agreements: ["Wyślemy ofertę"], nextSteps: ["Telefon w środę"] } : null;
    const data = { ref, recording: { id, fileName: `${name} ${n}`, mime: name === "video" ? "video/webm" : "audio/mpeg", sizeBytes: bytes.length, durationMs: 2_000, sha256: createHash("sha256").update(bytes).digest("hex"), occurredAt: "2026-12-20T10:00:00Z" }, transcript, transcriptFile: null, summary };
    expect((await fake("emit", { type: "recording.send", data, actor: { name: "Anna Testowa", email: "anna@firma.example" } })).body.status).toBe("applied");
  }
  await expect.poll(() => sql("select count(*) from note where kind = 'recording' and received->>'state' = 'ready'").trim(), { timeout: 130_000 }).toBe("3");

  await page.goto(new URL(sent.body.result.person.url).pathname);
  const entryOf = (name: string) => page.getByRole("listitem").filter({ has: page.getByText(`${name} ${n}`, { exact: true }) });
  const call = entryOf("call");
  for (const text of ["Pytała o cenę.", "Wyślemy ofertę", "Telefon w środę", "Speaker 2: Ile to kosztuje?"]) await expect(call).toContainText(text);
  const audio = call.locator("audio");
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => Math.round(a.duration))).toBe(2);
  await call.getByRole("button", { name: /^0:01/ }).click();
  await expect.poll(() => audio.evaluate((a: HTMLAudioElement) => a.currentTime)).toBeGreaterThanOrEqual(1);
  await expect.poll(() => entryOf("video").locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(160);
  const download = page.waitForEvent("download");
  await entryOf("odd").getByRole("link", { name: "Download recording" }).click();
  expect((await download).suggestedFilename()).toMatch(/^[0-9a-f-]{36}\.amr$/);

  await call.getByRole("button", { name: "Allow AI analysis" }).click();
  await expect(call).toContainText("AI analysis may read this conversation. Allowed by");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await wcagViolations(page)).toEqual([]);
  }
  for (const width of [320, 390, 768, 1024, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
  }

  // Deleted in ADTsunami; a member deletes it here too.
  await fake("emit", { type: "record.erased", data: { scope: "recording", ref: { type: "recording", id: `video-${n}` }, peer: null } });
  await page.goto("/confirm");
  const ask = page.getByRole("listitem").filter({ hasText: `video ${n}` });
  await ask.getByRole("button", { name: "Delete here too" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete entry" }).click();
  await expect(toast(page, "Entry deleted")).toBeVisible();
  await expect(ask).toContainText("Deleted from the CRM");
  expect(sql("select count(*) from note where kind = 'recording'").trim()).toBe("2");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`the Ocean apps card fits every width and passes axe (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    sql("delete from external_ref; delete from app_connection");
    await signIn(page, createMember("oceancard"));
    await page.goto("/integrations#ocean");
    const app = page.getByRole("region", { name: "ADTsunami", exact: true });
    await app.getByLabel(named(t.theirAddress, "ADTsunami")).fill("https://ads.example.com");
    await fillOwnPassword(page, app);
    await app.getByRole("button", { name: `${t.make}: ADTsunami` }).click();
    await expect(app.getByRole("textbox", { name: named(t.codeNamed, "ADTsunami") })).toHaveValue(/^ocp_/);
    for (const width of [320, 390, 768, 1024, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width}px`).toBe(0);
    }
    expect(await wcagViolations(page)).toEqual([]);
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of [`${t.makeAgain}: ADTsunami`, named(t.connectNamed, "ADTsunami")]) expect(await hitHeight(app.getByRole("button", { name }))).toBeGreaterThanOrEqual(44);
    expect(await wcagViolations(page)).toEqual([]);
  });
}
