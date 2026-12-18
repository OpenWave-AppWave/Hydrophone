import { createECDH, createPublicKey, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { encryptPayload, generateVapidKeys, keySchedule, MAX_PLAINTEXT, vapidAuthorization } from "./crypto";

// RFC 8291 Appendix A (and §5 for the final message).
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  ecdhSecret: "kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs",
  cek: "oIhVW04MRdy2XN9CiKLxTg",
  nonce: "4h_95klXJ5E_qnoN",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  message:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const bytes = (value: string) => Buffer.from(value, "base64url");
const ua = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return ecdh.getPublicKey().toString("base64url");
};

describe("encryptPayload", () => {
  it("reproduces the RFC 8291 Appendix A vector byte for byte", () => {
    const { cek, nonce } = keySchedule(bytes(RFC.ecdhSecret), bytes(RFC.auth), bytes(RFC.uaPublic), bytes(RFC.asPublic), bytes(RFC.salt));
    expect(cek.toString("base64url")).toBe(RFC.cek);
    expect(nonce.toString("base64url")).toBe(RFC.nonce);
    const body = encryptPayload(RFC.uaPublic, RFC.auth, RFC.plaintext, { asPrivate: bytes(RFC.asPrivate), salt: bytes(RFC.salt) });
    expect(body.subarray(0, 86).toString("base64url")).toBe(RFC.header);
    expect(body.toString("base64url")).toBe(RFC.message);
  });

  it("uses a fresh salt and key per call, and caps the plaintext", () => {
    const key = ua();
    const a = encryptPayload(key, RFC.auth, "hello");
    const b = encryptPayload(key, RFC.auth, "hello");
    expect(a.subarray(0, 16)).not.toEqual(b.subarray(0, 16));
    expect(a.subarray(21, 86)).not.toEqual(b.subarray(21, 86));
    expect(a.length).toBe(86 + 5 + 17);
    expect(encryptPayload(key, RFC.auth, "x".repeat(MAX_PLAINTEXT)).length).toBe(4096);
    expect(() => encryptPayload(key, RFC.auth, "x".repeat(MAX_PLAINTEXT + 1))).toThrow();
  });

  it("throws on a key that is not on the curve", () => {
    const bad = Buffer.alloc(65, 1);
    bad[0] = 4;
    expect(() => encryptPayload(bad.toString("base64url"), RFC.auth, "x")).toThrow();
  });
});

describe("VAPID", () => {
  const endpoint = "https://fcm.googleapis.com/fcm/send/abc?x=1";
  const now = new Date("2026-12-18T10:00:00Z");

  it("signs an ES256 JWT that verifies against the k= key", () => {
    const keys = generateVapidKeys();
    expect(bytes(keys.publicKey)).toHaveLength(65);
    expect(bytes(keys.publicKey)[0]).toBe(4);
    const [, token, k] = vapidAuthorization(endpoint, "mailto:push@example.com", keys, now).match(/^vapid t=([^,]+), k=(.+)$/)!;
    expect(k).toBe(keys.publicKey);
    const [header, claims, signature] = token.split(".");
    expect(token.split(".")).toHaveLength(3);
    expect(JSON.parse(bytes(header).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    const { aud, exp, sub } = JSON.parse(bytes(claims).toString());
    expect(aud).toBe("https://fcm.googleapis.com");
    expect(exp - now.getTime() / 1000).toBeGreaterThan(0);
    expect(exp - now.getTime() / 1000).toBeLessThanOrEqual(24 * 3600);
    expect(sub).toBe("mailto:push@example.com");
    expect(bytes(signature)).toHaveLength(64);
    const raw = bytes(k);
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: raw.subarray(1, 33).toString("base64url"), y: raw.subarray(33).toString("base64url") }, format: "jwk" });
    const check = (data: string) => verify("sha256", Buffer.from(data), { key, dsaEncoding: "ieee-p1363" }, bytes(signature));
    expect(check(`${header}.${claims}`)).toBe(true);
    const tampered = Buffer.from(JSON.stringify({ aud, exp: exp + 3600, sub })).toString("base64url");
    expect(check(`${header}.${tampered}`)).toBe(false);
  });
});
