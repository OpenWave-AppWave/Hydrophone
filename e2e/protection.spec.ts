import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { createMember, signIn, test as memberTest } from "./fixtures";

const PROTECTED_PAGES = ["/", "/team", "/account", "/new-password", "/people", "/people/new", "/companies", "/companies/new", `/people/${crypto.randomUUID()}`, `/companies/${crypto.randomUUID()}/edit`, "/deals", "/deals?view=list", "/deals/new", `/deals/${crypto.randomUUID()}`, "/tasks", `/tasks/${crypto.randomUUID()}`];

test("every application page redirects to sign-in without a session", async ({ request }) => {
  for (const path of PROTECTED_PAGES) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(307);
    expect(response.headers().location, path).toMatch(/^\/sign-in/);
  }
});

test("server actions are unreachable without a session", async ({ request }) => {
  for (const path of ["/team", "/people", "/companies/new", "/deals", "/deals/new", "/tasks", "/account"]) {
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
  for (const path of ["/", "/team", "/account", "/people", "/people/new", "/companies", "/deals", "/deals?view=list", "/deals/new", "/tasks"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
  }
  const api = await page.request.get("/api/health");
  expect(api.headers()["content-security-policy"]).toBe("default-src 'none'; frame-ancestors 'none'; sandbox");
  expect(violations).toEqual([]);
});

test("public sign-up is disabled", async ({ request }) => {
  const response = await request.post("/api/auth/sign-up/email", {
    data: { email: "intruder@example.com", password: "a-long-enough-password", name: "Intruder" },
  });
  expect(response.ok()).toBe(false);
});
