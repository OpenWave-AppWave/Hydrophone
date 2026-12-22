import { defineConfig } from "vitest/config";

// `pnpm test` runs pure unit tests; `pnpm test:db` runs the data-layer tests against the compose Postgres.
const db = process.env.VITEST_DB === "1";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: db
    ? { include: ["src/**/*.db.test.ts"], globalSetup: ["src/test/test-db.ts"], setupFiles: ["src/test/use-test-db.ts"], fileParallelism: false, testTimeout: 30_000 }
    : { include: ["src/**/*.test.ts"], exclude: ["src/**/*.db.test.ts"] },
});
