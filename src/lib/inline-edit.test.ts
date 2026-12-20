import { describe, expect, it } from "vitest";
import type { CustomField } from "@/lib/custom-fields";
import { checkCustom } from "@/lib/custom-fields";
import { companyInput, dealInput, personInput, taskInput } from "@/lib/crm-input";
import { formValues } from "@/lib/extraction/context";
import { BUILT_INS } from "@/lib/views/fields";
import { INLINE_TYPES, parseFieldInput, unitFor, unitForColumn } from "@/lib/inline-edit";

const field = (id: string, entity: CustomField["entity"], type: CustomField["type"], extra: Partial<CustomField> = {}): CustomField => ({
  id,
  entity,
  label: type,
  type,
  options: type === "select" || type === "multi_select" ? [{ id: "o1", label: "A", archived: false }, { id: "o2", label: "B", archived: false }] : [],
  position: 0,
  aiFill: false,
  aiHint: null,
  archivedAt: null,
  ...extra,
});
const TYPES = ["text", "url", "email", "phone", "number", "money", "date", "select", "multi_select", "checkbox"] as const;
const PERSON_FIELDS = TYPES.map((t, i) => field(`00000000-0000-4000-8000-00000000000${i}`, "person", t));
const COMPANY_FIELD = field("00000000-0000-4000-8000-0000000000c1", "company", "text");
const ARCHIVED = field("00000000-0000-4000-8000-0000000000a1", "person", "text", { archivedAt: new Date() });
const ID = "00000000-0000-4000-8000-000000000001";

describe("the unit catalog (SR-002)", () => {
  it("refuses every forbidden name and foreign or archived custom fields (AC-1)", () => {
    const forbidden = { person: ["createdAt", "updatedAt", "createdById", "custom", "firstName", "__proto__", "constructor", "toString"], company: ["nip", "regon", "krs", "legalName", "legalForm", "pkd", "registeredAddress", "vatStatus", "registrySources", "registryCheckedAt", "people", "descriptionSources"], deal: ["pipelineId", "stageId", "stageKind", "closedAt", "amountMinor", "currency"], task: ["doneAt", "status", "dueDate", "personId", "createdAt"] };
    for (const [type, names] of Object.entries(forbidden)) for (const name of names) expect(unitFor(type as "person", name, PERSON_FIELDS)).toBeNull();
    expect(unitFor("company", `cf:${PERSON_FIELDS[0].id}`, [...PERSON_FIELDS, COMPANY_FIELD])).toBeNull();
    expect(unitFor("person", `cf:${ARCHIVED.id}`, [ARCHIVED])).toBeNull();
    expect(unitFor("person", "cf:00000000-0000-4000-8000-0000000000ff", PERSON_FIELDS)).toBeNull();
    expect(unitFor("company", `cf:${COMPANY_FIELD.id}`, [COMPANY_FIELD])?.keys).toEqual([`cf:${COMPANY_FIELD.id}`]);
    expect(unitFor("person", `cf:${PERSON_FIELDS[5].id}`, PERSON_FIELDS)?.keys).toEqual([`cf:${PERSON_FIELDS[5].id}`, `cf:${PERSON_FIELDS[5].id}:currency`]);
  });

  it("maps every editable list column and none of the others", () => {
    const editable = { person: ["companyId", "email", "phone", "title"], company: ["city", "website", "phone", "description"], deal: ["amount", "companyId", "personId", "ownerId", "expectedClose", "lostReason"], task: ["dueDate", "assigneeId", "record"] };
    for (const type of INLINE_TYPES) {
      for (const column of Object.keys(BUILT_INS[type])) expect([column, unitForColumn(type, column, [])]).toEqual([column, editable[type].includes(column) ? (column === "dueDate" ? "due" : column) : null]);
    }
    expect(unitForColumn("person", `cf:${PERSON_FIELDS[0].id}`, PERSON_FIELDS)).toBe(`cf:${PERSON_FIELDS[0].id}`);
  });
});

