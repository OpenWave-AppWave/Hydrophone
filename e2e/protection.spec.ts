import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { expect, test } from "@playwright/test";
import { createMember, signIn, test as memberTest } from "./fixtures";

const PROTECTED_PAGES = ["/", "/team", "/account", "/new-password", "/people", "/people/new", "/companies", "/companies/new", `/people/${crypto.randomUUID()}`, `/companies/${crypto.randomUUID()}/edit`, "/deals", "/deals?layout=list", "/deals/new", `/deals/${crypto.randomUUID()}`, "/tasks", `/tasks/${crypto.randomUUID()}`, "/voice"];

test("every application page redirects to sign-in without a session", async ({ request }) => {
  for (const path of PROTECTED_PAGES) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers().location, path).toMatch(/^\/sign-in/);
  }
});

test("server actions are unreachable without a session", async ({ request }) => {
  for (const path of ["/team", "/people", "/companies/new", "/deals", "/deals/new", "/tasks", "/account", "/voice"]) {
    const response = await request.post(path, { headers: { "Next-Action": "0".repeat(42) }, data: "[]", maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
  }
});

test("a forged session cookie is rejected by the server-side check", async ({ request }) => {
  const response = await request.get("/team", { headers: { cookie: "better-auth.session_token=forged.value" }, maxRedirects: 0 });
  expect(response.status()).toBe(307);
  expect(response.headers().location).toMatch(/^\/sign-in/);
});

test("public routes stay reachable", async ({ request }) => {
  for (const path of ["/sign-in", "/invite/not-a-real-token", "/api/health", "/robots.txt", "/manifest.webmanifest", "/sw.js", "/offline"]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(200);
  }
});

test("the web app answers every upgrade at once: live voice has a server of its own", async ({ baseURL }) => {
  const { hostname, port } = new URL(baseURL!);
  for (const path of ["/", "/live", "/api/health"]) {
    const socket = connect(Number(port), hostname, () => socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`));
    let answer = "";
    await new Promise((done) => socket.on("data", (d) => (answer += d)).on("error", done).on("close", done));
    expect(answer, path).toMatch(/^HTTP\/1\.1 400 /);
  }
});

test("the image optimizer is not served", async ({ request }) => {
  expect((await request.get("/_next/image?url=%2Ficon-192.png&w=256&q=75")).status()).toBe(404);
});

test("better-auth endpoints that bypass the app's rules are not served", async ({ request }) => {
  for (const path of ["/api/auth/change-password", "/api/auth/update-user", "/api/auth/list-sessions", "/api/auth/request-password-reset"]) {
    expect((await request.post(path, { data: {} })).status(), path).toBe(404);
  }
});

test("pages cannot be framed and run only scripts with this response's nonce", async ({ request }) => {
  const response = await request.get("/sign-in");
  const policy = response.headers()["content-security-policy"];
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  expect(policy).not.toBe((await request.get("/sign-in")).headers()["content-security-policy"]);
  expect(response.headers()["x-frame-options"]).toBe("DENY");
  expect(response.headers()["x-powered-by"]).toBeUndefined();
});

memberTest("signed-in pages load without policy violations; API answers are sandboxed", async ({ page }) => {
  const violations: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) violations.push(message.text());
  });
  // Blocks that page code catches (eval probes) reach only the event, not the console.
  await page.addInitScript(() => document.addEventListener("securitypolicyviolation", (e) => console.error(`Content Security Policy: ${e.violatedDirective}`)));
  await signIn(page, createMember(`csp-${randomBytes(3).toString("hex")}`));
  for (const path of ["/", "/team", "/account", "/people", "/people/new", "/companies", "/deals", "/deals?layout=list", "/deals/new", "/tasks", "/voice"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  const api = await page.request.get("/api/health");
  expect(api.headers()["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
  expect(violations).toEqual([]);
});

test("voice note upload and playback need a session", async ({ request }) => {
  const upload = await request.post("/api/voice-notes", { multipart: { clientId: crypto.randomUUID(), durationMs: "1000", file: { name: "a.webm", mimeType: "audio/webm", buffer: Buffer.from([0x1a, 0x45, 0xdf, 0xa3]) } } });
  expect(upload.status()).toBe(401);
  expect((await request.get(`/api/voice-notes/${crypto.randomUUID()}/audio`)).status()).toBe(401);
});

memberTest("voice note uploads come only from the app's origin and only as audio", async ({ page }) => {
  await signIn(page, createMember(`upload-${randomBytes(3).toString("hex")}`));
  const origin = new URL(page.url()).origin;
  const file = (bytes: number[], mimeType = "audio/webm") => ({ clientId: crypto.randomUUID(), durationMs: "1000", file: { name: "../../etc/passwd", mimeType, buffer: Buffer.from(bytes) } });
  const webm = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81];
  expect((await page.request.post("/api/voice-notes", { multipart: file(webm), headers: { Origin: "https://evil.example" } })).status()).toBe(401);
  // HTML declared as audio, and real audio under a type outside the allow-list.
  expect((await page.request.post("/api/voice-notes", { multipart: file([...Buffer.from("<html><script>")]), headers: { Origin: origin } })).status()).toBe(415);
  expect((await page.request.post("/api/voice-notes", { multipart: file(webm, "text/html"), headers: { Origin: origin } })).status()).toBe(415);
  const saved = await page.request.post("/api/voice-notes", { multipart: file(webm), headers: { Origin: origin } });
  expect(saved.status()).toBe(201);
  const { id } = (await saved.json()) as { id: string };
  // The stored name is generated, never the client's; another member's session still plays it, a missing id is 404.
  const audio = await page.request.get(`/api/voice-notes/${id}/audio`);
  expect([audio.status(), audio.headers()["content-type"]]).toEqual([200, "audio/webm"]);
  expect((await page.request.get(`/api/voice-notes/${crypto.randomUUID()}/audio`)).status()).toBe(404);
  expect((await page.request.get("/api/voice-notes/..%2F..%2Fetc%2Fpasswd/audio")).status()).toBe(404);
});

test("public sign-up is disabled", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { email: "intruder@example.com", password: "a-long-enough-password", name: "Intruder" },
  });
  expect(response.ok()).toBe(false);
});
