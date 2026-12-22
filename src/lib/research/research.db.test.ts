import { randomBytes } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { appSetting, company, companyResearch } from "@/db/schema";
import { saveKey } from "@/lib/ai/settings";
import { signedIn } from "@/test/signed-in";
import { createCompany } from "@/lib/companies";
import { db } from "@/lib/db";
import { confirmResearch, dismissResearch, latestResearch, startResearch } from "@/lib/research/apply";
import { failResearch, runResearch } from "@/lib/research/run";
import { saveResearchSettings } from "@/lib/research/settings";
import { createMember } from "@/lib/team";
import { randomNip } from "@/test/nip";

const { queueResearch } = vi.hoisted(() => ({ queueResearch: vi.fn(async () => {}) }));
vi.mock("@/lib/queue", () => ({ queueResearch }));

// The stack's e2e runs may have saved these: put the shared rows back afterwards.
const NAMES = ["openrouter", "ai_functions", "company_research"] as const;
let saved: { name: (typeof NAMES)[number]; value: string }[] = [];
const t = randomBytes(3).toString("hex");
let actor = "";
let other = "";

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
const search = (urls: string[]) =>
  json({ choices: [{ message: { content: "ok", annotations: urls.map((url, i) => ({ type: "url_citation", url_citation: { url, title: `Strona ${i}`, content: `Treść ${i} <b>` } })) } }], usage: { cost: 0.01 } });
const summary = (answer: unknown) => json({ choices: [{ message: { content: JSON.stringify(answer) }, finish_reason: "stop" }], usage: { cost: 0.001 } });
const row = async (id: string) => (await db.select().from(companyResearch).where(eq(companyResearch.id, id)))[0];
const companyRow = async (id: string) => (await db.select().from(company).where(eq(company.id, id)))[0];

async function newCompany(values: { website?: string; nip?: string; krs?: string } = {}) {
  const id = await createCompany(actor, { name: `Badana ${t}`, website: values.website ?? `https://www.firma-${t}.example`, phone: null, city: null, nip: values.nip });
  if (values.krs) await db.update(company).set({ krs: values.krs, legalName: `BADANA ${t} SPÓŁKA Z O.O.` }).where(eq(company.id, id));
  return id;
}

/** A research row run through the job with these answers. */
async function proposed(companyId: string, answer: unknown = { description: "Robi oprogramowanie.", sources: ["S1"], nip: null, nipSource: null }) {
  expect(await startResearch(companyId, actor, "pl")).toBe("queued");
  const research = await latestResearch(companyId);
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(search([`https://firma-${t}.example/o-nas`, `https://evil.example/x`, `https://sklep.firma-${t}.example/`])).mockResolvedValueOnce(summary(answer));
  expect((await runResearch(research!.id)).outcome).toBe("proposed");
  vi.mocked(fetch).mockRestore();
  return research!.id;
}

beforeAll(async () => {
  const [a, b] = await Promise.all([
    createMember(`research.${t}@db-test.example`, "Researcher", `db-test-${randomBytes(8).toString("hex")}`),
    createMember(`research2.${t}@db-test.example`, "Other", `db-test-${randomBytes(8).toString("hex")}`),
  ]);
  if (!a.ok || !b.ok) throw new Error("member");
  actor = a.userId;
  other = b.userId;
  saved = (await db.select({ name: appSetting.name, value: appSetting.value }).from(appSetting).where(inArray(appSetting.name, [...NAMES]))) as typeof saved;
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(json({ data: { limit: null, usage: 0 } }));
  expect(await saveKey("openrouter", "sk-or-db-test-0000", await signedIn(actor))).toEqual({ ok: true });
  vi.restoreAllMocks();
  await saveResearchSettings({ webSearch: true }, actor);
});

// Restores fetch spies only: the queue mock stays.
afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await db.delete(company).where(eq(company.createdById, actor));
  await db.delete(appSetting).where(inArray(appSetting.name, [...NAMES]));
  if (saved.length) await db.insert(appSetting).values(saved);
  await db.$client.end();
});

