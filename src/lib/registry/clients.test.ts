import { afterEach, describe, expect, it, vi } from "vitest";
import { formatAddress, krsLookup, registryBases, registryWebsite, vatLookup } from "@/lib/registry/clients";

// Recorded answers (research.md §1–2, abbreviated): no live calls in tests.
const SUBJECT = {
  name: "FUNDACJA WIELKA ORKIESTRA ŚWIĄTECZNEJ POMOCY",
  nip: "5213003700",
  statusVat: "Zwolniony",
  regon: "010168068",
  pesel: null,
  krs: "0000030897",
  residenceAddress: "DOMINIKAŃSKA 19C, 02-738 WARSZAWA",
  workingAddress: null,
  representatives: [],
  accountNumbers: ["11114020040000310280591066"],
};
const vat = (subject: unknown) => ({ result: { subject, requestDateTime: "18-12-2026 07:22:45", requestId: "WvAtJ-99i0lkl" } });
const KRS_P = {
  odpis: {
    rodzaj: "Aktualny",
    naglowekA: { rejestr: "RejP", numerKRS: "0000028860" },
    dane: {
      dzial1: {
        danePodmiotu: { formaPrawna: "SPÓŁKA AKCYJNA", identyfikatory: { regon: "61018820100000", nip: "7740001454" }, nazwa: "ORLEN SPÓŁKA AKCYJNA" },
        siedzibaIAdres: {
          adres: { ulica: "CHEMIKÓW", nrDomu: "7", miejscowosc: "PŁOCK", kodPocztowy: "09-411", poczta: "PŁOCK-BIAŁA", kraj: "POLSKA" },
          adresPocztyElektronicznej: "ZARZAD@ORLEN.PL",
          adresStronyInternetowej: "WWW.ORLEN.PL",
        },
      },
      dzial2: { reprezentacja: { sklad: [{ nazwisko: { nazwiskoICzlon: "O*****" }, identyfikator: { pesel: "5**********" } }] } },
      dzial3: { przedmiotDzialalnosci: { przedmiotPrzewazajacejDzialalnosci: [{ opis: "WYTWARZANIE I PRZETWARZANIE PRODUKTÓW RAFINACJI ROPY NAFTOWEJ", kodDzial: "19", kodKlasa: "20", kodPodklasa: "Z" }] } },
    },
  },
};
const KRS_S = { odpis: { dane: { dzial1: { danePodmiotu: { formaPrawna: "FUNDACJA", nazwa: "FUNDACJA X" }, siedzibaIAdres: { adres: { ulica: "UL. DOMINIKAŃSKA", nrDomu: "19C", nrLokalu: "2", kodPocztowy: "02-738", miejscowosc: "WARSZAWA" } } }, dzial3: {} } } };

type Answer = { status: number; body: unknown; headers?: Record<string, string> };
function stubFetch(...answers: Answer[]) {
  const calls: string[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    expect(init?.redirect).toBe("error");
    const next = answers.shift();
    if (!next) throw new TypeError("fetch failed");
    return new Response(typeof next.body === "string" ? next.body : JSON.stringify(next.body), { status: next.status, headers: next.headers });
  });
  vi.stubGlobal("fetch", fetch);
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("registryBases", () => {
  it("uses the fixed hosts unless all three test URLs point at the compose test host", () => {
    expect(registryBases({})).toEqual({ vat: "https://wykazpodatnikowvat.mf.gov.pl", krs: "https://api-krs.ms.gov.pl", gus: "https://wyszukiwarkaregon.stat.gov.pl/wsBIR/UslugaBIRzewnPubl.svc" });
    const env = { AI_TEST_HOST: "fake-ai", VAT_API_URL: "http://fake-ai:3006/vat/", KRS_API_URL: "http://fake-ai:3006/krs", GUS_API_URL: "http://fake-ai:3006/gus/wsBIR/UslugaBIRzewnPubl.svc" };
    expect(registryBases(env)).toEqual({ vat: "http://fake-ai:3006/vat", krs: "http://fake-ai:3006/krs", gus: "http://fake-ai:3006/gus/wsBIR/UslugaBIRzewnPubl.svc" });
  });

  it("refuses partial or outside test configurations", () => {
    const env = { AI_TEST_HOST: "fake-ai", VAT_API_URL: "http://fake-ai:3006/vat", KRS_API_URL: "http://fake-ai:3006/krs", GUS_API_URL: "http://fake-ai:3006/gus" };
    expect(() => registryBases({ ...env, AI_TEST_HOST: undefined })).toThrow(/together/);
    expect(() => registryBases({ ...env, GUS_API_URL: undefined })).toThrow(/together/);
    expect(() => registryBases({ ...env, AI_TEST_HOST: "evil.example" })).toThrow(/service name/);
    expect(() => registryBases({ ...env, KRS_API_URL: "http://169.254.169.254/krs" })).toThrow(/AI_TEST_HOST/);
  });
});

