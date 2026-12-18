import { describe, expect, it } from "vitest";
import type { CustomFieldDef } from "@/lib/crm-constants";
import { checkCustom, customFormValues, customSchema, parseCustom } from "@/lib/custom-fields";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const opt = (n: number, label: string, archived = false) => ({ id: id(100 + n), label, archived });
const F = {
  text: { id: id(1), label: "Notatka", type: "text", options: [] },
  number: { id: id(2), label: "Pracownicy", type: "number", options: [] },
  money: { id: id(3), label: "Budżet", type: "money", options: [] },
  date: { id: id(4), label: "Od kiedy", type: "date", options: [] },
  select: { id: id(5), label: "Branża", type: "select", options: [opt(1, "IT"), opt(2, "Produkcja"), opt(3, "Handel", true)] },
  multi: { id: id(6), label: "Kanały", type: "multi_select", options: [opt(4, "Mail"), opt(5, "Telefon"), opt(6, "Targi", true)] },
  url: { id: id(7), label: "LinkedIn", type: "url", options: [] },
  email: { id: id(8), label: "Faktury", type: "email", options: [] },
  phone: { id: id(9), label: "Recepcja", type: "phone", options: [] },
  checkbox: { id: id(10), label: "VIP", type: "checkbox", options: [] },
} satisfies Record<string, CustomFieldDef>;
const fields: CustomFieldDef[] = Object.values(F);
const key = (f: CustomFieldDef) => `cf:${f.id}`;
const check = (values: Record<string, string>, current = {}) => checkCustom(fields, Object.fromEntries(Object.entries(values)), current);
const one = (f: CustomFieldDef, value: string, current = {}) => customSchema([f], current).shape[key(f)].safeParse(value);

describe("customSchema", () => {
  it("stores every type in its JSON shape, keyed by field id; empty values are absent", () => {
    const result = check({
      [key(F.text)]: "  Stały klient ",
      [key(F.number)]: "-12,5",
      [key(F.money)]: "12 500,50",
      [`${key(F.money)}:currency`]: "EUR",
      [key(F.date)]: "2026-12-18",
      [key(F.select)]: F.select.options[1].id,
      [key(F.multi)]: `${F.multi.options[0].id},${F.multi.options[1].id},${F.multi.options[0].id}`,
      [key(F.url)]: "linkedin.com/company/acme",
      [key(F.email)]: " Faktury@Acme.PL ",
      [key(F.phone)]: "+48 600 700 800",
      [key(F.checkbox)]: "on",
    });
    expect(result).toEqual({
      ok: true,
      values: {
        [F.text.id]: "Stały klient",
        [F.number.id]: -12.5,
        [F.money.id]: { minor: 1250050, currency: "EUR" },
        [F.date.id]: "2026-12-18",
        [F.select.id]: F.select.options[1].id,
        [F.multi.id]: [F.multi.options[0].id, F.multi.options[1].id],
        [F.url.id]: "https://linkedin.com/company/acme",
        [F.email.id]: "faktury@acme.pl",
        [F.phone.id]: "+48 600 700 800",
        [F.checkbox.id]: true,
      },
    });
    expect(check({})).toEqual({ ok: true, values: {} });
    expect(check({ [key(F.checkbox)]: "", [key(F.money)]: "", [key(F.multi)]: "" })).toEqual({ ok: true, values: {} });
  });

  it("refuses invalid values with the forms' message codes", () => {
    const result = check({
      [key(F.text)]: "x".repeat(2001),
      [key(F.number)]: "abc",
      [key(F.money)]: "-5",
      [`${key(F.money)}:currency`]: "GBP",
      [key(F.date)]: "2026-02-30",
      [key(F.select)]: id(999),
      [key(F.url)]: "javascript:alert(1)",
      [key(F.email)]: "nie-mail",
      [key(F.phone)]: "1".repeat(51),
    });
    expect(result).toEqual({
      ok: false,
      errors: {
        [key(F.text)]: "too_long",
        [key(F.number)]: "invalid_number",
        [key(F.money)]: "invalid_amount",
        [`${key(F.money)}:currency`]: "invalid_currency",
        [key(F.date)]: "invalid_date",
        [key(F.select)]: "invalid_option",
        [key(F.url)]: "invalid_website",
        [key(F.email)]: "invalid_email",
        [key(F.phone)]: "too_long",
      },
    });
  });

  it("takes only http(s) addresses", () => {
    for (const bad of ["javascript:alert(1)", "JAVASCRIPT://x", "data:text/html,x", "ftp://acme.pl"]) expect(one(F.url, bad).success, bad).toBe(false);
    expect(one(F.url, "http://acme.pl").data).toBe("http://acme.pl");
  });

  it("limits numbers to 15 significant digits and money to the deal amount limits", () => {
    expect(one(F.number, "123456789012345").data).toBe(123456789012345);
    expect(one(F.number, "0.000000000000001").data).toBe(1e-15);
    expect(one(F.number, "1234567890123456").success).toBe(false);
    expect(one(F.number, "1e5").success).toBe(false);
    expect(one(F.number, "12 000").data).toBe(12000);
    expect(one(F.money, "1000000000").data).toBe(100_000_000_000);
    expect(one(F.money, "1000000000,01").success).toBe(false);
    expect(one(F.money, "1,005").success).toBe(false);
    // No currency sent: PLN.
    expect(check({ [key(F.money)]: "10" })).toEqual({ ok: true, values: { [F.money.id]: { minor: 1000, currency: "PLN" } } });
  });

  it("accepts an archived option only when the record holds it already", () => {
    const archived = F.select.options[2].id;
    expect(one(F.select, archived).success).toBe(false);
    expect(one(F.select, archived, { [F.select.id]: archived }).data).toBe(archived);
    const gone = F.multi.options[2].id;
    expect(one(F.multi, `${F.multi.options[0].id},${gone}`).success).toBe(false);
    expect(one(F.multi, `${F.multi.options[0].id},${gone}`, { [F.multi.id]: [gone] }).data).toEqual([F.multi.options[0].id, gone]);
    // A single select takes one id.
    expect(one(F.select, `${F.select.options[0].id},${F.select.options[1].id}`).success).toBe(false);
  });

  it("ignores unknown keys and fields that are not given (archived or another record type)", () => {
    expect(check({ [`cf:${id(77)}`]: "junk", "cf:x'); drop table person; --": "x", title: "y" })).toEqual({ ok: true, values: {} });
    expect(checkCustom([F.text], { [key(F.text)]: "a", [key(F.number)]: "5" })).toEqual({ ok: true, values: { [F.text.id]: "a" } });
  });
});

