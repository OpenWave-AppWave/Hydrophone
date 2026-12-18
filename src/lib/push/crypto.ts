import { createCipheriv, createECDH, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, sign } from "node:crypto";

/**
 * Web Push on `node:crypto` only (SR-013): VAPID (RFC 8292) and aes128gcm payload encryption (RFC 8291 over RFC 8188).
 * Pinned by the RFC 8291 Appendix A vector in crypto.test.ts.
 */
export type VapidKeys = { publicKey: string; privateKey: KeyObject };

const RECORD_SIZE = 4096;
// 4096 − 86 header − 16 tag − 1 delimiter: the body stays within the 4096 octets every push service accepts.
export const MAX_PLAINTEXT = 3993;

const b64 = (bytes: Buffer) => bytes.toString("base64url");

export function generateVapidKeys(): VapidKeys {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = privateKey.export({ format: "jwk" }) as { x: string; y: string };
  return { publicKey: b64(Buffer.concat([Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")])), privateKey };
}

/** `Authorization` header value: an ES256 JWT for the endpoint's origin, valid 12 hours, and the public key. */
export function vapidAuthorization(endpoint: string, subject: string, keys: VapidKeys, now = new Date()) {
  const part = (value: object) => b64(Buffer.from(JSON.stringify(value)));
  const exp = Math.floor(now.getTime() / 1000) + 12 * 3600;
  const data = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp, sub: subject })}`;
  // JOSE wants the raw 64-byte r‖s, not DER.
  const signature = sign("sha256", Buffer.from(data), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${data}.${b64(signature)}, k=${keys.publicKey}`;
}

const hkdf = (ikm: Buffer, salt: Buffer, info: Buffer | string, length: number) => Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from(info), length));

/** RFC 8291 §3.4 and RFC 8188 §2.2: the content encryption key and nonce. Exported for the vector test. */
export function keySchedule(ecdhSecret: Buffer, authSecret: Buffer, uaPublic: Buffer, asPublic: Buffer, salt: Buffer) {
  const ikm = hkdf(ecdhSecret, authSecret, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32);
  return { cek: hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16), nonce: hkdf(ikm, salt, "Content-Encoding: nonce\0", 12) };
}

/**
 * The request body for one push: `salt ‖ rs ‖ 65 ‖ as_public ‖ ciphertext ‖ tag`, one record. Every call makes a
 * fresh key pair and salt; `fixed` exists only for the RFC vector test. Throws on a key that is not on the curve.
 */
export function encryptPayload(uaPublic: string, authSecret: string, plaintext: string, fixed?: { asPrivate: Buffer; salt: Buffer }) {
  const data = Buffer.from(plaintext);
  if (data.length > MAX_PLAINTEXT) throw new Error("push payload too large");
  const ua = Buffer.from(uaPublic, "base64url");
  const ecdh = createECDH("prime256v1");
  if (fixed) ecdh.setPrivateKey(fixed.asPrivate);
  else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const salt = fixed?.salt ?? randomBytes(16);
  const { cek, nonce } = keySchedule(ecdh.computeSecret(ua), Buffer.from(authSecret, "base64url"), ua, asPublic, salt);
  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header[20] = asPublic.length;
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  // 0x02: the last (and only) record, no padding.
  return Buffer.concat([header, asPublic, cipher.update(Buffer.concat([data, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
}
