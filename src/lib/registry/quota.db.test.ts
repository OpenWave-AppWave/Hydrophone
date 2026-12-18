import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registryQuota } from "@/db/schema";
import { db } from "@/lib/db";
import { claimVatCall } from "@/lib/registry/lookup";

// Days far from today, so the stack's own VAT list counter is untouched. 22:30 UTC on 1 March is 23:30 in Warsaw.
const DAY = new Date("2098-03-01T22:30:00Z");
const NEXT = new Date("2098-03-01T23:30:00Z");
const RACE = new Date("2098-04-01T10:00:00Z");
const DAYS = ["2098-03-01", "2098-03-02", "2098-04-01"];

beforeAll(() => db.delete(registryQuota).where(inArray(registryQuota.day, DAYS)));
afterAll(async () => {
  await db.delete(registryQuota).where(inArray(registryQuota.day, DAYS));
  await db.$client.end();
});

describe("VAT list daily cap (SR-012)", () => {
  it("allows 90 calls per Warsaw day, refuses the 91st, starts again the next day and survives a new pool", async () => {
    for (let i = 1; i <= 89; i++) expect(await claimVatCall(db, DAY)).toBe(true);
    // A restart: another connection pool sees the same count.
    const other = drizzle({ connection: { connectionString: process.env.DATABASE_URL } });
    try {
      expect(await claimVatCall(other, DAY)).toBe(true);
      expect(await claimVatCall(other, DAY)).toBe(false);
    } finally {
      await other.$client.end();
    }
    expect(await claimVatCall(db, DAY)).toBe(false);
    expect(await claimVatCall(db, NEXT)).toBe(true);
    const rows = await db.select().from(registryQuota).where(inArray(registryQuota.day, DAYS));
    expect(Object.fromEntries(rows.map((r) => [r.day, r.vatCalls]))).toEqual({ "2098-03-01": 90, "2098-03-02": 1 });
  });

  it("two claims at 89 at once: exactly one passes", async () => {
    await db.insert(registryQuota).values({ day: "2098-04-01", vatCalls: 89 });
    const other = drizzle({ connection: { connectionString: process.env.DATABASE_URL } });
    try {
      const results = await Promise.all([claimVatCall(db, RACE), claimVatCall(other, RACE)]);
      expect(results.filter(Boolean)).toHaveLength(1);
    } finally {
      await other.$client.end();
    }
  });
});