describe("vatLookup", () => {
  it("keeps name, status, REGON, KRS, address and request id; drops accounts and personal fields", async () => {
    const calls = stubFetch({ status: 200, body: vat(SUBJECT) });
    const facts = await vatLookup("5213003700", "2026-12-18");
    expect(calls[0]).toBe("https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/5213003700?date=2026-12-18");
    expect(facts).toEqual({
      found: true,
      legalName: "FUNDACJA WIELKA ORKIESTRA ŚWIĄTECZNEJ POMOCY",
      vatStatus: "exempt",
      regon: "010168068",
      krs: "0000030897",
      address: "DOMINIKAŃSKA 19C, 02-738 WARSZAWA",
      requestId: "WvAtJ-99i0lkl",
    });
  });

  it("maps active, not registered and a missing subject; cuts long values; drops malformed numbers", async () => {
    stubFetch(
      { status: 200, body: vat({ ...SUBJECT, statusVat: "Czynny", krs: null, name: "A".repeat(900) }) },
      { status: 200, body: vat({ ...SUBJECT, statusVat: "Niezarejestrowany", regon: "12ab", residenceAddress: null, workingAddress: "RYNEK 1, 31-042 KRAKÓW" }) },
      { status: 200, body: vat(null) },
    );
    const active = await vatLookup("5213003700", "2026-12-18");
    expect(active).toMatchObject({ vatStatus: "active", krs: null });
    expect(active.legalName).toHaveLength(500);
    expect(await vatLookup("5213003700", "2026-12-18")).toMatchObject({ vatStatus: "not_registered", regon: null, address: "RYNEK 1, 31-042 KRAKÓW" });
    expect(await vatLookup("5213003700", "2026-12-18")).toEqual({ found: false, legalName: null, vatStatus: "not_found", regon: null, krs: null, address: null, requestId: "WvAtJ-99i0lkl" });
  });

  it("maps WL-115 to nip_invalid, the daily limit to registry_limit and failures to registry_unavailable", async () => {
    stubFetch(
      { status: 400, body: { message: "Nieprawidłowy NIP.", code: "WL-115" } },
      { status: 429, body: { message: "Limit żądań dla tego adresu IP został na dziś wyczerpany.", code: "WL-191" } },
      { status: 400, body: { message: "Trwa aktualizacja bazy danych. Spróbuj ponownie później.", code: "WL-196" } },
      { status: 500, body: { message: "Wystąpił nieoczekiwany błąd serwera.", code: "WL-100" } },
      { status: 200, body: "<html>maintenance</html>" },
      { status: 200, body: "{}", headers: { "content-length": String(3 * 1024 * 1024) } },
    );
    for (const code of ["nip_invalid", "registry_limit", "registry_unavailable", "registry_unavailable", "registry_unavailable", "registry_unavailable", "registry_unavailable"]) {
      await expect(vatLookup("5213003700", "2026-12-18")).rejects.toMatchObject({ code });
    }
  });

  it("refuses an oversize answer without a length header", async () => {
    stubFetch({ status: 200, body: "x".repeat(2 * 1024 * 1024 + 1) });
    await expect(vatLookup("5213003700", "2026-12-18")).rejects.toMatchObject({ code: "registry_unavailable" });
  });
});

describe("krsLookup", () => {
  it("reads legal form, name, address, main PKD and website from the entrepreneurs register", async () => {
    const calls = stubFetch({ status: 200, body: KRS_P });
    expect(await krsLookup("0000028860")).toEqual({
      register: "P",
      legalName: "ORLEN SPÓŁKA AKCYJNA",
      legalForm: "SPÓŁKA AKCYJNA",
      address: "CHEMIKÓW 7, 09-411 PŁOCK",
      pkd: "19.20.Z WYTWARZANIE I PRZETWARZANIE PRODUKTÓW RAFINACJI ROPY NAFTOWEJ",
      website: "https://www.orlen.pl",
    });
    expect(calls).toEqual(["https://api-krs.ms.gov.pl/api/krs/OdpisAktualny/0000028860?rejestr=P&format=json"]);
  });

  it("asks the associations register after a 404; null PKD for a foundation; null when neither knows it", async () => {
    const calls = stubFetch({ status: 404, body: "" }, { status: 200, body: KRS_S }, { status: 404, body: "" }, { status: 404, body: "" });
    expect(await krsLookup("0000030897")).toEqual({ register: "S", legalName: "FUNDACJA X", legalForm: "FUNDACJA", address: "UL. DOMINIKAŃSKA 19C/2, 02-738 WARSZAWA", pkd: null, website: null });
    expect(calls[1]).toContain("rejestr=S");
    expect(await krsLookup("0000000001")).toBeNull();
  });

  it("treats 5xx and malformed answers as unavailable", async () => {
    stubFetch({ status: 503, body: "" }, { status: 200, body: { odpis: {} } });
    await expect(krsLookup("0000028860")).rejects.toMatchObject({ code: "registry_unavailable" });
    await expect(krsLookup("0000028860")).rejects.toMatchObject({ code: "registry_unavailable" });
  });
});

describe("registry values", () => {
  it("normalises a KRS website and refuses other schemes", () => {
    expect(registryWebsite("WWW.ACME-FAKE.PL")).toBe("https://www.acme-fake.pl");
    expect(registryWebsite("http://acme.pl")).toBe("http://acme.pl");
    expect(registryWebsite("javascript:alert(1)")).toBeNull();
    expect(registryWebsite(null)).toBeNull();
  });

  it("formats an address like the VAT list", () => {
    expect(formatAddress({ street: "DŁUGA", house: "5", flat: "3", postcode: "80-001", city: "GDAŃSK" })).toBe("DŁUGA 5/3, 80-001 GDAŃSK");
    expect(formatAddress({ house: "12", postcode: "43-340", city: "KOZY" })).toBe("KOZY 12, 43-340 KOZY");
    expect(formatAddress({})).toBeNull();
  });
});
