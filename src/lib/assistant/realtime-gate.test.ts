import { beforeEach, describe, expect, it, vi } from "vitest";
import { realtimeAvailable, realtimeListed } from "@/lib/assistant/realtime-gate";
import type * as providers from "@/lib/ai/providers";
import * as liveSettings from "@/lib/live/settings";

const answers = vi.hoisted(() => ({ models: [] as string[], zdr: [] as { model_id: string; provider_name: string }[], fail: new Set<string>(), minutes: 60 as number | null, calls: [] as string[] }));

vi.mock("@/lib/ai/providers", async (original) => ({
  ...(await original<typeof providers>()),
  aiRequest: vi.fn(async (_target: unknown, path: string) => {
    answers.calls.push(path);
    if (answers.fail.has(path)) throw new Error("unreachable");
    const body = path.includes("realtime/models") ? { data: answers.models.map((id) => ({ id })) } : { data: answers.zdr };
    return new Response(JSON.stringify(body));
  }),
}));
vi.mock("@/lib/ai/settings", () => ({ providerKey: vi.fn(async () => ({ key: answers.minutes === -1 ? null : "sk-or-v1-gate" })) }));
vi.mock("@/lib/live/settings", async (original) => ({ ...(await original<typeof liveSettings>()), liveVoiceSetting: vi.fn(async () => ({ minutesPerDay: answers.minutes, allowNonZdr: false })) }));

const MODELS = "/../alpha/realtime/models";
const listed = [
  { model_id: "elevenlabs/scribe-v3-live", provider_name: "ElevenLabs" },
  { model_id: "openai/gpt-realtime-2.1", provider_name: "Azure" },
];

let key = 0;
beforeEach(() => {
  answers.models = ["openai/gpt-realtime-2.1"];
  answers.zdr = listed;
  answers.fail = new Set();
  answers.minutes = 60;
  answers.calls = [];
});

describe("realtime gate (FR-002)", () => {
  it("passes with the key, the model listed, its Azure endpoint ZDR-listed, Scribe allowed and minutes", async () => {
    expect(await realtimeAvailable()).toEqual({ ok: true, key: "sk-or-v1-gate" });
  });

  it("names the first failed check", async () => {
    answers.minutes = -1;
    expect(await realtimeAvailable()).toEqual({ ok: false, reason: "no_key" });
    answers.minutes = 0;
    expect(await realtimeAvailable()).toEqual({ ok: false, reason: "live_off" });
  });

  it("needs the Azure endpoint: the model under another provider is not ZDR", async () => {
    // A fresh key: the parsed ZDR list is cached per key for 10 minutes.
    const k = `sk-or-v1-zdr-${++key}`;
    answers.zdr = [listed[0], { model_id: "openai/gpt-realtime-2.1", provider_name: "OpenAI" }];
    expect(await liveSettings.zdrListed(k, "openai/gpt-realtime-2.1", /^azure$/i)).toBe(false);
    expect(await liveSettings.zdrListed(k, "elevenlabs/scribe-v3-live", /^elevenlabs$/i)).toBe(true);
  });

  it("caches a listed model per key for 10 minutes, never a failure or an absence", async () => {
    const k = `sk-or-v1-list-${++key}`;
    answers.fail.add(MODELS);
    expect(await realtimeListed(k, 0)).toBe(false);
    answers.fail.clear();
    answers.models = [];
    expect(await realtimeListed(k, 1)).toBe(false);
    answers.models = ["openai/gpt-realtime-2.1"];
    expect(await realtimeListed(k, 2)).toBe(true);
    const calls = answers.calls.filter((p) => p === MODELS).length;
    expect(await realtimeListed(k, 599_000)).toBe(true);
    expect(answers.calls.filter((p) => p === MODELS).length).toBe(calls);
    expect(await realtimeListed(k, 700_000)).toBe(true);
    expect(answers.calls.filter((p) => p === MODELS).length).toBe(calls + 1);
  });
});
