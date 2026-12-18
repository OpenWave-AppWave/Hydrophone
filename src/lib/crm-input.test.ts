import { describe, expect, it } from "vitest";
import { companyInput, isValidNip, MAX, noteInput, parseForm, personInput } from "./crm-input";

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

describe("personInput", () => {
  it("trims, turns empty fields into null and lower-cases the email", () => {
    expect(parseForm(personInput, form({ firstName: "  Łukasz ", lastName: " ", email: " A@Firma.pl ", companyId: "" }))).toEqual({
      ok: true,
      data: { firstName: "Łukasz", lastName: null, email: "a@firma.pl", phone: null, title: null, companyId: null },
    });
  });

  it("requires a first name and rejects long values, bad emails and bad company ids per field", () => {
    const result = parseForm(personInput, form({ firstName: " ", phone: "1".repeat(51), email: "nope", companyId: "x" }));
    expect(result).toEqual({ ok: false, errors: { firstName: "required", phone: "too_long", email: "invalid_email", companyId: "company_missing" } });
    expect(parseForm(personInput, form({ firstName: "a".repeat(200) })).ok).toBe(true);
    expect(parseForm(personInput, form({ firstName: "a".repeat(201) }))).toEqual({ ok: false, errors: { firstName: "too_long" } });
    expect(parseForm(personInput, form({ firstName: "A", email: `${"a".repeat(250)}@b.pl` }))).toEqual({ ok: false, errors: { email: "too_long" } });
  });
});

describe("companyInput website", () => {
  const website = (value: string) => {
    const result = companyInput.safeParse({ name: "Acme", website: value, phone: "", city: "" });
    return result.success ? result.data.website : result.error.issues[0].message;
  };

  it("adds https:// when the scheme is missing and keeps http(s) URLs", () => {
    expect(website("acme.pl")).toBe("https://acme.pl");
    expect(website("acme.pl:8080")).toBe("https://acme.pl:8080");
    expect(website("localhost:3000/a")).toBe("https://localhost:3000/a");
    expect(website(" http://acme.pl/o-nas ")).toBe("http://acme.pl/o-nas");
    expect(website("")).toBeNull();
  });

  it("refuses other schemes and malformed hosts", () => {
    for (const value of ["javascript:alert(1)", "ftp://acme.pl", "data:text/html,x", "https://", "acme .pl"]) expect(website(value), value).toBe("invalid_website");
    expect(website(`acme.pl/${"a".repeat(2048)}`)).toBe("too_long");
  });
});

describe("noteInput", () => {
  it("needs text and caps it at 10,000 characters", () => {
    expect(noteInput.safeParse({ body: "  \n " }).error?.issues[0].message).toBe("note_required");
    expect(noteInput.safeParse({ body: "x".repeat(10_001) }).error?.issues[0].message).toBe("too_long");
    expect(noteInput.parse({ body: " Called, wants an offer " })).toEqual({ body: "Called, wants an offer" });
  });
});

describe("NIP (013)", () => {
  const nip = (value: string) => {
    const result = parseForm(companyInput, form({ name: "Acme", nip: value }));
    return result.ok ? result.data.nip : result.errors.nip;
  };

  it("accepts checksum-valid numbers with spaces, dashes and a PL prefix", () => {
    for (const valid of ["5260250274", "5213003700", "7251234561", "9510001115", "1112223332", "1010000002", "1010000019", "2020000033"]) expect(isValidNip(valid), valid).toBe(true);
    expect(nip("725-123-45-61")).toBe("7251234561");
    expect(nip(" PL 725 123 45 61 ")).toBe("7251234561");
    expect(nip("pl7251234561")).toBe("7251234561");
    expect(nip("")).toBeNull();
  });

  it("refuses a wrong check digit, remainder 10, wrong lengths and letters", () => {
    // 1234567890: remainder 10, never valid; 7251234562: wrong check digit.
    for (const value of ["1234567890", "7251234562", "725123456", "72512345611", "72512345a1", "DE7251234561", `7251234561${" ".repeat(MAX.nip)}x`]) expect(nip(value), value).toBe("nip_invalid");
    expect(isValidNip("0000000000")).toBe(true);
    expect(isValidNip("1000000000")).toBe(false);
  });

  it("keeps the description up to 2,000 characters", () => {
    expect(parseForm(companyInput, form({ name: "Acme", description: " a ".repeat(1) })).ok).toBe(true);
    expect(parseForm(companyInput, form({ name: "Acme", description: "a".repeat(2001) }))).toEqual({ ok: false, errors: { description: "too_long" } });
  });
});
