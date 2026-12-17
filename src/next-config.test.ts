import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

const rules = await nextConfig.headers!();
const headersFor = (path: string) =>
  Object.fromEntries(rules.filter((rule) => getPathMatch(rule.source)(path) !== false).flatMap((rule) => rule.headers.map((h) => [h.key, h.value])));

describe("next.config headers", () => {
  it("sandboxes every API answer and keeps the base headers on it", () => {
    const api = headersFor("/api/health");
    expect(api["Content-Security-Policy"]).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
    expect(api["X-Frame-Options"]).toBe("DENY");
  });

  it("lets pages use only this origin's microphone and leaves their policy to the proxy", () => {
    const page = headersFor("/");
    expect(page["Permissions-Policy"]).toContain("microphone=(self)");
    expect(page["Content-Security-Policy"]).toBeUndefined();
  });

  it("never lets the HTTP cache hold the service worker", () => {
    expect(headersFor("/sw.js")["Cache-Control"]).toContain("no-store");
  });
});
