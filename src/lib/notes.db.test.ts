import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { note } from "@/db/schema";
import { createCompany } from "@/lib/companies";
import { db } from "@/lib/db";
import { addNote, deleteNote, listNotes, restoreNote } from "@/lib/notes";
import { createPerson, deletePerson } from "@/lib/people";
import { createMember } from "@/lib/team";

let actor = "";
let personId = "";

beforeAll(async () => {
  const member = await createMember(`notes.${randomBytes(4).toString("hex")}@db-test.example`, "Note author", `db-test-${randomBytes(8).toString("hex")}`);
  if (!member.ok) throw new Error(member.error);
  actor = member.userId;
  const created = await createPerson(actor, { firstName: "Timeline", lastName: null, email: null, phone: null, title: null, companyId: null });
  if (!created.ok) throw new Error(created.error);
  personId = created.id;
});

afterAll(async () => {
  await db.$client.end();
});

describe("notes", () => {
  it("lists newest first with the author, and a deleted note comes back with its id and time on Undo", async () => {
    await addNote(actor, { personId }, "older");
    await addNote(actor, { personId }, "newer");
    const [newer, older] = await listNotes({ personId });
    expect([newer.body, older.body, newer.authorName]).toEqual(["newer", "older", "Note author"]);

    const deleted = await deleteNote(older.id);
    expect(deleted?.row.body).toBe("older");
    expect(deleted?.purged).toEqual([]);
    expect((await listNotes({ personId })).map((n) => n.body)).toEqual(["newer"]);
    expect(await deleteNote(older.id)).toBeNull();

    expect(await restoreNote(deleted!.row)).toBe(true);
    expect(await listNotes({ personId })).toEqual([newer, older]);
  });

  it("keeps company notes off the person's timeline and the other way round", async () => {
    const companyId = await createCompany(actor, { name: "Timeline Co", website: null, phone: null, city: null });
    await addNote(actor, { companyId }, "company only");
    expect((await listNotes({ companyId })).map((n) => n.body)).toEqual(["company only"]);
    expect((await listNotes({ personId })).map((n) => n.body)).not.toContain("company only");
  });

  it("refuses a note on a deleted parent, and Undo once the parent is gone", async () => {
    const created = await createPerson(actor, { firstName: "Brief", lastName: null, email: null, phone: null, title: null, companyId: null });
    if (!created.ok) throw new Error(created.error);
    await addNote(actor, { personId: created.id }, "x");
    const [row] = await listNotes({ personId: created.id });
    const deleted = await deleteNote(row.id);
    await deletePerson(created.id);
    expect(await addNote(actor, { personId: created.id }, "y")).toBe(false);
    expect(await restoreNote(deleted!.row)).toBe(false);
  });

  it("a note belongs to exactly one person or company", async () => {
    const companyId = await createCompany(actor, { name: "Both", website: null, phone: null, city: null });
    await expect(db.insert(note).values({ body: "both", personId, companyId, authorId: actor })).rejects.toThrow();
    await expect(db.insert(note).values({ body: "none", authorId: actor })).rejects.toThrow();
  });
});
