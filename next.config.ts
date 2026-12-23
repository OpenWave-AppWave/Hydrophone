import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const nextConfig: NextConfig = {
  output: "standalone",
  // Server Action arguments include passwords and API keys: never print them in development logs.
  logging: { serverFunctions: false },
  // The proxy keeps request bodies in memory before anybody is asked who they are: what takes more skips it (src/proxy.ts).
  experimental: { proxyClientMaxBodySize: "1mb" },
  poweredByHeader: false,
  // No page uses next/image: the optimizer would decode images for anybody who asks, also without a session.
  images: { unoptimized: true },
  async headers() {
    return [
      {
        // Pages get a nonce-based Content-Security-Policy from src/proxy.ts.
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "same-origin" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          // Voice notes need the microphone of this origin only; nothing else may use it.
          { key: "Permissions-Policy", value: "microphone=(self), screen-wake-lock=(self), camera=(), geolocation=()" },
        ],
      },
      {
        // API answers are data: nothing served here may run code. A route's own header would lose to this one.
        source: "/api/:path*",
        headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'; sandbox" }],
      },
      {
        // The service worker must never be served from the HTTP cache, or an update would wait for it to expire.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default withNextIntl(nextConfig);
