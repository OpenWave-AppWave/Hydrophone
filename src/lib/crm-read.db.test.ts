import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { deal, note } from "@/db/schema";
import { createCompany } from "@/lib/companies";
import { dealInput, taskInput } from "@/lib/crm-input";
import { companyFacts, companyProfile, contactsOf, dealFacts, dealRows, personFacts, quietDeals, searchCrm, taskFacts, taskRows, timelineRows } from "@/lib/crm-read";
import { db } from "@/lib/db";
import { createDeal, moveDeal } from "@/lib/deals";
import { addNote } from "@/lib/notes";
import { createPerson } from "@/lib/people";
import { completeTask, createTask } from "@/lib/tasks";
import { createMember } from "@/lib/team";
import { type Sales, sales } from "@/test/sales";

// The queries the assistant, the API and the MCP server share: ids and raw values, no refs, links or formatted money.
const t = `r${randomBytes(3).toString("hex")}`;
const NOW = new Date("2026-12-19T09:00:00Z");
const nobody = randomUUID();
let me = "";
let st: Sales;
let companyId = "";
let personId = "";
let dealId = "";

const ok = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};
const newTask = async (fields: Record<string, string>) => ok(await createTask(me, taskInput.parse({ title: `Zadanie ${t}`, dueDate: "", dueTime: "", assigneeId: me, personId: "", companyId: "", dealId: "", ...fields }))).id;

beforeAll(async () => {
  me = ok(await createMember(`crm-read.${t}@db-test.example`, "Czytelnik", `db-test-${randomBytes(8).toString("hex")}`)).userId;
  st = await sales();
  companyId = await createCompany(me, { name: `Bałtyk ${t}`, website: null, phone: null, city: "Gdynia" });
  personId = ok(await createPerson(me, { firstName: "Łucja", lastName: `Kowalska${t}`, email: `lucja.${t}@db-test.example`, phone: "+48 600 100 200", title: "Prezes", companyId })).id;
  dealId = ok(await createDeal(me, dealInput.parse({ title: `Wdrożenie ${t}`, amount: "1250.50", currency: "EUR", pipelineId: st.id, stageId: st.lead, ownerId: me, companyId, personId, expectedClose: "", lostReason: "" }))).id;
});

describe("crm-read", () => {
  it("search returns ids and structured facts, best match first, within the limit and types", async () => {
    const found = await searchCrm(`Kowalskiej${t} Kowalska${t}`, ["person"]);
    expect(found[0]).toEqual({ type: "person", id: personId, label: `Łucja Kowalska${t}`, title: "Prezes", company: `Bałtyk ${t}` });
    expect(await searchCrm(`Wdrożenie ${t}`, ["deal"], 1)).toHaveLength(1);
    expect((await searchCrm(`Wdrożenie ${t}`, ["company"])).every((r) => r.type === "company")).toBe(true);
    expect(await searchCrm("!")).toEqual([]);
  });

  it("facts hold raw values and linked ids; an unknown id is null", async () => {
    expect(await personFacts(personId)).toMatchObject({ name: `Łucja Kowalska${t}`, companyId, openDeals: 1 });
    expect(await companyFacts(companyId)).toMatchObject({ name: `Bałtyk ${t}`, city: "Gdynia", openDeals: 1 });
    const d = await dealFacts(dealId);
    expect(d).toMatchObject({ amountMinor: 125_050, currency: "EUR", stageId: st.lead, personId, contact: `Łucja Kowalska${t}` });
    expect(d!.stages.map((s) => s.id)).toContain(st.won);
    const id = await newTask({ dealId, dueDate: "2026-12-19", dueTime: "10:30" });
    expect(await taskFacts(id)).toMatchObject({ time: "10:30", doneAt: null, about: { type: "deal", id: dealId, label: `Wdrożenie ${t}` } });
    expect(await Promise.all([personFacts(nobody), companyFacts(nobody), dealFacts(nobody), taskFacts(nobody), companyProfile(nobody)])).toEqual([null, null, null, null, null]);
  });

  it("task windows follow the Warsaw day, for a member or a record", async () => {
    await newTask({ personId, dueDate: "2026-12-18" });
    expect((await taskRows({ assigneeId: me }, "overdue", NOW)).count).toBe(1);
    expect((await taskRows({ assigneeId: me }, "today", NOW)).count).toBe(1);
    const about = await taskRows({ about: { type: "person", id: personId } }, "all_open", NOW);
    expect(about.rows.map((r) => r.about)).toEqual([`Łucja Kowalska${t}`]);
  });

  it("the count covers every deal, the rows only the limit; totals stay per currency", async () => {
    ok(await createDeal(me, dealInput.parse({ title: `Druga ${t}`, amount: "100", currency: "PLN", pipelineId: st.id, stageId: st.lead, ownerId: me, companyId, personId: "", expectedClose: "", lostReason: "" })));
    const list = await dealRows(eq(deal.companyId, companyId), "recent", 1);
    expect(list.count).toBe(2);
    expect(list.rows).toHaveLength(1);
    expect(list.totals).toEqual([{ currency: "EUR", amountMinor: 125_050 }, { currency: "PLN", amountMinor: 10_000 }]);
  });

  it("the timeline joins notes, done tasks and stage changes, never the analysis; the full text comes back", async () => {
    const long = "ą".repeat(1_000);
    await addNote(me, { dealId }, long);
    await completeTask(await newTask({ dealId, title: `Zrobione ${t}` }), me);
    await moveDeal(dealId, st.proposal, me);
    await db.insert(note).values({ dealId, kind: "analysis", body: null });
    const rows = await timelineRows({ type: "deal", id: dealId });
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["note", "task_done", "stage"]));
    expect(rows.find((r) => r.kind === "note")!.text).toBe(long);
    expect(await timelineRows({ type: "deal", id: dealId }, 2)).toHaveLength(2);
  });

  it("quiet deals leave out those with a recent note; contacts are the company's people", async () => {
    const quiet = await quietDeals(me, new Date(), 14);
    expect(quiet.map((d) => d.title)).toEqual([`Druga ${t}`]);
    expect((await contactsOf(companyId)).map((p) => p.id)).toEqual([personId]);
  });
});
