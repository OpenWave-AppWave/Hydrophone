// Another Ocean app (017): plays MailOcean or ADTsunami, with its own signing so that a mistake in the app's library
// cannot hide. POST /__ocean/expect { app, code } takes that code from Hydrophone; POST /__ocean/join { app, code }
// connects with a code Hydrophone made; POST /__ocean/emit { type, data, id?, actor? } sends a signed event and answers
// what came back; GET /__ocean/events lists the events received; POST /__ocean/file { id, base64 } has a recording to fetch.
import { createHmac, randomBytes, randomUUID } from "node:crypto";

const APP_URL = "http://web:3000";
const OWN_URL = "http://fake-ai:3006";
const state = { expected: null, connection: null, events: [], files: new Map() };

const newSecret = () => `whsec_${randomBytes(32).toString("base64")}`;
const mac = (secret, id, at, text) => `v1,${createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${at}.${text}`).digest("base64")}`;

/** Sends one signed event to Hydrophone; answers its status and body. */
async function emit({ id: connection, app, address, secretOut }, { type, data, id = randomUUID(), actor = null }) {
  const at = String(Math.floor(Date.now() / 1000));
  const text = JSON.stringify({ id, type, version: 1, occurredAt: new Date().toISOString(), origin: app, actor, data });
  const answer = await fetch(new URL("/api/v1/connections/events", address), {
    method: "POST",
    headers: { "Content-Type": "application/json", "ocean-connection": connection, "webhook-id": id, "webhook-timestamp": at, "webhook-signature": mac(secretOut, id, at, text) },
    body: text,
    signal: AbortSignal.timeout(10_000),
  });
  return { status: answer.status, body: await answer.json().catch(() => null) };
}

/** What Hydrophone sends to the other app: its pairing request and its events. */
export async function oceanPeer(req, res, url, json, body) {
  const text = await body(req);
  const refuse = (status, code) => json(res, status, { error: { code, message: code } });
  if (url.pathname.endsWith("/pair")) {
    const input = JSON.parse(text);
    const { expected } = state;
    if (!expected || input.code !== expected.code) return refuse(403, "code_invalid");
    state.expected = null;
    const connection = { id: input.connectionId, app: expected.app, address: input.baseUrl, secretOut: input.secret, secretIn: newSecret() };
    const back = await emit(connection, { type: "connection.verify", data: {} });
    if (back.body?.result?.app !== input.app) return refuse(502, "verify_failed");
    if (back.body.result.baseUrl !== OWN_URL) return refuse(403, "wrong_address");
    state.connection = connection;
    return json(res, 200, { app: expected.app, secret: connection.secretIn, contractVersion: 1 });
  }
  const { connection } = state;
  const [id, at] = [req.headers["webhook-id"], req.headers["webhook-timestamp"]];
  if (!connection || req.headers["ocean-connection"] !== connection.id || req.headers["webhook-signature"] !== mac(connection.secretIn, id, at, text)) return refuse(401, "unauthorized");
  const event = JSON.parse(text);
  if (url.pathname.endsWith("/files")) {
    const file = state.files.get(event.recordingId);
    if (!file || event.file !== "recording") return refuse(404, "not_found");
    res.writeHead(200, { "Content-Type": "application/octet-stream" });
    return res.end(file.subarray(event.offset, event.offset + 16 * 1024 * 1024));
  }
  state.events.push(event);
  if (event.type === "connection.verify") return json(res, 200, { status: "applied", result: { app: connection.app, contractVersion: 1, baseUrl: connection.address } });
  if (event.type === "connection.closed") state.connection = null;
  return json(res, 200, { status: "applied", result: {} });
}

/** The specs' controls of the other app. */
export async function oceanControl(req, res, url, json, body) {
  if (req.method === "GET") return json(res, 200, state.events);
  const input = JSON.parse(await body(req));
  if (url.pathname === "/__ocean/file") {
    state.files.set(input.id, Buffer.from(input.base64, "base64"));
    return json(res, 200, {});
  }
  if (url.pathname === "/__ocean/expect") {
    state.expected = input;
    return json(res, 200, { address: OWN_URL });
  }
  if (url.pathname === "/__ocean/join") {
    // Known before we ask: Hydrophone calls back before it answers.
    state.connection = { id: randomUUID(), app: input.app, address: APP_URL, secretIn: newSecret() };
    const { connection } = state;
    const answer = await fetch(new URL("/api/v1/connections/pair", APP_URL), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: input.code, connectionId: connection.id, app: input.app, baseUrl: OWN_URL, secret: connection.secretIn, contractVersion: 1 }),
      signal: AbortSignal.timeout(20_000),
    });
    const reply = await answer.json();
    if (answer.status === 200) connection.secretOut = reply.secret;
    else state.connection = null;
    return json(res, 200, { status: answer.status, error: reply.error?.code ?? null });
  }
  if (url.pathname === "/__ocean/emit" && state.connection) return json(res, 200, await emit(state.connection, input));
  return json(res, 404, { error: "not found" });
}
