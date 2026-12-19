import { randomBytes } from "node:crypto";
import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { company, person } from "@/db/schema";
import { db } from "@/lib/db";
import { searchRecords } from "@/lib/extraction/read";

// A tag of letters only: the search matches names, and names here must not match other tests' records.
const t = randomBytes(4).toString("hex").replace(/\d/g, (d) => "ghijklmnop"[Number(d)]);
const people: string[] = [];
let companyId = "";

beforeAll(async () => {
  const rows = await db
    .insert(person)
    .values([
      ...Array.from({ length: 25 }, (_, i) => ({ firstName: `Szuk${t}`, lastName: `Nr${String(i).padStart(2, "0")}` })),
      { firstName: "Proc", lastName: `50%_${t}` },
      { firstName: "Proc", lastName: `50ab${t}` },
      { firstName: "Back", lastName: `a\\b${t}` },
    ])
    .returning({ id: person.id });
  people.push(...rows.map((r) => r.id));
  [{ id: companyId }] = await db.insert(company).values({ name: `Szuk${t} Firma` }).returning({ id: company.id });
});

afterAll(async () => {
  await db.delete(person).where(inArray(person.id, people));
  await db.delete(company).where(inArray(company.id, [companyId]));
  await db.$client.end();
});

describe("record picker search (006)", () => {
  it("returns at most the limit, of the asked type only, names starting with the query first", async () => {
    const hits = await searchRecords(["person"], `szuk${t}`);
    expect(hits).toHaveLength(20);
    expect(hits.every((h) => h.type === "person" && h.label.startsWith(`Szuk${t} Nr`))).toBe(true);
    expect(hits.map((h) => h.label)).toEqual([...hits.map((h) => h.label)].sort());
    expect(await searchRecords(["person"], `szuk${t}`, 5)).toHaveLength(5);
    expect(await searchRecords(["company"], `szuk${t}`)).toEqual([{ type: "company", id: companyId, label: `Szuk${t} Firma` }]);
    expect(await searchRecords(["deal"], `szuk${t}`)).toEqual([]);
    const both = await searchRecords(["person", "company"], `szuk${t}`, 6);
    expect(both.filter((h) => h.type === "company")).toHaveLength(1);
    expect(both.length).toBeLessThanOrEqual(6);
  });

  it("matches %, _ and \\ literally", async () => {
    expect((await searchRecords(["person"], `50%_${t}`)).map((h) => h.label)).toEqual([`Proc 50%_${t}`]);
    expect((await searchRecords(["person"], `50__${t}`)).map((h) => h.label)).toEqual([]);
    expect((await searchRecords(["person"], `50%${t}`)).map((h) => h.label)).toEqual([]);
    expect((await searchRecords(["person"], `a\\b${t}`)).map((h) => h.label)).toEqual([`Back a\\b${t}`]);
  });

  it("asks nothing for fewer than 2 characters", async () => {
    expect(await searchRecords(["person", "company", "deal"], " s ")).toEqual([]);
    expect(await searchRecords([], `szuk${t}`)).toEqual([]);
  });
});
