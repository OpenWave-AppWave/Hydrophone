import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import { pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { providerKey } from "@/lib/ai/settings";
import { liveVoiceSetting, relayAllowed } from "@/lib/live/settings";
import { clientIp } from "@/lib/rate-limit";
import { LIMITS } from "@/relay/protocol";
import { type Deps, serve } from "@/relay/session";
import { consumeTicket, recordMeasured } from "@/relay/ticket";
import { relayWeb } from "@/relay/web";

/**
 * 011: the live voice relay (FR-025, path b), its own process and compose service. HTTP only for `/health`; WebSocket
 * upgrades only on `/live` from exactly the app's origin (SR-011), within the socket caps (SR-012). SIGTERM tells every
 * browser `server_restart` (1012) so it falls back to batch, then exits.
 */
// How long a client may take to close its side before the socket is cut (missing in @types/ws).
const CLOSE = { closeTimeout: 2_000 };

export function createRelay({ origin, deps }: { origin: string; deps: Deps }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.maxPayload, perMessageDeflate: false, clientTracking: false, ...CLOSE });
  const live = new Set<{ restart(): void }>();
  let open = 0;
  let unauthenticated = 0;
  const perAddress = new Map<string, number>();
  const server: Server = createServer((request, response) => {
    response.writeHead(request.method === "GET" && request.url === "/health" ? 200 : 404, { "Content-Type": "text/plain" }).end();
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 10_000;
  // Destroyed once told: a client that never closes its side would keep the socket, and no cap counts it.
  const refuse = (socket: Duplex, status: number, text: string, reason: string) => {
    socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nX-Relay-Reason: ${reason}\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
  };
  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    // Compared as text: `new URL` throws on an address such as "//", and an error here ends the whole process.
    if (request.url?.split("?", 1)[0] !== "/live") return refuse(socket, 404, "Not Found", "path");
    if (request.headers.origin !== origin) return refuse(socket, 403, "Forbidden", "origin");
    // SR-012: over the caps the upgrade is refused before it happens (403 with the reason), so no socket is held.
    if (unauthenticated >= LIMITS.maxUnauthenticated || open >= LIMITS.maxSockets) return refuse(socket, 403, "Forbidden", "capacity");
    const address = clientIp(new Headers({ "x-forwarded-for": String(request.headers["x-forwarded-for"] ?? "") }));
    // Without a proxy (local runs) every visitor is one address.
    if (address !== "direct" && (perAddress.get(address) ?? 0) >= LIMITS.maxUnauthenticatedPerAddress) return refuse(socket, 403, "Forbidden", "capacity");
    // Counted only once the upgrade completed: a handshake ws refuses (no key, wrong version) never calls back.
    wss.handleUpgrade(request, socket, head, (ws) => {
      open += 1;
      unauthenticated += 1;
      perAddress.set(address, (perAddress.get(address) ?? 0) + 1);
      let waiting = true;
      const settled = () => {
        if (!waiting) return;
        waiting = false;
        unauthenticated -= 1;
        const left = perAddress.get(address)! - 1;
        if (left) perAddress.set(address, left);
        else perAddress.delete(address);
      };
      const handle = serve(ws, deps, { authenticated: settled });
      live.add(handle);
      // Counted until the socket is really gone, not until it was told to close.
      ws.once("close", () => {
        open -= 1;
        settled();
        live.delete(handle);
      });
    });
  });
  const restart = () => {
    for (const handle of [...live]) handle.restart();
  };
  return { server, restart, counts: () => ({ open, unauthenticated }) };
}

/** The production dependencies: the database, the stored OpenRouter key, the `ws` client with fixed options. */
export const relayDeps: Deps = {
  consume: consumeTicket,
  async key() {
    return (await providerKey("openrouter")).key;
  },
  async allowed(key) {
    return relayAllowed(key, await liveVoiceSetting());
  },
  connect: (url, key) => new WebSocket(url, { headers: { Authorization: `Bearer ${key}` }, perMessageDeflate: false, maxPayload: 65_536, handshakeTimeout: 10_000, followRedirects: false }),
  measured: recordMeasured,
  log: (line) => console.log(line),
  // 015: web's internal route at ASSISTANT_INTERNAL_URL (default http://web:3000, the compose network).
  web: (conversationId, memberId) => relayWeb(conversationId, memberId),
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const name of ["DATABASE_URL", "ENCRYPTION_KEYS", "BETTER_AUTH_URL"]) if (!process.env[name]) throw new Error(`${name} is not set`);
  const { server, restart } = createRelay({ origin: new URL(process.env.BETTER_AUTH_URL!).origin, deps: relayDeps });
  const port = Number(process.env.PORT ?? 3008);
  server.listen(port, () => console.log(`live relay listening on ${port}`));
  process.once("SIGTERM", () => {
    restart();
    server.close();
    setTimeout(() => process.exit(0), 2_000).unref();
  });
}
