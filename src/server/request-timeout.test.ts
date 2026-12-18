import { createRequire } from "node:module";
import http from "node:http";
import { expect, it } from "vitest";

it("gives every HTTP server 75 minutes per request, so a 100 MB recording on a slow uplink is not cut at 5", () => {
  const { REQUEST_TIMEOUT_MS } = createRequire(import.meta.url)("./request-timeout.cjs") as { REQUEST_TIMEOUT_MS: number };
  const server = http.createServer(() => {});
  expect(REQUEST_TIMEOUT_MS).toBe(75 * 60 * 1000);
  expect(server.requestTimeout).toBe(REQUEST_TIMEOUT_MS);
  expect(server.headersTimeout).toBe(60_000);
  // 100 MB at the client's own deadline (30 s + 40 ms per kB, queue.ts) fits.
  expect(30_000 + (100 * 1024 * 1024) / 25).toBeLessThan(REQUEST_TIMEOUT_MS);
});
