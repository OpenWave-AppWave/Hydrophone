import { createECDH } from "node:crypto";
import { createServer } from "node:http";
import { type AddressInfo, createServer as createTcpServer } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateVapidKeys } from "./crypto";
import { payload, postPush, pushEndpoint, quiet, sendPush, subscriptionInput, summaryMessage, timedMessage, ttlUntilQuiet } from "./send";

const BASE = "https://crm.firma.test";
const p256dh = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString("base64url");
};
const auth = Buffer.alloc(16, 7).toString("base64url");
const original = process.env.AI_TEST_HOST;
afterEach(() => {
  process.env.AI_TEST_HOST = original;
});

describe("pushEndpoint", () => {
  it("accepts the four push service families", () => {
    delete process.env.AI_TEST_HOST;
    for (const url of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://web.push.apple.com/QGx",
      "https://wns2-db5p.notify.windows.com/w/?token=AQE",
    ])
      expect(pushEndpoint.safeParse(url).success, url).toBe(true);
  });

  it("refuses every abuse case (AC-1, AC-2), http, IP literals and over-long URLs", () => {
    process.env.AI_TEST_HOST = "fake-ai";
    for (const url of [
      "http://169.254.169.254/latest",
      "https://10.0.0.5/",
      "https://attacker.example/",
      "https://fcm.googleapis.com.evil.example/x",
      "https://u@fcm.googleapis.com/x",
      "https://u:p@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
      "http://fcm.googleapis.com/x",
      "https://[::1]/x",
      "https://push.apple.com.evil.example/x",
      "https://evilpush.apple.com/x",
      "javascript:alert(1)",
      "not a url",
      `https://fcm.googleapis.com/${"a".repeat(1024)}`,
    ])
      expect(pushEndpoint.safeParse(url).success, url).toBe(false);
  });

  it("allows http on the test host only when AI_TEST_HOST is a service name", () => {
    process.env.AI_TEST_HOST = "fake-ai";
    expect(pushEndpoint.safeParse("http://fake-ai:3006/push/a").success).toBe(true);
    expect(pushEndpoint.safeParse("http://other:3006/push/a").success).toBe(false);
    process.env.AI_TEST_HOST = "fake-ai.example.com";
    expect(pushEndpoint.safeParse("http://fake-ai.example.com/push/a").success).toBe(false);
    delete process.env.AI_TEST_HOST;
    expect(pushEndpoint.safeParse("http://fake-ai:3006/push/a").success).toBe(false);
  });
});

describe("subscriptionInput", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/x";
  it("checks the key lengths", () => {
    expect(subscriptionInput.safeParse({ endpoint, keys: { p256dh: p256dh(), auth } }).success).toBe(true);
    const short = Buffer.alloc(64, 4).toString("base64url");
    const notUncompressed = Buffer.alloc(65, 3).toString("base64url");
    for (const keys of [
      { p256dh: short, auth },
      { p256dh: notUncompressed, auth },
      { p256dh: p256dh(), auth: Buffer.alloc(15).toString("base64url") },
      { p256dh: `${p256dh()}!`, auth },
      { p256dh: "A".repeat(129), auth },
    ])
      expect(subscriptionInput.safeParse({ endpoint, keys }).success).toBe(false);
  });
});

const task = { id: "0b8f2c1e-0000-4000-8000-000000000001", title: "Zadzwoń do Acme", dueDate: "2026-12-18", dueTime: "14:00:00", personId: null, companyId: null, dealId: "d1" };

