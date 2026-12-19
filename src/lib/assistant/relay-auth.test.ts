import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { signRelayRequest, verifyRelayRequest } from "@/lib/assistant/relay-auth";

const ID = "11111111-1111-4111-8111-111111111111";
const NOW = 1_800_000_000_000;
const PUBLIC = "crm.example.com";
const body = (seq: number, extra: Record<string, unknown> = {}) => JSON.stringify({ op: "turn", memberId: "m1", seq, text: "tak", ...extra });
const headers = (signature: string, more: Record<string, string> = {}) => new Headers({ "x-relay-signature": signature, host: "web:3000", "x-forwarded-for": "172.18.0.5", "x-forwarded-host": "web:3000", ...more });

beforeAll(() => {
  process.env.ENCRYPTION_KEYS = `k2:${randomBytes(32).toString("base64")},k1:${randomBytes(32).toString("base64")}`;
});

describe("relay signing (SR-001, SC-007)", () => {
  it("accepts a fresh signature over the id, seq and body, with Next.js's own forwarded headers", () => {
    const raw = body(3);
    expect(verifyRelayRequest(headers(signRelayRequest(ID, 3, raw, NOW)), ID, raw, PUBLIC, NOW)).toEqual({ seq: 3 });
  });

  it("refuses a tampered body, another conversation, another seq and a wrong key", () => {
    const raw = body(3);
    const signature = signRelayRequest(ID, 3, raw, NOW);
    expect(verifyRelayRequest(headers(signature), ID, body(3, { text: "nie" }), PUBLIC, NOW)).toBeNull();
    expect(verifyRelayRequest(headers(signature), "22222222-2222-4222-8222-222222222222", raw, PUBLIC, NOW)).toBeNull();
    expect(verifyRelayRequest(headers(signature), ID, body(4), PUBLIC, NOW)).toBeNull();
    const keys = process.env.ENCRYPTION_KEYS;
    process.env.ENCRYPTION_KEYS = `k9:${randomBytes(32).toString("base64")}`;
    expect(verifyRelayRequest(headers(signature), ID, raw, PUBLIC, NOW)).toBeNull();
    process.env.ENCRYPTION_KEYS = keys;
    expect(verifyRelayRequest(headers(signature), ID, raw, PUBLIC, NOW)).toEqual({ seq: 3 });
  });

  it("refuses signatures more than 60 s off", () => {
    const raw = body(1);
    expect(verifyRelayRequest(headers(signRelayRequest(ID, 1, raw, NOW - 61_000)), ID, raw, PUBLIC, NOW)).toBeNull();
    expect(verifyRelayRequest(headers(signRelayRequest(ID, 1, raw, NOW + 61_000)), ID, raw, PUBLIC, NOW)).toBeNull();
    expect(verifyRelayRequest(headers(signRelayRequest(ID, 1, raw, NOW - 59_000)), ID, raw, PUBLIC, NOW)).toEqual({ seq: 1 });
  });

  it("refuses requests through a proxy or from a browser, and the public host", () => {
    const raw = body(1);
    const signature = signRelayRequest(ID, 1, raw, NOW);
    for (const more of [{ forwarded: "for=1.2.3.4" } as Record<string, string>, { "x-real-ip": "1.2.3.4" }, { "x-forwarded-server": "traefik" }, { origin: "https://crm.example.com" }, { cookie: "a=b" }, { "x-forwarded-for": "1.2.3.4, 172.18.0.2" }, { host: PUBLIC }]) {
      expect(verifyRelayRequest(headers(signature, more), ID, raw, PUBLIC, NOW), JSON.stringify(more)).toBeNull();
    }
  });

  it("refuses malformed headers and bodies without a positive integer seq", () => {
    const raw = body(1);
    for (const value of ["", "t=1,v1=zz", `v1=${"a".repeat(64)},t=1`, `t=${NOW / 1000},v1=${"a".repeat(63)}`]) expect(verifyRelayRequest(headers(value), ID, raw, PUBLIC, NOW)).toBeNull();
    for (const bad of ["not json", JSON.stringify({ seq: 0 }), JSON.stringify({ seq: 1.5 }), JSON.stringify({ seq: "1" })]) expect(verifyRelayRequest(headers(signRelayRequest(ID, 1, bad, NOW)), ID, bad, PUBLIC, NOW)).toBeNull();
  });
});
