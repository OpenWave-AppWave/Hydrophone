import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { db } from "@/lib/db";

// A restarted database must not take the worker and the relay with it: vitest fails on an error nobody caught.
const admin = drizzle({ connection: { connectionString: process.env.DATABASE_URL, max: 1 } });
const pid = async (conn: Pick<typeof db, "execute">) => (await conn.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)).rows[0].pid;
const end = (id: number) => admin.execute(sql`select pg_terminate_backend(${id})`);
const pause = () => new Promise((done) => setTimeout(done, 150));

const log = vi.spyOn(console, "error").mockImplementation(() => {});
beforeAll(() => admin.execute(sql`select 1`));
afterAll(async () => {
  await admin.$client.end();
});

it("a connection the database ends while idle is replaced", async () => {
  const old = await pid(db);
  await end(old);
  await pause();
  expect(log).toHaveBeenCalledWith("database connection lost (57P01)");
  expect(await pid(db)).not.toBe(old);
});

it("one ended in the middle of a transaction fails that transaction only", async () => {
  await expect(
    db.transaction(async (tx) => {
      await end(await pid(tx));
      await pause();
      await tx.execute(sql`select 1`);
    }),
  ).rejects.toThrow();
  expect(await pid(db)).toBeGreaterThan(0);
});