describe("the input schema (SR-003)", () => {
  const input = { type: "company", id: ID, field: "city", loaded: { city: "" }, value: { city: "Gdynia" } };
  it("accepts a well-formed save", () => expect(parseFieldInput(input).ok).toBe(true));
  it("refuses malformed ids, types, extra keys and oversize strings (AC-2, AC-4)", () => {
    expect(parseFieldInput({ ...input, id: "1" })).toEqual({ ok: false, error: "not_found" });
    expect(parseFieldInput({ ...input, type: "user" })).toEqual({ ok: false, error: "not_found" });
    expect(parseFieldInput({ ...input, force: true })).toEqual({ ok: false, error: "not_found" });
    expect(parseFieldInput({ ...input, field: "x".repeat(65) })).toEqual({ ok: false, error: "not_found" });
    expect(parseFieldInput({ ...input, value: { city: "x".repeat(8_001) } })).toEqual({ ok: false, error: "too_long" });
    expect(parseFieldInput({ ...input, value: { city: 1 } })).toEqual({ ok: false, error: "not_found" });
    expect(parseFieldInput({ ...input, loaded: undefined })).toEqual({ ok: false, error: "not_found" });
  });
});

describe("formValues round trip (SE-2)", () => {
  it("built-in units parse back to the stored values", () => {
    const person = { firstName: "Jan", lastName: "Kowalski", email: "jan@acme.pl", phone: "+48 600", title: "CEO", companyId: ID, custom: {} };
    expect(personInput.parse(formValues("person", person, []))).toEqual({ firstName: "Jan", lastName: "Kowalski", email: "jan@acme.pl", phone: "+48 600", title: "CEO", companyId: ID });
    const company = { name: "Acme", website: "https://acme.pl", phone: null, city: "Gdańsk", nip: null, description: "x\ny", custom: {} };
    expect(companyInput.parse(formValues("company", company, []))).toEqual({ name: "Acme", website: "https://acme.pl", phone: null, city: "Gdańsk", nip: null, description: "x\ny" });
    const deal = { title: "D", amountMinor: 2_400_050, currency: "EUR", pipelineId: ID, stageId: ID, ownerId: "u1", companyId: null, personId: null, expectedClose: "2027-01-31", lostReason: null, custom: {} };
    expect(dealInput.parse(formValues("deal", deal, []))).toEqual({ title: "D", amount: 2_400_050, currency: "EUR", pipelineId: ID, stageId: ID, ownerId: "u1", companyId: null, personId: null, expectedClose: "2027-01-31", lostReason: null });
    const task = { title: "T", dueDate: "2027-01-31", dueTime: "09:30:00", assigneeId: null, personId: null, companyId: null, dealId: ID, custom: {} };
    expect(formValues("task", task, [])).toMatchObject({ dueTime: "09:30" });
    expect(taskInput.parse(formValues("task", task, []))).toEqual({ title: "T", dueDate: "2027-01-31", dueTime: "09:30", assigneeId: null, personId: null, companyId: null, dealId: ID });
  });

  it("every custom type parses back to the stored value", () => {
    const custom = Object.fromEntries(PERSON_FIELDS.map((f) => [f.id, { text: "t", url: "https://a.pl", email: "a@b.pl", phone: "1", number: 12.5, money: { minor: 1050, currency: "EUR" }, date: "2027-01-01", select: "o1", multi_select: ["o2", "o1"], checkbox: true }[f.type]]));
    const form = formValues("person", { firstName: "x", custom }, PERSON_FIELDS);
    for (const f of PERSON_FIELDS) {
      const u = unitFor("person", `cf:${f.id}`, PERSON_FIELDS)!;
      expect(checkCustom([f], Object.fromEntries(u.keys.map((k) => [k, form[k]])), custom)).toEqual({ ok: true, values: { [f.id]: custom[f.id] } });
    }
  });
});
