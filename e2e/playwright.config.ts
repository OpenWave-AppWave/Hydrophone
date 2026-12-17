import { defineConfig } from "@playwright/test";

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  outputDir: "./results",
  globalSetup: "./global-setup.ts",
  // The whole stack (web, worker, Postgres, GreenMail) runs on the same machine as the browsers, next to the other
  // Ocean apps' stacks: more parallel browsers only slow the server past the 5 s expectations (sign-in hashing, SMTP).
  workers: 4,
  use: { baseURL: process.env.BASE_URL ?? "http://localhost:3003" },
});
