import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { config, connectSources, contentSecurityPolicy, proxy } from "./proxy";

const SESSION = { cookie: "better-auth.session_token=abc.def" };
const request = (path: string, headers: Record<string, string> = SESSION) => new NextRequest(`http://localhost:3003${path}`, { headers });
const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `));

describe("proxy matcher", () => {
  const matches = (path: string) => new RegExp(`^${config.matcher[0]}$`).test(path);
  it("skips only static files and the voice note upload (which checks the member before reading its body)", () => {
    for (const path of ["/api/voice-notes", "/api/recordings", "/sw.js", "/audio-worklet.js", "/_next/static/x.js"]) expect(matches(path), path).toBe(false);
    for (const path of ["/", "/team", "/api/health", "/api/voice-notes/0b0b/audio", "/api/voice-notes-x", "/api/recordings/x", "/api/run/testAi"]) expect(matches(path), path).toBe(true);
  });
});

describe("proxy Content-Security-Policy", () => {
  it("gives every page a policy with a fresh nonce that Next.js and the layout receive", () => {
    const nonces = ["/", "/sign-in", "/team"].map((path) => {
      const response = proxy(request(path));
      const policy = response.headers.get("content-security-policy") ?? "";
      const nonce = response.headers.get("x-middleware-request-x-nonce") ?? "";
      expect(nonce).toMatch(/^[A-Za-z0-9+/=]{20,}$/);
      expect(directive(policy, "script-src")).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`);
      expect(response.headers.get("x-middleware-request-content-security-policy")).toBe(policy);
      for (const d of ["default-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'", "media-src 'self' blob:"]) expect(policy).toContain(d);
      return nonce;
    });
    expect(new Set(nonces).size).toBe(3);
  });

  it("allows eval in development only and never inline scripts", () => {
    expect(directive(contentSecurityPolicy("n", true), "script-src")).toBe("script-src 'self' 'nonce-n' 'strict-dynamic' 'unsafe-eval'");
    expect(contentSecurityPolicy("n", false)).not.toContain("unsafe-eval");
    expect(directive(contentSecurityPolicy("n", false), "script-src")).not.toContain("unsafe-inline");
  });

  it("upgrades insecure requests only when the app is served over https", () => {
    expect(contentSecurityPolicy("n", false, true)).toContain("upgrade-insecure-requests");
    expect(contentSecurityPolicy("n", false, false)).not.toContain("upgrade-insecure-requests");
  });

  it("lets the live voice sockets reach exactly ElevenLabs, the relay and, under the test hook only, a loopback fake", () => {
    const eleven = "'self' wss://api.elevenlabs.io wss://api.eu.residency.elevenlabs.io";
    expect(connectSources({ BETTER_AUTH_URL: "https://crm.example.com" })).toBe(`${eleven} wss://crm.example.com`);
    expect(connectSources({ BETTER_AUTH_URL: "http://localhost:3003", LIVE_RELAY_URL: "ws://localhost:3008/live" })).toBe(`${eleven} ws://localhost:3008`);
    const hook = { BETTER_AUTH_URL: "http://localhost:3003", LIVE_RELAY_URL: "ws://localhost:3008/live", ELEVENLABS_REALTIME_URL: "ws://localhost:3006/elevenlabs" };
    expect(connectSources({ ...hook, AI_TEST_HOST: "fake-ai" })).toBe(`${eleven} ws://localhost:3008 ws://localhost:3006`);
    // Without the hook, or on a host that is not the loopback, the test origin is left out.
    expect(connectSources(hook)).toBe(`${eleven} ws://localhost:3008`);
    expect(connectSources({ ...hook, AI_TEST_HOST: "fake-ai", ELEVENLABS_REALTIME_URL: "ws://evil.example:3006/x" })).toBe(`${eleven} ws://localhost:3008`);
    expect(connectSources({ BETTER_AUTH_URL: "https://crm.example.com" })).not.toMatch(/\*|blob:/);
    expect(directive(contentSecurityPolicy("n", false), "script-src")).not.toContain("blob:");
  });

  it("redirects old list links with a real 307 before the page renders (FR-013)", () => {
    const owner = proxy(request("/deals?owner=me"));
    expect(owner.status).toBe(307);
    const to = new URL(owner.headers.get("location") ?? "");
    expect(to.pathname).toBe("/deals");
    expect(JSON.parse(Buffer.from(to.searchParams.get("f") ?? "", "base64url").toString())).toEqual([{ field: "ownerId", op: "any_of", value: ["me"] }]);
    expect(proxy(request("/tasks?status=done")).status).toBe(307);
    for (const path of ["/deals?view=all", "/people?q=x", "/companies", "/tasks"]) expect(proxy(request(path)).status, path).toBe(200);
  });

  it("refuses signed-out requests except the public pages", () => {
    expect(proxy(request("/api/notes", {})).status).toBe(401);
    expect(proxy(request("/team", {})).headers.get("location")).toBe("http://localhost:3003/sign-in?next=%2Fteam");
    for (const path of ["/sign-in", "/offline", "/invite/abc", "/api/health"]) {
      expect(proxy(request(path, {})).headers.get("location"), path).toBeNull();
    }
  });
});