describe("lock-screen text", () => {
  it("timed: generic by default, the title only when opted in, and a link to the record", () => {
    expect(timedMessage("en", false, task, BASE)).toEqual({ title: "Hydrophone", body: "Task at 14:00", navigate: `${BASE}/deals/d1`, tag: `task-${task.id}`, lang: "en" });
    expect(timedMessage("pl", false, task, BASE).body).toBe("Zadanie o 14:00");
    const long = timedMessage("pl", true, { ...task, title: "x".repeat(200), dealId: null }, BASE);
    expect(long.title).toBe("Zadanie o 14:00");
    expect(long.body).toBe(`${"x".repeat(119)}…`);
    expect(long.navigate).toBe(`${BASE}/tasks`);
  });

  it("summary: counts with Polish plurals, three titles plus +n when opted in", () => {
    const rows = (today: number, overdue: number) => [
      ...Array.from({ length: today }, (_, i) => ({ ...task, title: `T${i}` })),
      ...Array.from({ length: overdue }, (_, i) => ({ ...task, title: `O${i}`, dueDate: "2026-12-01" })),
    ];
    const body = (locale: "pl" | "en", today: number, overdue: number) => summaryMessage(locale, false, rows(today, overdue), "2026-12-18", BASE).body;
    expect(body("en", 3, 0)).toBe("3 tasks for today");
    expect(body("en", 3, 1)).toBe("3 tasks for today, 1 overdue");
    expect(body("en", 0, 2)).toBe("2 overdue tasks");
    expect(body("en", 1, 0)).toBe("1 task for today");
    expect([1, 2, 5, 22].map((n) => body("pl", n, 0))).toEqual(["1 zadanie na dziś", "2 zadania na dziś", "5 zadań na dziś", "22 zadania na dziś"]);
    expect([1, 2, 5, 22].map((n) => body("pl", 0, n))).toEqual(["1 zaległe zadanie", "2 zaległe zadania", "5 zaległych zadań", "22 zaległe zadania"]);
    expect(body("pl", 2, 5)).toBe("2 zadania na dziś, 5 zaległych");
    const titled = summaryMessage("en", true, rows(4, 1), "2026-12-18", BASE);
    expect(titled).toMatchObject({ title: "4 tasks for today, 1 overdue", body: "T0 · T1 · T2 · +2", navigate: `${BASE}/`, tag: "summary-2026-12-18" });
    expect(summaryMessage("en", false, rows(2, 0), "2026-12-18", BASE).title).toBe("Hydrophone");
  });

  it("payload is declarative Web Push", () => {
    expect(payload(timedMessage("en", false, task, BASE))).toEqual({
      web_push: 8030,
      notification: { title: "Hydrophone", body: "Task at 14:00", navigate: `${BASE}/deals/d1`, tag: `task-${task.id}`, lang: "en", silent: false },
    });
  });
});

describe("quiet hours", () => {
  it("21:00 to 7:00 Warsaw, in winter and summer time", () => {
    // Winter: UTC+1.
    expect(quiet(new Date("2026-01-15T05:59:00Z"))).toBe(true);
    expect(quiet(new Date("2026-01-15T06:00:00Z"))).toBe(false);
    expect(quiet(new Date("2026-01-15T19:59:00Z"))).toBe(false);
    expect(quiet(new Date("2026-01-15T20:00:00Z"))).toBe(true);
    // Summer: UTC+2.
    expect(quiet(new Date("2026-07-15T04:59:00Z"))).toBe(true);
    expect(quiet(new Date("2026-07-15T05:00:00Z"))).toBe(false);
    expect(quiet(new Date("2026-07-15T18:59:00Z"))).toBe(false);
    expect(quiet(new Date("2026-07-15T19:00:00Z"))).toBe(true);
  });

  it("TTL never reaches past 21:00 and is capped", () => {
    expect(ttlUntilQuiet(new Date("2026-01-15T19:30:00Z"), 3600)).toBe(1800);
    expect(ttlUntilQuiet(new Date("2026-07-15T18:30:00Z"), 3600)).toBe(1800);
    expect(ttlUntilQuiet(new Date("2026-07-15T18:59:59Z"), 3600)).toBe(1);
    expect(ttlUntilQuiet(new Date("2026-01-15T06:00:00Z"), 3600)).toBe(3600);
    expect(ttlUntilQuiet(new Date("2026-01-15T06:00:00Z"), 12 * 3600)).toBe(12 * 3600);
    expect(ttlUntilQuiet(new Date("2026-07-15T05:00:00Z"), 24 * 3600)).toBe(14 * 3600);
  });
});

