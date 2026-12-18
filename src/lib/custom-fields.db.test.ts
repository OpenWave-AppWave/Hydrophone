import { randomBytes, randomUUID } from "node:crypto";
import { and, eq, isNull, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { company, customField, deal, note, voiceChange, voiceProposal } from "@/db/schema";
import { createCompany, updateCompany } from "@/lib/companies";
import type { CustomEntity } from "@/lib/crm-constants";
import {
  archiveField,
  createField,
  currentCustom,
  type FieldInput,
  fieldUpdate,
  activeFields,
  archivedFields,
  moveField,
  purgeField,
  purgeOption,
  restoreField,
  saveCustom,
  setOptionArchived,
  updateField,
} from "@/lib/custom-fields";
import { db } from "@/lib/db";
import { createMember } from "@/lib/team";

const t = randomBytes(3).toString("hex");
let actor = "";
const input = (fields: Partial<FieldInput> = {}): FieldInput => ({ entity: "company", label: `Pole ${t} ${randomBytes(3).toString("hex")}`, type: "text", options: [], aiFill: false, aiHint: null, ...fields });
async function newField(fields: Partial<FieldInput> = {}) {
  const result = await createField(actor, input(fields));
  if (!result.ok) throw new Error(result.error);
  return result.id;
}
const field = async (id: string) => (await db.select().from(customField).where(eq(customField.id, id)))[0];
const newCompany = (custom?: Record<string, unknown>) => createCompany(actor, { name: `Firma ${t}`, website: null, phone: null, city: null }, db, custom);
const active = (entity: CustomEntity) => db.$count(customField, and(eq(customField.entity, entity), isNull(customField.archivedAt)));
const ai = (entity: CustomEntity) => db.$count(customField, and(eq(customField.entity, entity), isNull(customField.archivedAt), eq(customField.aiFill, true)));
// Direct inserts to reach a cap quickly; labelled with this run's tag so afterAll removes them.
const fill = (entity: CustomEntity, count: number, aiFill = false) =>
  count > 0 &&
  db.insert(customField).values(Array.from({ length: count }, (_, i) => ({ entity, label: `Fill ${t} ${aiFill ? "ai" : ""}${i}`, type: "text" as const, position: 10_000 + i, aiFill })));

beforeAll(async () => {
  const member = await createMember(`fields.${t}@db-test.example`, "Field maker", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
});

afterAll(async () => {
  await db.delete(customField).where(like(customField.label, `%${t}%`));
  await db.delete(company).where(eq(company.createdById, actor));
  await db.$client.end();
});

describe("definitions", () => {
  it("caps a record type at 15 AI-fillable and 50 active fields, also under concurrent creates", async () => {
    await fill("task", 14 - (await ai("task")), true);
    const aiRace = await Promise.all([1, 2, 3].map(() => createField(actor, input({ entity: "task", aiFill: true }))));
    expect(aiRace.filter((r) => r.ok)).toHaveLength(1);
    expect(aiRace.filter((r) => !r.ok).map((r) => !r.ok && r.error)).toEqual(["too_many_ai_fields", "too_many_ai_fields"]);
    // Without AI-fill the 16th is fine.
    await newField({ entity: "task" });

    await fill("task", 49 - (await active("task")));
    const race = await Promise.all([1, 2, 3].map(() => createField(actor, input({ entity: "task" }))));
    expect(race.filter((r) => r.ok)).toHaveLength(1);
    expect(await active("task")).toBe(50);
    expect(await createField(actor, input({ entity: "task" }))).toEqual({ ok: false, error: "too_many_fields" });
    await db.delete(customField).where(and(eq(customField.entity, "task"), like(customField.label, `%${t}%`)));
  });

  it("keeps labels unique per record type among active fields, case-insensitively; restore refuses a taken label", async () => {
    const first = await newField({ label: `Branża ${t}` });
    expect(await createField(actor, input({ label: `BRANŻA ${t}` }))).toEqual({ ok: false, error: "label_taken" });
    await newField({ entity: "person", label: `branża ${t}` });
    expect(await archiveField(first, actor)).toEqual({ ok: true });
    const second = await newField({ label: `branża ${t}` });
    expect(await restoreField(first, actor)).toEqual({ ok: false, error: "label_taken" });
    expect(await updateField(second, actor, { label: `Inna ${t}`, options: [], aiFill: false, aiHint: null })).toEqual({ ok: true });
    expect(await restoreField(first, actor)).toMatchObject({ ok: true, aiOff: false });
  });

  it("never changes type or record type; renaming a field or option rewrites no value", async () => {
    const id = await newField({ type: "select", options: [{ label: "IT" }, { label: "Handel" }] });
    const before = await field(id);
    const [it_, handel] = before.options;
    const companyId = await newCompany({ [id]: handel.id });
    const edit = fieldUpdate.parse({ label: `Sektor ${t}`, type: "number", entity: "person", options: [{ id: handel.id, label: "Handel detaliczny" }, { id: it_.id, label: "IT" }, { label: "Usługi" }], aiFill: false, aiHint: "" });
    expect(await updateField(id, actor, edit)).toEqual({ ok: true });
    const after = await field(id);
    expect(after).toMatchObject({ type: "select", entity: "company", label: `Sektor ${t}` });
    expect(after.options.map((o) => o.label)).toEqual(["Handel detaliczny", "IT", "Usługi"]);
    expect(after.options.slice(0, 2).map((o) => o.id)).toEqual([handel.id, it_.id]);
    expect(await currentCustom("company", companyId)).toEqual({ [id]: handel.id });
    // An option cannot be dropped (archive it instead), nor can two active ones share a label.
    expect(await updateField(id, actor, { ...edit, options: [{ id: handel.id, label: "Handel" }] })).toEqual({ ok: false, error: "field_changed" });
    expect(await updateField(id, actor, { ...edit, options: [...after.options.map(({ id: o, label }) => ({ id: o, label })), { label: "it" }] })).toEqual({ ok: false, error: "option_label_taken" });
  });

  it("moves a field up and down among the active ones", async () => {
    const [a, b, c] = [await newField({ entity: "deal" }), await newField({ entity: "deal" }), await newField({ entity: "deal" })];
    const order = async () => (await activeFields("deal")).map((f) => f.id).filter((id) => [a, b, c].includes(id));
    expect(await order()).toEqual([a, b, c]);
    await moveField(c, "up", actor);
    expect(await order()).toEqual([a, c, b]);
    await archiveField(c, actor);
    await moveField(b, "up", actor);
    expect(await order()).toEqual([b, a]);
    expect(await moveField(c, "up", actor)).toEqual({ ok: false, error: "not_found" });
    // Restored at the end.
    await restoreField(c, actor);
    expect(await order()).toEqual([b, a, c]);
  });

  it("caps the option labels of a record type's AI-fillable selects at 300, on create, edit and option restore", async () => {
    const opts = (n: number) => Array.from({ length: n }, (_, i) => ({ id: randomUUID(), label: `O${i}`, archived: false }));
    const used = (await activeFields("deal")).filter((f) => f.aiFill && (f.type === "select" || f.type === "multi_select")).reduce((n, f) => n + f.options.filter((o) => !o.archived).length, 0);
    await db.insert(customField).values([100, 100, 98 - used].map((n, i) => ({ entity: "deal" as const, label: `Fill ${t} opts${i}`, type: "select" as const, options: opts(n), position: 20_000 + i, aiFill: true })));
    const three = [{ label: "A" }, { label: "B" }, { label: "C" }];
    expect(await createField(actor, input({ entity: "deal", type: "multi_select", options: three, aiFill: true }))).toEqual({ ok: false, error: "too_many_ai_options" });
    // Without AI-fill the options do not count.
    await newField({ entity: "deal", type: "select", options: three });
    const id = await newField({ entity: "deal", type: "select", options: three.slice(0, 2), aiFill: true });
    const [a, b] = (await field(id)).options;
    const edit = { label: (await field(id)).label, aiFill: true, aiHint: null };
    expect(await updateField(id, actor, { ...edit, options: [a, b, { label: "C" }] })).toEqual({ ok: false, error: "too_many_ai_options" });
    expect(await setOptionArchived(id, a.id, true, actor)).toEqual({ ok: true });
    await newField({ entity: "deal", type: "select", options: [{ label: "D" }], aiFill: true });
    expect(await setOptionArchived(id, a.id, false, actor)).toEqual({ ok: false, error: "too_many_ai_options" });
    await db.delete(customField).where(and(eq(customField.entity, "deal"), like(customField.label, `%${t}%`)));
  });

  it("restores an AI-fillable field with AI-fill off once 15 are AI-fillable, values intact", async () => {
    const id = await newField({ entity: "person", aiFill: true });
    await archiveField(id, actor);
    await fill("person", 15 - (await ai("person")), true);
    expect(await restoreField(id, actor)).toMatchObject({ ok: true, aiOff: true });
    expect((await field(id)).aiFill).toBe(false);
    await db.delete(customField).where(and(eq(customField.entity, "person"), like(customField.label, `Fill ${t}%`)));
  });
});

describe("values", () => {
  it("a save replaces the active fields' values and keeps archived ones (FR-007, A8); archive and restore lose nothing", async () => {
    const [a, b] = [await newField(), await newField()];
    const companyId = await newCompany({ [a]: "x", [b]: "y" });
    expect(await currentCustom("company", companyId)).toEqual({ [a]: "x", [b]: "y" });
    await archiveField(b, actor);
    // A stale form still posting the archived field's value does not overwrite it.
    await saveCustom(db, "company", companyId, { [a]: "z", [b]: "stale" });
    expect(await currentCustom("company", companyId)).toEqual({ [a]: "z", [b]: "y" });
    await updateCompany(companyId, { name: `Firma ${t}`, website: null, phone: null, city: null }, db, {});
    expect(await currentCustom("company", companyId)).toEqual({ [b]: "y" });
    // Callers without custom values leave them untouched.
    await updateCompany(companyId, { name: `Firma ${t} 2`, website: null, phone: null, city: null });
    expect(await currentCustom("company", companyId)).toEqual({ [b]: "y" });
    expect((await archivedFields("company")).find((f) => f.id === b)?.records).toBe(1);
    await restoreField(b, actor);
    expect(await currentCustom("company", companyId)).toEqual({ [b]: "y" });
  });

  it("refuses a custom document over 64 KiB or not an object", async () => {
    const companyId = await newCompany();
    await expect(db.update(company).set({ custom: { big: "x".repeat(70_000) } }).where(eq(company.id, companyId))).rejects.toThrow();
    await expect(db.execute(sql`update company set custom = '[]'::jsonb where id = ${companyId}`)).rejects.toThrow();
  });
});

describe("purge", () => {
  it("deletes an archived field with its values and voice history in one go, logging no values", async () => {
    const id = await newField({ label: `Tajne ${t}` });
    const other = await newField();
    const [x, y] = [await newCompany({ [id]: "sekret-1", [other]: "keep" }), await newCompany({ [id]: "sekret-2" })];
    await db.insert(voiceChange).values({ recordType: "company", recordId: x, field: `cf:${id}`, before: null, after: "sekret-1", actorId: actor });
    // A waiting proposal holds a copy of a value, the value before and the field's name among the dropped ones.
    const [voice] = await db.insert(note).values({ kind: "voice", body: "x", transcriptStatus: "done", authorId: actor }).returning({ id: note.id });
    const k = `cf:${id}`;
    await db.insert(voiceProposal).values({
      noteId: voice.id,
      position: 0,
      kind: "update_company",
      targetId: x,
      payload: { values: { name: "A", [k]: "sekret-3", [`${k}:currency`]: "PLN" }, before: { [k]: "sekret-1" }, dropped: [k, "phone"] },
    });
    expect(await purgeField(id, actor, `Tajne ${t}`)).toEqual({ ok: false, error: "not_archived" });
    await archiveField(id, actor);
    expect(await purgeField(id, actor, "Tajne")).toEqual({ ok: false, error: "purge_confirm_mismatch" });
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await purgeField(id, actor, ` Tajne ${t} `)).toEqual({ ok: true, records: 2 });
    expect(log).toHaveBeenCalledOnce();
    expect(log.mock.calls[0][0]).toContain(id);
    expect(log.mock.calls[0][0]).not.toContain("sekret");
    log.mockRestore();
    expect(await currentCustom("company", x)).toEqual({ [other]: "keep" });
    expect(await currentCustom("company", y)).toEqual({});
    expect(await db.$count(voiceChange, eq(voiceChange.field, `cf:${id}`))).toBe(0);
    expect(await field(id)).toBeUndefined();
    expect((await db.select({ payload: voiceProposal.payload }).from(voiceProposal).where(eq(voiceProposal.noteId, voice.id)))[0].payload).toEqual({
      values: { name: "A" },
      before: {},
      dropped: ["phone"],
    });
    await db.delete(note).where(eq(note.id, voice.id));
  });

  it("deletes an archived option: a single select is cleared, a multi select pruned, an emptied list removed", async () => {
    const single = await newField({ type: "select", options: [{ label: "A" }, { label: "B" }] });
    const multi = await newField({ type: "multi_select", options: [{ label: "A" }, { label: "B" }] });
    const [sa, sb] = (await field(single)).options.map((o) => o.id);
    const [ma, mb] = (await field(multi)).options.map((o) => o.id);
    const one = await newCompany({ [single]: sa, [multi]: [ma, mb] });
    const two = await newCompany({ [single]: sb, [multi]: [ma] });
    expect(await purgeOption(single, sa, actor, "A")).toEqual({ ok: false, error: "not_archived" });
    expect(await setOptionArchived(single, sa, true, actor)).toEqual({ ok: true });
    expect(await setOptionArchived(multi, ma, true, actor)).toEqual({ ok: true });
    vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await purgeOption(single, sa, actor, "B")).toEqual({ ok: false, error: "purge_confirm_mismatch" });
    expect(await purgeOption(single, sa, actor, "A")).toEqual({ ok: true, records: 1 });
    expect(await purgeOption(multi, ma, actor, "A")).toEqual({ ok: true, records: 2 });
    vi.restoreAllMocks();
    expect(await currentCustom("company", one)).toEqual({ [multi]: [mb] });
    expect(await currentCustom("company", two)).toEqual({ [single]: sb });
    expect((await field(single)).options.map((o) => o.id)).toEqual([sb]);
    expect((await field(multi)).options.map((o) => o.id)).toEqual([mb]);
    // Deals are another record type: untouched by a company field.
    expect(await db.$count(deal, sql`custom ? ${single}::text`)).toBe(0);
  });

  it("an archived option restores unless an active one took its label", async () => {
    const id = await newField({ type: "select", options: [{ label: "A" }] });
    const [a] = (await field(id)).options;
    await setOptionArchived(id, a.id, true, actor);
    const current = await field(id);
    await updateField(id, actor, { label: current.label, options: [{ id: a.id, label: "A" }, { label: "a" }], aiFill: false, aiHint: null });
    expect(await setOptionArchived(id, a.id, false, actor)).toEqual({ ok: false, error: "option_label_taken" });
  });
});
