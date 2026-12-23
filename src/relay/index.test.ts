import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { type AddressInfo, createConnection } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createRelay } from "@/relay/index";
import type { Deps } from "@/relay/session";

const ORIGIN = "http://localhost:3003";
const deps: Deps = {
  consume: async () => null,
  key: async () => null,
  allowed: async () => false,
  connect: () => {
    throw new Error("no upstream in this test");
  },
  measured: async () => undefined,
  log: () => {},
};

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function start(using = deps) {
  const relay = createRelay({ origin: ORIGIN, deps: using });
  await new Promise<void>((resolve) => relay.server.listen(0, "127.0.0.1", resolve));
  const { port } = relay.server.address() as AddressInfo;
  const sockets: WebSocket[] = [];
  close = async () => {
    for (const s of sockets) s.terminate();
    await new Promise((resolve) => relay.server.close(resolve));
  };
  /** Opens a socket; resolves to "open" or the refused HTTP status. */
  const connect = (path = "/live", origin = ORIGIN, from?: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { origin, ...(from && { headers: { "X-Forwarded-For": from } }) });
    sockets.push(ws);
    const { promise, resolve } = Promise.withResolvers<"open" | number>();
    ws.on("open", () => resolve("open"));
    ws.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
    ws.on("error", () => resolve(0));
    return { ws, result: promise };
  };
  return { relay, port, connect };
}

