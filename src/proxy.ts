import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";
import { legacyParams, type ViewEntity } from "@/lib/views/config";

// The offline page is cached by the service worker at install, before anyone signs in.
const PUBLIC_PATHS = [
  /^\/sign-in$/,
  /^\/forgot-password$/,
  /^\/reset-password\/[^/]+$/,
  /^\/invite\/[^/]+$/,
  /^\/offline$/,
  /^\/oauth\/error$/,
  /^\/api\/health$/,
  // 015: the relay's signed internal route (no session; the route checks the signature itself, SR-001).
  /^\/api\/assistant\/[0-9a-f-]{36}\/relay$/,
];

// FR-013 (009): old list links become filters. Redirected here, a real 307 before anything streams: inside the page
// it would come from a loading boundary as a 200 with a meta refresh.
const LISTS: Record<string, ViewEntity> = { "/deals": "deal", "/tasks": "task", "/people": "person", "/companies": "company" };

/**
 * 011 (SR-007): the live voice sockets, exactly: ElevenLabs' two realtime hosts (path a), the relay's origin (path b,
 * LIVE_RELAY_URL or the app's own host), and the fake provider's socket only under the local test hook on the loopback.
 */
export function connectSources(env: Record<string, string | undefined> = process.env) {
  const origin = (url: string) => new URL(url.replace(/^ws/, "http")).origin.replace(/^http/, "ws");
  const app = new URL(env.BETTER_AUTH_URL ?? "http://localhost:3003");
  const relay = env.LIVE_RELAY_URL ? origin(env.LIVE_RELAY_URL) : `${app.protocol === "https:" ? "wss" : "ws"}://${app.host}`;
  const test = env.AI_TEST_HOST && env.ELEVENLABS_REALTIME_URL && ["localhost", "127.0.0.1"].includes(new URL(env.ELEVENLABS_REALTIME_URL).hostname) ? [origin(env.ELEVENLABS_REALTIME_URL)] : [];
  return ["'self'", "wss://api.elevenlabs.io", "wss://api.eu.residency.elevenlabs.io", ...new Set([relay, ...test])].join(" ");
}

/**
 * The pages' Content-Security-Policy: scripts only with this request's nonce (Next.js adds it to its own scripts) and
 * what they load (the live voice AudioWorklet module is same-origin); recorded audio plays from blob: URLs. React needs
 * eval in development only.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === "development", https = process.env.BETTER_AUTH_URL?.startsWith("https:")) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src ${connectSources()}`,
    "font-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const api = pathname.startsWith("/api/");
  if (!PUBLIC_PATHS.some((path) => path.test(pathname)) && !getSessionCookie(request)) {
    if (api) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    const signIn = new URL("/sign-in", request.url);
    if (pathname !== "/") signIn.searchParams.set("next", `${pathname}${search}`);
    return NextResponse.redirect(signIn);
  }

  const legacy = LISTS[pathname] && legacyParams(LISTS[pathname], Object.fromEntries(request.nextUrl.searchParams));
  if (legacy) return NextResponse.redirect(new URL(legacy, request.url), 307);

  // Lets server-side checks send an expired session back to the page it asked for.
  const forwarded = new Headers(request.headers);
  forwarded.set("x-pathname", `${pathname}${search}`);
  // API answers get their sandbox policy from next.config.ts.
  if (api) return NextResponse.next({ request: { headers: forwarded } });

  // Next.js reads the nonce from the request's policy and puts it on its scripts; the layout reads x-nonce.
  const nonce = btoa(crypto.randomUUID());
  const policy = contentSecurityPolicy(nonce);
  forwarded.set("x-nonce", nonce);
  forwarded.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", policy);
  return response;
}

export const config = {
  // Only real static files skip the proxy; everything else is checked. The service worker and the manifest are public
  // files an installed app loads signed out; sw.js gets its own policy from next.config.ts. The voice note upload skips
  // it too, as does the recording upload (012): the proxy would buffer the whole body before any check; the routes
  // check the member and size themselves. api/v1/ and api/mcp (017) likewise check the key, the limit and the size. .well-known/oauth-*:
  // public documents for an AI assistant that signs in; api/auth/ limits the body and the routes itself (oauth.ts).
  // The live voice worklet (011) is a static script the page's AudioWorklet loads; a redirect would fail as a MIME mismatch.
  matcher: ["/((?!_next/|\\.well-known/oauth-|api/auth/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|icon-[\\w-]+\\.png$|robots\\.txt$|sw\\.js$|audio-worklet\\.js$|manifest\\.webmanifest$|api/voice-notes$|api/recordings$|api/v1/|api/mcp$).*)"],
};