describe("sendPush", () => {
  const keys = generateVapidKeys();
  const device = () => ({ endpoint: "http://fake-ai:3006/push/a", p256dh: p256dh(), auth });
  const options = { ttl: 600, urgency: "high" as const, topic: "0b8f2c1e000040008000000000000001" };
  const message = timedMessage("en", false, task, BASE);
  const answer = (status: number) => vi.fn<typeof postPush>(async () => status);

  it("maps the push service answers", async () => {
    process.env.AI_TEST_HOST = "fake-ai";
    const cases: [number, unknown][] = [
      [201, { result: "ok" }],
      [404, { result: "gone" }],
      [410, { result: "gone" }],
      [413, { result: "failed", code: "http_413" }],
      [429, { result: "failed", code: "http_429" }],
      [500, { result: "failed", code: "http_500" }],
      [302, { result: "failed", code: "http_302" }],
    ];
    for (const [status, expected] of cases) expect(await sendPush(device(), message, options, keys, answer(status)), String(status)).toEqual(expected);
  });

  it("sends exactly the six headers, to the address the guard checked", async () => {
    process.env.AI_TEST_HOST = "fake-ai";
    const post = answer(201);
    await sendPush(device(), message, options, keys, post);
    const [url, headers, body, address] = post.mock.calls[0];
    expect(url.href).toBe("http://fake-ai:3006/push/a");
    expect(address).toBeNull();
    expect(body.length).toBeGreaterThan(86);
    expect(Object.keys(headers).sort()).toEqual(["Authorization", "Content-Encoding", "Content-Type", "TTL", "Topic", "Urgency"]);
    expect(Object.values(headers).every((v) => typeof v === "string")).toBe(true);
    expect(headers).toMatchObject({ TTL: "600", Urgency: "high", Topic: options.topic, "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream" });
    expect(headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
    // A public address literal resolves to itself: the socket is pinned to what was checked.
    const pinned = answer(201);
    await sendPush({ ...device(), endpoint: "https://93.184.216.34/x" }, message, options, keys, pinned);
    expect(pinned.mock.calls[0][3]).toBe("93.184.216.34");
  });

  it("a timeout, a refused address and a key off the curve are failures, never throws", async () => {
    process.env.AI_TEST_HOST = "fake-ai";
    const timeout = vi.fn<typeof postPush>(async () => Promise.reject(Object.assign(new Error("t"), { name: "TimeoutError" })));
    expect(await sendPush(device(), message, options, keys, timeout)).toEqual({ result: "failed", code: "timeout" });
    const post = answer(201);
    expect(await sendPush({ ...device(), endpoint: "https://127.0.0.1/x" }, message, options, keys, post)).toEqual({ result: "failed", code: "address_not_allowed" });
    const offCurve = Buffer.alloc(65, 1);
    offCurve[0] = 4;
    expect(await sendPush({ ...device(), p256dh: offCurve.toString("base64url") }, message, options, keys, post)).toEqual({ result: "failed", code: "encrypt" });
    expect(post).not.toHaveBeenCalled();
  });
});

describe("postPush", () => {
  it("fails on a server that switches protocols instead of answering", async () => {
    const server = createTcpServer((socket) => socket.on("error", () => {}).once("data", () => socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n")));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      await expect(postPush(new URL(`http://push.invalid:${(server.address() as AddressInfo).port}/x`), {}, Buffer.from("abc"), "127.0.0.1")).rejects.toThrow();
    } finally {
      server.close();
    }
  });

  it("connects to the pinned address and follows no redirect", async () => {
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.headers.host} ${req.headers["content-length"]}`);
      res.writeHead(302, { Location: "http://127.0.0.1:1/elsewhere" });
      res.end("ignored body");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      // The host name does not resolve; only the pinned address makes the connection.
      expect(await postPush(new URL(`http://push.invalid:${port}/x`), {}, Buffer.from("abc"), "127.0.0.1")).toBe(302);
      expect(seen).toEqual([`push.invalid:${port} 3`]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