describe("parseCustom and customFormValues", () => {
  it("reads repeated multi select keys and round-trips stored values through the form", () => {
    const form = new FormData();
    form.append(key(F.multi), F.multi.options[1].id);
    form.append(key(F.multi), F.multi.options[0].id);
    form.set(key(F.money), "24 000,5");
    form.set(`${key(F.money)}:currency`, "USD");
    form.set(key(F.checkbox), "true");
    form.set(key(F.number), "3.25");
    const parsed = parseCustom(fields, form);
    expect(parsed.ok && parsed.values).toEqual({
      [F.multi.id]: [F.multi.options[1].id, F.multi.options[0].id],
      [F.money.id]: { minor: 2400050, currency: "USD" },
      [F.checkbox.id]: true,
      [F.number.id]: 3.25,
    });
    const stored = parsed.ok ? parsed.values : {};
    const pl = customFormValues(fields, stored, ",");
    expect(pl).toMatchObject({ [key(F.money)]: "24000,50", [`${key(F.money)}:currency`]: "USD", [key(F.number)]: "3,25", [key(F.checkbox)]: "true", [key(F.text)]: "" });
    expect(check(pl, stored)).toEqual({ ok: true, values: stored });
    expect(check(customFormValues(fields, stored), stored)).toEqual({ ok: true, values: stored });
  });
});

describe("limits of the whole document and number round trips", () => {
  it("refuses values that would push the record's custom document past the database limit, archived values included", () => {
    const archived = { [id(50)]: "x".repeat(59_000) };
    expect(checkCustom([F.text], { [key(F.text)]: "y".repeat(2_000) }, archived)).toEqual({ ok: false, errors: { [key(F.text)]: "too_long" } });
    expect(checkCustom([F.text], { [key(F.text)]: "y".repeat(500) }, archived).ok).toBe(true);
    // The field's own old value is replaced, so it does not count.
    expect(checkCustom([F.text], { [key(F.text)]: "y".repeat(2_000) }, { [F.text.id]: "z".repeat(59_000) }).ok).toBe(true);
  });

  it("writes stored numbers without exponents, so the form takes them back unchanged", () => {
    for (const n of [1e-7, 123456789012345, -0.5, 1e14, 0.1 + 0.2]) {
      const form = customFormValues([F.number], { [F.number.id]: n }, ",");
      expect(form[key(F.number)], String(n)).not.toMatch(/e/i);
      const back = checkCustom([F.number], form);
      expect(back.ok && back.values[F.number.id], String(n)).toBe(Number(n.toPrecision(15)));
    }
    expect(customFormValues([F.number], { [F.number.id]: 1e-7 })[key(F.number)]).toBe("0.0000001");
  });
});
