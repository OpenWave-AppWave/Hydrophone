import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

// The offline page is cached by the service worker at install, before anyone signs in.
const PUBLIC_PATHS = [
  /^\/sign-in$/,
  /^\/forgot-password$/,
  /^\/reset-password\/[^/]+$/,
  /^\/invite\/[^/]+$/,
  /^\/offline$/,
  /^\/api\/auth\//,
  /^\/api\/health$/,
];

/**
 * The pages' Content-Security-Policy: scripts only with this request's nonce (Next.js adds it to its own scripts) and
 * what they load; recorded audio plays from blob: URLs. React needs eval in development only.
 */
export function contentSecurityPolicy(nonce: string, dev = process.env.NODE_ENV === "development", https = process.env.BETTER_AUTH_URL?.startsWith("https:")) {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self'",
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
  // it too: the proxy would buffer the whole body before any check; the route checks the member and size itself.
  matcher: ["/((?!_next/|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|icon-[\\w-]+\\.png$|robots\\.txt$|sw\\.js$|manifest\\.webmanifest$|api/voice-notes$).*)"],
};