describe("relay server", () => {
  it("an address that is no address is refused, and the relay keeps running", async () => {
    const { port } = await start();
    for (const path of ["//", "/".repeat(5_000), "http://", "//[", "*", "/live/../live", "/%"]) {
      const { promise, resolve } = Promise.withResolvers<string>();
      const socket = createConnection(port, "127.0.0.1", () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`));
      let got = "";
      socket.on("data", (d) => (got += d)).on("error", () => {}).on("close", () => resolve(got));
      expect(await promise, path.slice(0, 20)).toMatch(/^HTTP\/1\.1 40[04] /);
    }
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  });

  it("closes a refused socket also when the client keeps its side open", async () => {
    const { relay, port } = await start();
    const socket = createConnection({ port, host: "127.0.0.1", allowHalfOpen: true }, () => socket.write("GET /other HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
    socket.on("error", () => {}).resume();
    await new Promise((resolve) => socket.on("end", resolve));
    const count = () => new Promise<number>((resolve) => relay.server.getConnections((_, n) => resolve(n)));
    await expect.poll(count).toBe(0);
    socket.destroy();
  });

  it("answers /health and nothing else over HTTP", async () => {
    const { port } = await start();
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/live`)).status).toBe(404);
  });

  it("upgrades only /live from exactly the app's origin", async () => {
    const { connect } = await start();
    expect(await connect("/live", "https://evil.example").result).toBe(403);
    expect(await connect("/live", "http://localhost:3003.evil.example").result).toBe(403);
    expect(await connect("/live", "null").result).toBe(403);
    expect(await connect("/other").result).toBe(404);
    expect(await connect("/live?x=1").result).toBe("open");
    expect(await connect("/live/../x").result).toBe(404);
    expect(await connect("/live?ticket=x").result).toBe("open");
  });

  it("refuses sockets past 20 unauthenticated ones", async () => {
    const { connect, relay } = await start();
    const opened = await Promise.all(Array.from({ length: 20 }, () => connect().result));
    expect(opened.every((r) => r === "open")).toBe(true);
    expect(relay.counts()).toEqual({ open: 20, unauthenticated: 20 });
    expect(await connect().result).toBe(403);
  });

  it("one address holds at most 4 sockets without a ticket; others still get in", async () => {
    const { connect } = await start();
    const from = (address: string) => connect("/live", ORIGIN, address);
    for (let i = 0; i < 4; i++) expect(await from("203.0.113.5").result).toBe("open");
    expect(await from("203.0.113.5").result).toBe(403);
    // What the client claims itself comes first; the proxy's entry is the last one.
    expect(await from("198.51.100.1, 203.0.113.5").result).toBe(403);
    expect(await from("203.0.113.6").result).toBe("open");
  });

  it("a refused socket counts until it is gone, also when the client never closes its side", async () => {
    const { relay, port } = await start();
    const socket = createConnection({ port, host: "127.0.0.1", allowHalfOpen: true }, () => socket.write(`GET /live HTTP/1.1\r\nHost: x\r\nOrigin: ${ORIGIN}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\n\r\n`));
    socket.on("error", () => {});
    await new Promise((resolve) => socket.once("data", resolve));
    const closing = new Promise((resolve) => socket.once("data", resolve));
    // A masked text frame "x": no ticket.
    socket.write(Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0x78]));
    await closing;
    expect(relay.counts()).toEqual({ open: 1, unauthenticated: 1 });
    await expect.poll(() => relay.counts(), { timeout: 4_000 }).toEqual({ open: 0, unauthenticated: 0 });
    socket.destroy();
  });

  it("does not count handshakes that never complete: missing key, wrong version, closed mid-upgrade", async () => {
    const { connect, relay, port } = await start();
    const raw = (headers: string, end = false) => {
      const { promise, resolve } = Promise.withResolvers<string>();
      const socket = createConnection(port, "127.0.0.1", () => {
        socket.write(`GET /live HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: ${ORIGIN}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${headers}\r\n`);
        if (end) socket.destroy();
      });
      let answer = "";
      socket.on("data", (d) => (answer += d.toString()));
      socket.on("close", () => resolve(answer.split("\r\n")[0]));
      socket.on("error", () => resolve(answer));
      return promise;
    };
    const key = "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n";
    for (let i = 0; i < 25; i++) {
      expect(await raw("Sec-WebSocket-Version: 13\r\n")).toMatch(/^HTTP\/1\.1 400/);
      expect(await raw(`${key}Sec-WebSocket-Version: 7\r\n`)).toMatch(/^HTTP\/1\.1 400/);
      await raw(`${key}Sec-WebSocket-Version: 13\r\n`, true);
    }
    await expect.poll(() => relay.counts()).toEqual({ open: 0, unauthenticated: 0 });
    // The caps are still free for real browsers.
    expect(await connect().result).toBe("open");
  });

  it("refuses sockets past 50 open ones", async () => {
    let n = 0;
    // Each socket authenticates as another member and waits for an upstream that never becomes ready.
    const stalled = () => Object.assign(new EventEmitter(), { send() {}, close() {}, terminate() {}, bufferedAmount: 0, readyState: 0 });
    const { connect, relay } = await start({
      ...deps,
      consume: async () => ({ id: "11111111-1111-4111-8111-111111111111", memberId: `cap-${n++}`, reservedSeconds: 60, language: "pl" as const, purpose: "note" as const }),
      key: async () => "key",
      allowed: async () => true,
      connect: () => stalled() as never,
    });
    for (let batch = 0; batch < 5; batch++) {
      const sockets = Array.from({ length: 10 }, () => connect());
      for (const s of sockets) expect(await s.result).toBe("open");
      for (const s of sockets) s.ws.send(JSON.stringify({ type: "auth", v: 1, ticket: "a".repeat(43) }));
      await expect.poll(() => relay.counts().unauthenticated).toBe(0);
    }
    expect(relay.counts().open).toBe(50);
    expect(await connect().result).toBe(403);
  });

  it("tells every open socket server_restart with 1012", async () => {
    const { connect, relay } = await start();
    const { ws, result } = connect();
    expect(await result).toBe("open");
    const { promise, resolve } = Promise.withResolvers<{ code: number; frame: string }>();
    let frame = "";
    ws.on("message", (data) => (frame = data.toString()));
    ws.on("close", (code) => resolve({ code, frame }));
    relay.restart();
    expect(await promise).toEqual({ code: 1012, frame: JSON.stringify({ type: "error", code: "server_restart" }) });
    await expect.poll(() => relay.counts()).toEqual({ open: 0, unauthenticated: 0 });
  });
});
