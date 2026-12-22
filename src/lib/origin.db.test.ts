import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { deal, person, task, voiceChange } from "@/db/schema";
import { dealInput, taskInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal, dealTimeline, moveDeal, stageChanges } from "@/lib/deals";
import { voiceChangesFor } from "@/lib/extraction/read";
import { addNote, deleteNote, listNotes, restoreNote } from "@/lib/notes";
import type { Actor } from "@/lib/origin";
import { createPerson } from "@/lib/people";
import { completeTask, createTask } from "@/lib/tasks";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";

// 017: changes made by a key, a connected app or an AI client, with and without a member.
const t = `o${randomBytes(3).toString("hex")}`;
const app: Actor = { memberId: null, origin: { kind: "connection", id: randomUUID(), name: "MailOcean" } };
let me = "";
let st: Sales;
let personId = "";
let dealId = "";

const ok = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};

beforeAll(async () => {
  me = ok(await createMember(`origin.${t}@db-test.example`, "Potwierdzająca", `db-test-${randomBytes(8).toString("hex")}`)).userId;
  st = await sales();
  personId = ok(await createPerson(app, { firstName: "Ewa", lastName: t, email: null, phone: null, title: null, companyId: null })).id;
  dealId = ok(await createDeal(app, dealInput.parse({ title: `Lead ${t}`, amount: "", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: "", companyId: "", personId, expectedClose: "", lostReason: "" }))).id;
});

describe("origin", () => {
  it("an app creates records without naming a member; the stage history names the app", async () => {
    const [[p], [d]] = await Promise.all([db.select({ by: person.createdById }).from(person).where(eq(person.id, personId)), db.select({ by: deal.createdById }).from(deal).where(eq(deal.id, dealId))]);
    expect([p.by, d.by]).toEqual([null, null]);
    expect(await stageChanges(dealId)).toMatchObject([{ toStageId: st.lead, actorId: null, actorName: null, originKind: "connection", originName: "MailOcean" }]);
  });

  it("a confirmed AI proposal names both the client and the member; a member's own move has no origin", async () => {
    ok(await moveDeal(dealId, st.qualified, { memberId: me, origin: { kind: "mcp", id: randomUUID(), name: "Claude" } }));
    ok(await moveDeal(dealId, st.proposal, me));
    expect((await stageChanges(dealId)).slice(0, 2)).toMatchObject([
      { toStageId: st.proposal, actorId: me, originKind: null, originName: null },
      { toStageId: st.qualified, actorId: me, actorName: "Potwierdzająca", originKind: "mcp", originName: "Claude" },
    ]);
  });

  it("notes and done tasks carry the origin; a long name is cut; Undo of a deletion keeps it", async () => {
    const key: Actor = { memberId: null, origin: { kind: "api_key", id: randomUUID(), name: "k".repeat(300) } };
    const noteId = await addNote(key, { dealId }, "Z API");
    const taskId = ok(await createTask(key, taskInput.parse({ title: `Zadanie ${t}`, dueDate: "", dueTime: "", assigneeId: "", personId: "", companyId: "", dealId }))).id;
    expect(await completeTask(taskId, key)).toBe(true);
    const [done] = await db.select({ createdBy: task.createdById, doneBy: task.doneById }).from(task).where(eq(task.id, taskId));
    expect(done).toEqual({ createdBy: null, doneBy: null });
    const rows = await listNotes({ dealId });
    expect(rows.map((r) => [r.kind, r.authorId, r.originKind, r.originName?.length])).toEqual(expect.arrayContaining([["note", null, "api_key", 200], ["task_done", null, "api_key", 200]]));
    const deleted = await deleteNote(noteId as string);
    expect(await restoreNote(deleted!.row)).toBe(true);
    expect((await dealTimeline(dealId)).find((e) => e.id === noteId)).toMatchObject({ originKind: "api_key" });
  });

  it("the database refuses half an origin, and a source that does not match one", async () => {
    const row = { recordType: "person" as const, recordId: personId, field: null };
    const origin = { originKind: "connection" as const, originId: randomUUID(), originName: "MailOcean" };
    await expect(db.insert(voiceChange).values({ ...row, source: "connection", originKind: "connection" })).rejects.toThrow();
    await expect(db.insert(voiceChange).values({ ...row, source: "connection" })).rejects.toThrow();
    await expect(db.insert(voiceChange).values({ ...row, source: "inline", ...origin })).rejects.toThrow();
    await expect(db.insert(voiceChange).values({ ...row, source: "mcp", ...origin })).rejects.toThrow();
    await db.insert(voiceChange).values({ ...row, source: "connection", ...origin });
    expect(await voiceChangesFor(personId)).toMatchObject([{ source: "connection", actorName: null, originName: "MailOcean" }]);
  });
});
