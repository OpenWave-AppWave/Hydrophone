import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

// DATABASE_URL of the compose database on localhost:5435.
process.loadEnvFile(".env");

const NAME = "hydrophone_test";
/** The tests' own database next to the app's: what they leave behind must not reach the e2e specs or the local app. */
export const testUrl = (url: string) => Object.assign(new URL(url), { pathname: `/${NAME}` }).href;

/** A new, migrated database for every run. */
export default async function setup() {
  const url = process.env.DATABASE_URL!;
  const main = drizzle({ connection: { connectionString: url } });
  await main.execute(sql.raw(`drop database if exists ${NAME} with (force)`));
  await main.execute(sql.raw(`create database ${NAME}`));
  await main.$client.end();
  const fresh = drizzle({ connection: { connectionString: testUrl(url) } });
  await migrate(fresh, { migrationsFolder: "drizzle" });
  await fresh.$client.end();
}
