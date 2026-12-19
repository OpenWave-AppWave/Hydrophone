import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { firstEncryptionKey } from "@/lib/secrets";

/**
 * 015 (SR-001): the signature on the relay's calls to web's internal route. HMAC-SHA256 with a key derived (HKDF) from
 * the first ENCRYPTION_KEYS entry, which both processes already have, over the time, the conversation, the sequence
 * number and the body's hash. Imported by web and the relay; only `node:crypto` and the secrets module.
 *
 * Next.js fills `x-forwarded-for`/`-host`/`-proto` on every request it serves, so their presence cannot mean "came
 * through the proxy". Refused instead (any one is enough): the headers only a proxy or a browser adds (`forwarded`,
 * `x-real-ip`, `x-forwarded-server`, `origin`, `cookie`), more than one `x-forwarded-for` hop, and the public host.
 */
export const SIGNATURE_HEADER = "x-relay-signature";
export const WINDOW_SECONDS = 60;
const INFO = "hydrophone/assistant-relay/v1";
const PROXY_HEADERS = ["forwarded", "x-real-ip", "x-forwarded-server", "origin", "cookie"];

let derived: { from: Buffer; key: Buffer } | undefined;
export function relayKey() {
  const from = firstEncryptionKey();
  if (derived?.from !== from) derived = { from, key: Buffer.from(hkdfSync("sha256", from, Buffer.alloc(0), INFO, 32)) };
  return derived.key;
}

const mac = (t: number, id: string, seq: number, body: string) =>
  createHmac("sha256", relayKey())
    .update(`${t}.${id}.${seq}.${createHash("sha256").update(body).digest("hex")}`)
    .digest();

/** The header value for one call; `seq` must also be in the body (the route reads it from there). */
export function signRelayRequest(id: string, seq: number, body: string, now = Date.now()) {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${mac(t, id, seq, body).toString("hex")}`;
}

const HEADER = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;

/**
 * The verified sequence number, or null: format, ±60 s, proxy and browser headers, the public host, then the HMAC
 * (timing-safe). The caller enforces `seq` above the last one accepted for the conversation.
 */
export function verifyRelayRequest(headers: Headers, id: string, rawBody: string, publicHost: string | null, now = Date.now()): { seq: number } | null {
  if (PROXY_HEADERS.some((name) => headers.has(name))) return null;
  if ((headers.get("x-forwarded-for") ?? "").includes(",")) return null;
  if (publicHost && headers.get("host") === publicHost) return null;
  const match = HEADER.exec(headers.get(SIGNATURE_HEADER) ?? "");
  if (!match) return null;
  const t = Number(match[1]);
  if (Math.abs(now / 1000 - t) > WINDOW_SECONDS) return null;
  let seq: unknown;
  try {
    seq = (JSON.parse(rawBody) as { seq?: unknown })?.seq;
  } catch {
    return null;
  }
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) return null;
  const given = Buffer.from(match[2], "hex");
  return timingSafeEqual(given, mac(t, id, seq, rawBody)) ? { seq } : null;
}
