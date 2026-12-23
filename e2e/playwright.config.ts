import { defineConfig } from "@playwright/test";

// Speech and AI settings are instance-wide: the specs that change them run one after the other (providers, voice,
// voice-crm, live voice, insights, research, custom-fields: AI-fillable fields change every extraction's schema), next
// to everything else.
const SETTINGS_SPECS = ["ai-providers.spec.ts", "voice-notes.spec.ts", "voice-to-crm.spec.ts", "live-voice.spec.ts", "voice-assistant.spec.ts", "voice-realtime.spec.ts", "sales-insights.spec.ts", "company-research.spec.ts", "custom-fields.spec.ts"];
// Saved views add pipelines for a while, which turns the board's pipeline tabs into a select for the specs that count
// them: they run after the main project. The page-width check runs there too, once the other specs' records exist.
// The mail server spec stops and starts the one server that the invite, reset and task specs send through.
const AFTER_APP = ["mail-server.spec.ts", "saved-views.spec.ts", "responsive.spec.ts", "inline-edit.spec.ts"];
// Push reminders need the new headless mode: the default headless shell reports notifications as denied (research.md).
// They run after the settings chain: started at once, they take a worker from the main project and move a11y's /voice
// audit into the voice specs' transcriptions (the team-wide inbox refreshes every 4 s while one is pending).
const PUSH = ["push-reminders.spec.ts"];
const FAKE_MICROPHONE = { permissions: ["microphone"], launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] } };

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
    { name: "app", testIgnore: [...SETTINGS_SPECS, ...AFTER_APP, ...PUSH] },
    { name: "push", testMatch: PUSH, dependencies: ["custom-fields"], use: { channel: "chromium", permissions: ["notifications"] } },
    { name: "views", testMatch: AFTER_APP, dependencies: ["app"] },
    { name: "providers", testMatch: "ai-providers.spec.ts" },
    {
      name: "voice",
      testMatch: "voice-notes.spec.ts",
      dependencies: ["providers"],
      // Chromium's fake microphone (a steady tone) with the permission granted.
      use: FAKE_MICROPHONE,
    },
    { name: "voice-crm", testMatch: "voice-to-crm.spec.ts", dependencies: ["voice"], use: FAKE_MICROPHONE },
    // One linear chain, so no two settings-changing specs ever run at once:
    // providers → voice → voice-crm → live-voice → assistant → realtime → insights → research → custom-fields → push.
    // 011: live voice sets the live minutes and the fake realtime scripts.
    { name: "live-voice", testMatch: "live-voice.spec.ts", dependencies: ["voice-crm"], use: FAKE_MICROPHONE },
    // 014: the assistant sets the AI functions, live minutes and its turns, and speaks into the fake realtime sockets.
    { name: "assistant", testMatch: "voice-assistant.spec.ts", dependencies: ["live-voice"], use: FAKE_MICROPHONE },
    // 015: the assistant's fast mode: the engine setting and the fake realtime model's scripts.
    { name: "realtime", testMatch: "voice-realtime.spec.ts", dependencies: ["assistant"], use: FAKE_MICROPHONE },
    // 012: the speech-to-text function (diarized recordings) and analyses read the instance-wide settings too.
    { name: "insights", testMatch: "sales-insights.spec.ts", dependencies: ["realtime"], use: FAKE_MICROPHONE },
    // 013: company research saves the instance-wide LLM, GUS key and web research switch.
    { name: "research", testMatch: "company-research.spec.ts", dependencies: ["insights"] },
    { name: "custom-fields", testMatch: "custom-fields.spec.ts", dependencies: ["research"], use: FAKE_MICROPHONE },
  ],
});
