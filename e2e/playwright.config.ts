import { defineConfig } from "@playwright/test";

// Speech and AI settings are instance-wide: the specs that change them run one after the other (voice after providers),
// next to everything else.
const SETTINGS_SPECS = ["ai-providers.spec.ts", "voice-notes.spec.ts"];

// Lives with the specs to keep the project root for files tools require there.
export default defineConfig({
  testDir: ".",
  outputDir: "./results",
  globalSetup: "./global-setup.ts",
  // The whole stack (web, worker, Postgres, GreenMail) runs on the same machine as the browsers, next to the other
  // Ocean apps' stacks: more parallel browsers only slow the server past the 5 s expectations (sign-in hashing, SMTP).
  workers: 4,
  use: { baseURL: process.env.BASE_URL ?? "http://localhost:3003" },
  projects: [
    { name: "app", testIgnore: SETTINGS_SPECS },
    { name: "providers", testMatch: "ai-providers.spec.ts" },
    {
      name: "voice",
      testMatch: "voice-notes.spec.ts",
      dependencies: ["providers"],
      // Chromium's fake microphone (a steady tone) with the permission granted.
      use: { permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } },
    },
  ],
});
