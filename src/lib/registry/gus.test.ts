import { afterEach, describe, expect, it, vi } from "vitest";
import { checkGusKey, gusLookup, readDane, soapResult, unescapeXml } from "@/lib/registry/gus";

// MTOM answers as GUS sends them (BIR 1.2 manual): the SOAP envelope inside a multipart body, the result escaped XML.
const escape = (xml: string) => xml.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mtom = (operation: string, result: string) =>
  [
    "--uuid:3c3a4b5e-1111+id=1",
    'Content-ID: <http://tempuri.org/0>',
    'Content-Type: application/xop+xml;charset=utf-8;type="application/soap+xml"',
    "",
    `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing"><s:Header><a:Action s:mustUnderstand="1">http://CIS/BIR/PUBL/2014/07/IUslugaBIRzewnPubl/${operation}Response</a:Action></s:Header><s:Body><${operation}Response xmlns="http://CIS/BIR/PUBL/2014/07"><${operation}Result>${result}</${operation}Result></${operation}Response></s:Body></s:Envelope>`,
    "--uuid:3c3a4b5e-1111+id=1--",
    "",
  ].join("\r\n");
const dane = (rows: Record<string, string>[]) => escape(`<root>${rows.map((r) => `<dane>${Object.entries(r).map(([k, v]) => `<${k}>${escape(v)}</${k}>`).join("")}</dane>`).join("")}</root>`);

const SEARCH_F = { Regon: "123456785", Nip: "9510001115", Nazwa: "JAN TESTOWY USŁUGI", Typ: "F", SilosID: "1", KodPocztowy: "30-001", Miejscowosc: "Kraków", Ulica: "ul. Test", NrNieruchomosci: "1", NrLokalu: "" };
const FULL_F = { fiz_regon9: "123456785", fiz_nazwa: "JAN TESTOWY USŁUGI", fiz_adSiedzKodPocztowy: "30001", fiz_adSiedzMiejscowosc_Nazwa: "Kraków", fiz_adSiedzUlica_Nazwa: "ul. Test", fiz_adSiedzNumerNieruchomosci: "1", fiz_adresStronyinternetowej: "" };
const PKD_F = [
  { fiz_pkd_Kod: "4321Z", fiz_pkd_Nazwa: "Wykonywanie instalacji elektrycznych", fiz_pkd_Przewazajace: "0" },
  { fiz_pkd_Kod: "4322Z", fiz_pkd_Nazwa: "Wykonywanie instalacji wodno-kanalizacyjnych", fiz_pkd_Przewazajace: "1" },
];
const SEARCH_P = { Regon: "000000001", Nip: "7251234561", Nazwa: "ACME SP. Z O.O.", Typ: "P", SilosID: "6", KodPocztowy: "80-001", Miejscowosc: "Gdańsk", Ulica: "ul. Długa", NrNieruchomosci: "5", NrLokalu: "" };
const FULL_P = {
  praw_regon9: "000000001",
  praw_nazwa: "ACME SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  praw_numerWRejestrzeEwidencji: "0000999001",
  praw_podstawowaFormaPrawna_Nazwa: "OSOBA PRAWNA",
  praw_szczegolnaFormaPrawna_Nazwa: "SPÓŁKI Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  praw_adSiedzKodPocztowy: "80001",
  praw_adSiedzMiejscowosc_Nazwa: "Gdańsk",
  praw_adSiedzUlica_Nazwa: "ul. Długa",
  praw_adSiedzNumerNieruchomosci: "5",
  praw_adresStronyinternetowej: "www.acme-fake.pl",
};
const PKD_P = [{ praw_pkdKod: "6201Z", praw_pkdNazwa: "Działalność związana z oprogramowaniem", praw_pkdPrzewazajace: "1" }];

function stubGus(answers: Record<string, string | string[]>) {
  const bodies: { action: string; sid?: string; body: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = String(init.body);
      const action = /IUslugaBIRzewnPubl\/(\w+)</.exec(body)![1];
      bodies.push({ action, sid: (init.headers as Record<string, string>).sid, body });
      const queued = answers[action];
      const result = Array.isArray(queued) ? queued.shift()! : queued;
      return new Response(mtom(action, result ?? ""), { status: 200, headers: { "Content-Type": "multipart/related" } });
    }),
  );
  return bodies;
}

afterEach(() => vi.unstubAllGlobals());