describe("startResearch", () => {
  it("one pending run per company; a newer run dismisses an older proposal; the reasons it cannot start", async () => {
    queueResearch.mockClear();
    const id = await newCompany();
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    expect(await startResearch(id, other, "en")).toBe("pending");
    expect(queueResearch).toHaveBeenCalledTimes(1);
    const first = await latestResearch(id);
    expect(first).toMatchObject({ status: "pending", domain: `firma-${t}.example`, requestedBy: "Researcher" });

    await db.update(companyResearch).set({ status: "proposed" }).where(eq(companyResearch.id, first!.id));
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    expect((await row(first!.id)).status).toBe("dismissed");

    expect(await startResearch(await newCompany({ website: "http://10.0.0.1/" }), actor, "pl")).toBe("no_website");
    await saveResearchSettings({ webSearch: false }, actor);
    expect(await startResearch(id, actor, "pl")).toBe("off");
    await saveResearchSettings({ webSearch: true }, actor);
  });
});

describe("lost runs", () => {
  it("a run that could not be queued fails at once; a pending run past 10 minutes shows as failed and does not block", async () => {
    const id = await newCompany();
    queueResearch.mockRejectedValueOnce(new Error("queue down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    expect(await latestResearch(id)).toMatchObject({ status: "failed", error: "worker" });

    // Another company: moving the run back in time must keep it the latest.
    const other = await newCompany();
    expect(await startResearch(other, actor, "pl")).toBe("queued");
    const lost = (await latestResearch(other))!;
    await db.update(companyResearch).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(companyResearch.id, lost.id));
    expect(await latestResearch(other)).toMatchObject({ id: lost.id, status: "failed", error: "timeout" });
    expect(await startResearch(other, actor, "pl")).toBe("queued");
    expect(await row(lost.id)).toMatchObject({ status: "failed", error: "timeout" });
  });

  it("failResearch ends only a pending run", async () => {
    const id = await newCompany();
    const researchId = await proposed(id);
    await failResearch(researchId, "worker");
    expect((await row(researchId)).status).toBe("proposed");
  });
});

describe("runResearch", () => {
  it("stores a proposal from on-domain sources only and writes nothing to the company (SC-003)", async () => {
    const id = await newCompany({ krs: "0000999001" });
    const before = await companyRow(id);
    const researchId = await proposed(id, { description: "Robi oprogramowanie dla szkół.", sources: ["S2"], nip: "725-123-45-61", nipSource: "S1" });
    expect(await row(researchId)).toMatchObject({
      status: "proposed",
      proposal: {
        description: "Robi oprogramowanie dla szkół.",
        sources: [
          { id: "S2", url: `https://sklep.firma-${t}.example/`, title: "Strona 2" },
          { id: "S1", url: `https://firma-${t}.example/o-nas`, title: "Strona 0" },
        ],
        nip: "7251234561",
        nipSource: "S1",
      },
    });
    expect(await companyRow(id)).toEqual(before);
  });

  it("sends the name only for a legal entity; never content outside the excerpts", async () => {
    for (const krs of ["0000999001", undefined]) {
      const id = await newCompany({ krs });
      expect(await startResearch(id, actor, "pl")).toBe("queued");
      const research = await latestResearch(id);
      const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(search([`https://firma-${t}.example/`])).mockResolvedValueOnce(summary({ description: "X.", sources: ["S1"], nip: null, nipSource: null }));
      await runResearch(research!.id);
      const bodies = fetch.mock.calls.map(([, init]) => String(init?.body));
      for (const body of bodies) {
        expect(body.includes(`BADANA ${t}`)).toBe(Boolean(krs));
        expect(body).not.toContain(`Badana ${t}`);
      }
      expect(JSON.parse(bodies[1])).not.toHaveProperty("tools");
      fetch.mockRestore();
    }
  });

  it("fails without a request when web research was turned off or the key removed while the job waited; no sources fails", async () => {
    const id = await newCompany();
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    const research = (await latestResearch(id))!;
    await saveResearchSettings({ webSearch: false }, actor);
    const fetch = vi.spyOn(globalThis, "fetch");
    expect(await runResearch(research.id)).toEqual({ outcome: "failed", error: "web_off", cost: undefined });
    expect(fetch).not.toHaveBeenCalled();
    await saveResearchSettings({ webSearch: true }, actor);
    // Only pending runs are worked on.
    expect((await runResearch(research.id)).outcome).toBe("skipped");

    expect(await startResearch(id, actor, "pl")).toBe("queued");
    const empty = (await latestResearch(id))!;
    fetch.mockResolvedValueOnce(search(["https://evil.example/"]));
    expect(await runResearch(empty.id)).toMatchObject({ outcome: "failed", error: "no_sources" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("a passing failure throws while the queue can retry, then fails the run with its code", async () => {
    const id = await newCompany();
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    const research = (await latestResearch(id))!;
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 503 }));
    await expect(runResearch(research.id, true)).rejects.toMatchObject({ code: "http_503" });
    expect((await row(research.id)).status).toBe("pending");
    expect(await runResearch(research.id, false)).toMatchObject({ outcome: "failed", error: "http_503" });
  });

  it("the job writes nothing when the run is no longer pending", async () => {
    const id = await newCompany();
    expect(await startResearch(id, actor, "pl")).toBe("queued");
    const research = (await latestResearch(id))!;
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => {
      // Dismissed by a newer run while the search ran.
      await db.update(companyResearch).set({ status: "dismissed" }).where(eq(companyResearch.id, research.id));
      return search([`https://firma-${t}.example/`]);
    }).mockResolvedValueOnce(summary({ description: "X.", sources: ["S1"], nip: null, nipSource: null }));
    expect((await runResearch(research.id)).outcome).toBe("skipped");
    expect(await row(research.id)).toMatchObject({ status: "dismissed", proposal: null });
  });
});

describe("confirm and dismiss", () => {
  it("confirm writes the edited description, its sources, before/after and who; a second confirm is refused", async () => {
    const id = await newCompany();
    await db.update(company).set({ description: "Stary opis." }).where(eq(company.id, id));
    const researchId = await proposed(id);
    expect(await confirmResearch(researchId, { description: " Robi oprogramowanie dla szkół. ", includeNip: false }, other)).toEqual({ ok: true, companyId: id, nip: null });
    const sources = [{ url: `https://firma-${t}.example/o-nas`, title: "Strona 0" }];
    expect(await companyRow(id)).toMatchObject({ description: "Robi oprogramowanie dla szkół.", descriptionSources: sources });
    expect(await row(researchId)).toMatchObject({
      status: "applied",
      resolvedById: other,
      before: { description: "Stary opis.", descriptionSources: null, nip: null },
      after: { description: "Robi oprogramowanie dla szkół.", descriptionSources: sources, nip: null },
    });
    expect(await confirmResearch(researchId, { description: "Inny.", includeNip: false }, actor)).toEqual({ ok: false, error: "changed" });
    expect(await dismissResearch(researchId, actor)).toEqual({ ok: false, error: "changed" });
    expect(await confirmResearch(researchId, { description: "x".repeat(2001), includeNip: false }, actor)).toEqual({ ok: false, error: "too_long" });
  });

  it("a NIP another company has rolls the whole confirm back; without it the description is confirmed", async () => {
    const nip = randomNip();
    const owner = await newCompany({ nip });
    const id = await newCompany();
    const researchId = await proposed(id, { description: "Opis.", sources: ["S1"], nip, nipSource: "S1" });
    expect(await confirmResearch(researchId, { description: "Opis.", includeNip: true }, actor)).toEqual({ ok: false, error: "nip_taken", owner: { id: owner, name: `Badana ${t}` } });
    expect(await companyRow(id)).toMatchObject({ description: null, nip: null });
    expect((await row(researchId)).status).toBe("proposed");
    expect(await confirmResearch(researchId, { description: "Opis.", includeNip: false }, actor)).toMatchObject({ ok: true, nip: null });
    expect(await companyRow(id)).toMatchObject({ description: "Opis.", nip: null });
  });

  it("a ticked NIP is stored; dismiss leaves the company unchanged", async () => {
    const nip = randomNip();
    const id = await newCompany();
    const researchId = await proposed(id, { description: "Opis.", sources: ["S1"], nip, nipSource: "S1" });
    expect(await confirmResearch(researchId, { description: "Opis.", includeNip: true }, actor)).toEqual({ ok: true, companyId: id, nip });
    expect((await companyRow(id)).nip).toBe(nip);

    const second = await newCompany();
    const before = await companyRow(second);
    const dismissed = await proposed(second);
    expect(await dismissResearch(dismissed, actor)).toEqual({ ok: true });
    expect(await companyRow(second)).toEqual(before);
    expect(await row(dismissed)).toMatchObject({ status: "dismissed", resolvedById: actor });
  });
});
