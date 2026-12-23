import { z } from "zod";
import { db, withoutQueryValues } from "@/lib/db";
import { CONNECTION_HEADER, CONTRACT_VERSION, errorBody, type EventReply, parseEvent } from "@/lib/ocean/contract";
import { deliveryFrom, readBody, verify } from "@/lib/ocean/signature";
import { allow, clientIp, secondsLeft } from "@/lib/rate-limit";
import type { Tx } from "@/lib/team";
import { acceptPairing, closeConnection, incoming } from "./connections";
import { receiveErased } from "./erased";
import { receive, type Reply } from "./inbox";
import { dealOptions, receiveLead } from "./receive";
import { MAX_TURNS, receiveRecording } from "./recordings";

// 017: what the other Ocean apps send. Outside the proxy: each request proves itself here, with a pairing code or a signature.

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
const refuse = (status: number, code: string, headers?: Record<string, string>) => answer(status, errorBody(code, code), headers);
const reply = (status: EventReply["status"], result: unknown) => answer(200, { status, result } satisfies EventReply);

/** Runs a handler behind a limit per visitor; an error says nothing but that there was one. */
const guarded = (name: string, perMinute: number, handle: (request: Request) => Promise<Response>) => async (request: Request) => {
  const key = `${name}:${clientIp(request.headers)}`;
  if (!allow(key, perMinute, 60_000)) return refuse(429, "rate_limited", { "Retry-After": String(secondsLeft(key)) });
  try {
    return await withoutQueryValues(handle(request));
  } catch (error) {
    console.error(`${name}: failed (${error instanceof Error ? error.name : "unknown"})`);
    return refuse(500, "internal");
  }
};

function json(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    return null;
  }
}

export const pairRoute = guarded("ocean-pair", 10, async (request) => {
  const body = await readBody(request, 4096);
  if (!body) return refuse(413, "too_large");
  const { status, body: result } = await acceptPairing(json(body));
  return answer(status, result);
});

export const eventRoute = guarded("ocean-events", 600, async (request) => {
  const id = z.uuid().safeParse(request.headers.get(CONNECTION_HEADER));
  const connectionId = id.data?.toLowerCase() ?? "";
  const connection = id.success ? await incoming(connectionId) : null;
  if (!connection) return refuse(401, "unauthorized");
  if (connection.state === "closed") return refuse(410, "closed");
  const bytes = await readBody(request);
  if (!bytes) return refuse(413, "too_large");
  const delivery = deliveryFrom(request.headers, bytes);
  if (!connection.secret || !verify(delivery, connection.secret)) return refuse(401, "unauthorized");
  const body = json(bytes);
  // Counted before each one is checked.
  const segments = (body as { data?: { transcript?: { segments?: unknown } } } | null)?.data?.transcript?.segments;
  if (Array.isArray(segments) && segments.length > MAX_TURNS) return refuse(400, "invalid");
  const parsed = parseEvent(body);
  if (!parsed.ok) return parsed.error === "unknown_type" ? reply("ignored", null) : refuse(400, "invalid");
  // The signed id is the event's own, and an app speaks only for itself.
  if (parsed.event.id !== delivery.id || parsed.event.origin !== connection.app) return refuse(400, "invalid");
  if (parsed.type === "connection.verify") return reply("applied", { app: "hydrophone", contractVersion: CONTRACT_VERSION, baseUrl: connection.baseUrl });
  if (connection.state !== "active") return refuse(401, "unauthorized");
  if (parsed.type === "connection.closed") {
    await db.transaction((tx) => closeConnection(tx, connectionId, null));
    return reply("applied", {});
  }
  const from = { id: connectionId, app: connection.app, baseUrl: connection.baseUrl };
  const once = async (work: (tx: Tx) => Promise<Reply<unknown>>) => {
    const done = await receive(connectionId, parsed.event.id, parsed.type, work);
    if (!done) return refuse(410, "closed");
    return done.reply.ok ? reply(done.repeated ? "duplicate" : "applied", done.reply.value) : refuse(done.reply.status, done.reply.code);
  };
  if (parsed.type === "options.get") return reply("applied", parsed.event.data.kind === "deals" ? await dealOptions() : { kind: "campaigns", accepts: false, campaigns: [] });
  // Two apps may share an address, so the limit above is not one app's own.
  if (!allow(`ocean-records:${connectionId}`, 120, 60_000)) return refuse(429, "rate_limited", { "Retry-After": String(secondsLeft(`ocean-records:${connectionId}`)) });
  if (parsed.type === "record.send") {
    const { event } = parsed;
    return once((tx) => receiveLead(tx, from, event.data, event.actor?.name ?? null, event.occurredAt));
  }
  if (parsed.type === "recording.send") {
    const { event } = parsed;
    return once((tx) => receiveRecording(tx, from, event.data, event.actor?.name ?? null, event.occurredAt));
  }
  if (parsed.type === "record.erased") {
    const { data } = parsed.event;
    return once((tx) => receiveErased(tx, from, data));
  }
  return refuse(422, "unsupported");
});