describe("GUS XML", () => {
  it("decodes entities once per level", () => {
    expect(unescapeXml("&lt;a&gt; &amp;amp; &#243;&#x142; &quot;&apos;")).toBe(`<a> &amp; ół "'`);
    // Past Unicode: left as written instead of throwing.
    expect(unescapeXml("A&#x110000;B&#99999999999;")).toBe("A&#x110000;B&#99999999999;");
    expect(soapResult(mtom("Zaloguj", "abc123"), "Zaloguj")).toBe("abc123");
    expect(soapResult(mtom("Zaloguj", ""), "Zaloguj")).toBe("");
    expect(soapResult("<html/>", "Zaloguj")).toBeNull();
    expect(readDane(unescapeXml(dane([{ Nazwa: "A & B <C>", Typ: "P" }])))).toEqual([{ Nazwa: "A & B <C>", Typ: "P" }]);
  });
});

describe("gusLookup", () => {
  it("logs in, searches by NIP, reads the CEIDG report and the main PKD of a sole trader, then logs out", async () => {
    const calls = stubGus({ Zaloguj: "sid123", DaneSzukajPodmioty: dane([SEARCH_F]), DanePobierzPelnyRaport: [dane([FULL_F]), dane(PKD_F)], Wyloguj: "true" });
    expect(await gusLookup("abcde12345abcde12345", "9510001115")).toEqual({
      type: "F",
      regon: "123456785",
      legalName: "JAN TESTOWY USŁUGI",
      krs: null,
      legalForm: null,
      address: "ul. Test 1, 30-001 Kraków",
      pkd: "43.22.Z Wykonywanie instalacji wodno-kanalizacyjnych",
      website: null,
    });
    expect(calls.map((c) => c.action)).toEqual(["Zaloguj", "DaneSzukajPodmioty", "DanePobierzPelnyRaport", "DanePobierzPelnyRaport", "Wyloguj"]);
    expect(calls[0].body).toContain("<ns:pKluczUzytkownika>abcde12345abcde12345</ns:pKluczUzytkownika>");
    expect(calls.slice(1).every((c) => c.sid === "sid123")).toBe(true);
    expect(calls[2].body).toContain("BIR12OsFizycznaDzialalnoscCeidg");
    expect(calls[3].body).toContain("BIR12OsFizycznaPkd");
  });

  it("reads a legal entity's KRS number, legal form and website", async () => {
    const calls = stubGus({ Zaloguj: "sid1", DaneSzukajPodmioty: dane([SEARCH_P]), DanePobierzPelnyRaport: [dane([FULL_P]), dane(PKD_P)], Wyloguj: "true" });
    expect(await gusLookup("abcde12345abcde12345", "7251234561")).toMatchObject({
      type: "P",
      krs: "0000999001",
      legalForm: "SPÓŁKI Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
      pkd: "62.01.Z Działalność związana z oprogramowaniem",
      website: "https://www.acme-fake.pl",
    });
    expect(calls[2].body).toContain("BIR12OsPrawna<");
    expect(calls[3].body).toContain("BIR12OsPrawnaPkd");
  });

  it("an empty session id is a refused key; ErrorCode 4 is not found", async () => {
    stubGus({ Zaloguj: "" });
    await expect(gusLookup("bad-key-000000000000", "7251234561")).rejects.toMatchObject({ code: "invalid_key" });
    await expect(checkGusKey("bad-key-000000000000")).rejects.toMatchObject({ code: "invalid_key" });
    const calls = stubGus({ Zaloguj: "sid2", DaneSzukajPodmioty: dane([{ ErrorCode: "4", ErrorMessagePl: "Nie znaleziono podmiotu dla podanych kryteriów wyszukiwania." }]), Wyloguj: "true" });
    expect(await gusLookup("abcde12345abcde12345", "1112223332")).toBeNull();
    expect(calls.at(-1)?.action).toBe("Wyloguj");
  });

  it("a malformed character reference in an answer does not throw", async () => {
    stubGus({ Zaloguj: "sid4", DaneSzukajPodmioty: dane([{ ...SEARCH_P, Typ: "LP", Nazwa: "ACME &#x110000;" }]), Wyloguj: "true" });
    expect(await gusLookup("abcde12345abcde12345", "7251234561")).toMatchObject({ legalName: "ACME &#x110000;" });
  });

  it("escapes the key in the envelope", async () => {
    const calls = stubGus({ Zaloguj: "sid3", Wyloguj: "true" });
    await checkGusKey("a<b>&c");
    expect(calls[0].body).toContain("a&#60;b&#62;&#38;c");
  });
});

it("a self-closed result is an empty one, whichever way it is written", () => {
  for (const tag of ["<ZalogujResult/>", "<ns:ZalogujResult />", "<ZalogujResult></ZalogujResult>"]) expect(soapResult(`<s:Envelope xmlns:s="x"><s:Body>${tag}</s:Body></s:Envelope>`, "Zaloguj")).toBe("");
  expect(soapResult("<s:Envelope><s:Body></s:Body></s:Envelope>", "Zaloguj")).toBeNull();
});
