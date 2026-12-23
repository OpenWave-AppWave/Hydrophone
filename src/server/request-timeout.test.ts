import { createRequire } from "node:module";
import http from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, it } from "vitest";

const settings = createRequire(import.meta.url)("./request-timeout.cjs") as { REQUEST_TIMEOUT_MS: number; USUAL_TIMEOUT_MS: number; DRAIN_MS: number };

it("gives an upload 75 minutes, so a 100 MB recording on a slow uplink is not cut at 5", () => {
  const server = http.createServer(() => {});
  expect(settings).toMatchObject({ REQUEST_TIMEOUT_MS: 75 * 60 * 1000, USUAL_TIMEOUT_MS: 5 * 60 * 1000 });
  expect(server.requestTimeout).toBe(settings.REQUEST_TIMEOUT_MS);
  expect(server.headersTimeout).toBe(60_000);
  // 100 MB at the client's own deadline (30 s + 40 ms per kB, queue.ts) fits.
  expect(30_000 + (100 * 1024 * 1024) / 25).toBeLessThan(settings.REQUEST_TIMEOUT_MS);
});

it("an upload that was refused before all of it came does not keep its connection", async () => {
  settings.DRAIN_MS = 100;
  const server = http.createServer((request, response) => {
    request.on("error", () => {});
    response.writeHead(401).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const socket = connect((server.address() as AddressInfo).port, "127.0.0.1", () => socket.write("POST /api/recordings HTTP/1.1\r\nHost: x\r\nContent-Length: 1000\r\n\r\nabc"));
  const at = Date.now();
  await new Promise((done) => socket.on("error", () => {}).on("close", done).resume());
  expect(Date.now() - at).toBeLessThan(2_000);
  server.close();
});

it("cuts every other request that is still being sent after the usual time, and lets an answer stream for longer", async () => {
  settings.USUAL_TIMEOUT_MS = 100;
  const server = http.createServer((request, response) => {
    request.on("error", () => {}).resume();
    request.on("end", () => setTimeout(() => response.end("late"), 300));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const stalled = (path: string) => {
    const socket = connect(port, "127.0.0.1", () => socket.write(`POST ${path} HTTP/1.1\r\nHost: x\r\nContent-Length: 10\r\n\r\nabc`));
    return Promise.race([new Promise((done) => socket.on("error", () => {}).on("close", () => done("cut"))), new Promise((done) => setTimeout(() => done("open"), 400))]).finally(() => socket.destroy());
  };
  expect(await Promise.all(["/api/recordings?x=1", "/api/voice-notes", "/api/recordingsx", "/api/auth/token", "/?/api/recordings"].map(stalled))).toEqual(["open", "open", "cut", "cut", "cut"]);
  expect(await (await fetch(`http://127.0.0.1:${port}/`, { method: "POST", body: "x" })).text()).toBe("late");
  server.closeAllConnections();
  server.close();
});
