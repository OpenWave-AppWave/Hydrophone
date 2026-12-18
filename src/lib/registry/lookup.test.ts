import { afterEach, describe, expect, it, vi } from "vitest";
import { cityFrom, lookupRegistries, mergeFacts, openFacts, sealFacts } from "@/lib/registry/lookup";
import { encryptSecret } from "@/lib/secrets";

vi.stubEnv("ENCRYPTION_KEYS", `k1:${Buffer.alloc(32, 7).toString("base64")}`);

const VAT_ACME = { result: { subject: { name: "ACME SPÓŁKA Z O.O.", statusVat: "Czynny", regon: "000000001", krs: "0000999001", residenceAddress: "DŁUGA 5, 80-001 GDAŃSK" }, requestId: "req-1" } };
const KRS_ACME = {
  odpis: {
    dane: {
      dzial1: { danePodmiotu: { formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", nazwa: "ACME SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ" }, siedzibaIAdres: { adres: { ulica: "DŁUGA", nrDomu: "5", kodPocztowy: "80-001", miejscowosc: "GDAŃSK" }, adresStronyInternetowej: "WWW.ACME-FAKE.PL" } },
      dzial3: { przedmiotDzialalnosci: { przedmiotPrzewazajacejDzialalnosci: [{ opis: "DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM", kodDzial: "62", kodKlasa: "01", kodPodklasa: "Z" }] } },
    },
  },
};

function stubRegistries(routes: Record<string, { status: number; body: unknown } | "down">) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      calls.push(url);
      const route = Object.entries(routes).find(([prefix]) => url.includes(prefix))?.[1];
      if (!route || route === "down") throw new TypeError("fetch failed");
      return new Response(JSON.stringify(route.body), { status: route.status });
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());
const allow = async () => true;

describe("lookupRegistries", () => {
  it("asks the VAT list, then KRS by the number it gave; KRS wins legal form, PKD and address", async () => {
    const calls = stubRegistries({ "/api/search/nip/7251234561": { status: 200, body: VAT_ACME }, "OdpisAktualny/0000999001?rejestr=P": { status: 200, body: KRS_ACME } });
    const result = await lookupRegistries("7251234561", null, { claim: allow, now: new Date("2026-12-18T23:30:00Z") });
    // Europe/Warsaw day: past midnight there already.
    expect(calls[0]).toContain("date=2026-12-19");
    expect(result).toEqual({
      answered: ["vat", "krs"],
      failed: [],
      limit: false,
      found: true,
      facts: {
        legalName: "ACME SPÓŁKA Z O.O.",
        vatStatus: "active",
        regon: "000000001",
        krs: "0000999001",
        legalForm: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
        pkd: "62.01.Z DZIAŁALNOŚĆ ZWIĄZANA Z OPROGRAMOWANIEM",
        registeredAddress: "DŁUGA 5, 80-001 GDAŃSK",
        registryRequestId: "req-1",
        website: "https://www.acme-fake.pl",
        city: "Gdańsk",
      },
    });
  });

  it("a failed registry leaves its columns out (kept as stored) and is named", async () => {
    stubRegistries({ "/api/search/nip/": { status: 200, body: VAT_ACME }, OdpisAktualny: "down" });
    const result = await lookupRegistries("7251234561", null, { claim: allow });
    expect(result).toMatchObject({ answered: ["vat"], failed: ["krs"], found: true });
    expect(result.facts).not.toHaveProperty("legalForm");
    expect(result.facts).not.toHaveProperty("pkd");
    expect(result.facts.registeredAddress).toBe("DŁUGA 5, 80-001 GDAŃSK");
  });

  it("a refused quota claim makes no VAT request and reports the limit", async () => {
    const calls = stubRegistries({});
    const result = await lookupRegistries("7251234561", null, { claim: async () => false });
    expect(calls).toEqual([]);
    expect(result).toEqual({ facts: {}, answered: [], failed: ["vat"], limit: true, found: false });
  });

  it("MF's own limit answer and a subject the list does not know", async () => {
    stubRegistries({ "/nip/1010000019": { status: 429, body: { code: "WL-191", message: "Limit żądań dla tego adresu IP został na dziś wyczerpany." } }, "/nip/1112223332": { status: 200, body: { result: { subject: null, requestId: "r" } } } });
    expect(await lookupRegistries("1010000019", null, { claim: allow })).toMatchObject({ limit: true, failed: ["vat"], answered: [] });
    expect(await lookupRegistries("1112223332", null, { claim: allow })).toEqual({ facts: { vatStatus: "not_found", registryRequestId: "r" }, answered: ["vat"], failed: [], limit: false, found: false });
  });
});

describe("mergeFacts", () => {
  const gus = { type: "P" as const, regon: "000000001", legalName: "ACME GUS", krs: "0000999001", legalForm: "GUS FORM", address: "GUS 1, 00-001 WARSZAWA", pkd: "62.02.Z GUS", website: null };
  it("legal form and PKD from KRS, then GUS; address KRS, then VAT, then GUS", () => {
    expect(mergeFacts({ gus })).toMatchObject({ legalForm: "GUS FORM", pkd: "62.02.Z GUS", registeredAddress: "GUS 1, 00-001 WARSZAWA", city: "Warszawa", website: null });
    expect(mergeFacts({ gus, krs: { register: "S", legalName: "F", legalForm: "FUNDACJA", address: null, pkd: null, website: null } })).toMatchObject({ legalForm: "FUNDACJA", pkd: "62.02.Z GUS", registeredAddress: "GUS 1, 00-001 WARSZAWA" });
    // GUS answered without the entity: its columns become null; the VAT status is untouched without the VAT list.
    expect(mergeFacts({ gus: null })).toEqual({ legalName: null, regon: null, krs: null, legalForm: null, pkd: null, registeredAddress: null, website: null, city: null });
  });
});

describe("cityFrom", () => {
  it("takes the part after the postcode in title case, also across hyphens and Polish letters", () => {
    expect(cityFrom("DOMINIKAŃSKA 19C, 02-738 WARSZAWA")).toBe("Warszawa");
    expect(cityFrom("PIASTOWSKA 1, 47-200 KĘDZIERZYN-KOŹLE")).toBe("Kędzierzyn-Koźle");
    expect(cityFrom("RYNEK 1, 00-001 ŁÓDŹ BAŁUTY")).toBe("Łódź Bałuty");
    expect(cityFrom("NO POSTCODE")).toBeNull();
    expect(cityFrom(null)).toBeNull();
  });
});

describe("sealed registry token", () => {
  const result = { facts: { legalName: "ACME", vatStatus: "active" as const }, answered: ["vat" as const] };
  const now = Date.UTC(2026, 11, 18, 12);
  it("opens for the same NIP within 30 minutes", () => {
    expect(openFacts(sealFacts("7251234561", result, now), "7251234561", now + 29 * 60_000)).toEqual({ facts: result.facts, answered: ["vat"], at: new Date(now) });
  });
  it("is ignored when expired, for another NIP, tampered with or foreign", () => {
    const token = sealFacts("7251234561", result, now);
    expect(openFacts(token, "7251234561", now + 31 * 60_000)).toBeNull();
    expect(openFacts(token, "9510001115", now)).toBeNull();
    const parts = token.split(".");
    const body = Buffer.from(parts[3], "base64url");
    body[0] ^= 1;
    expect(openFacts([...parts.slice(0, 3), body.toString("base64url"), parts[4]].join("."), "7251234561", now)).toBeNull();
    // Sealed for another purpose (the deals' Undo token AAD differs).
    expect(openFacts(encryptSecret(JSON.stringify({ nip: "7251234561", at: now, answered: [], facts: {} }), "deal:undo"), "7251234561", now)).toBeNull();
    expect(openFacts("v1.nonsense", "7251234561", now)).toBeNull();
    expect(openFacts(null, "7251234561", now)).toBeNull();
  });
});
