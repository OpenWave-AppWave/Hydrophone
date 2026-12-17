"use client";

import { useEffect } from "react";

/** Registers public/sw.js in production builds (in development it would cache build files that hot reload replaces). */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch((error: unknown) => {
      console.error("service worker registration failed", error instanceof Error ? error.message : error);
    });
  }, []);
  return null;
}
