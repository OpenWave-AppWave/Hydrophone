import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appConnection, type ConnectedApp, deal, externalRef, person, pipelineStage, user, voiceChange } from "@/db/schema";
import { CURRENCIES, MAX_AMOUNT_MINOR } from "@/lib/crm-constants";
import { email as emailInput, MAX, type PersonInput } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { createDeal } from "@/lib/deals";
import { changedFields, currentValues } from "@/lib/extraction/context";
import { cut, type EventData, type EventResult, fromMinor, sameOrigin } from "@/lib/ocean/contract";
import { type Actor, originOf } from "@/lib/origin";
import { createPerson, type SentAs, updatePerson } from "@/lib/people";
import { activePipelines } from "@/lib/pipelines";
import { type ReceivedAdLead, type ReceivedEmail, saveReceived } from "@/lib/received";
import type { Tx } from "@/lib/team";
import { type Reply, refused } from "./inbox";
import { client } from "./peer";

/** 017 (US2): a lead another Ocean app sends becomes a person, a deal and an entry on the timeline. */
export const APP_NAMES: Record<ConnectedApp, string> = { mailocean: "MailOcean", adtsunami: "ADTsunami" };
/** The one kind of record each app sends: a person link is known by the id alone. */
export const SENDS: Record<ConnectedApp, string> = { mailocean: "contact", adtsunami: "lead" };
export type Sender = { id: string; app: ConnectedApp; baseUrl: string };

export const actorOf = (from: Sender) => ({ memberId: null, origin: { kind: "connection", id: from.id, name: APP_NAMES[from.app] } }) satisfies Actor;
export const recordUrl = (path: "people" | "deals", id: string) => new URL(`/${path}/${id}`, process.env.BETTER_AUTH_URL).href;

/** One line of outside text (K15): nothing that hides, turns the direction or breaks the line. */
export const oneLine = (value: string | null | undefined, max: number = MAX.name) =>
  cut((value ?? "").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/[\p{C}\s]+/gu, " ").trim(), max).trim();
/** A date Postgres and every page can show, or the time the event was made. */
export const dateOr = (value: string, fallback: string) => (value >= "1970" && value < "2200" ? value : fallback);
/** Members open these: only the app itself. In a test of two local apps the browser knows it as localhost. */
const leadsThere = (url: string, baseUrl: string) => sameOrigin(url, baseUrl) || (Boolean(client.testHosts?.length) && URL.canParse(url) && new URL(url).hostname === "localhost");

/** For the other app's window: where a lead can go and whose it can be (FR-009). */
export async function dealOptions(): Promise<EventResult<"options.get">> {
  const [pipelines, members] = await Promise.all([activePipelines(), db.select({ id: user.id, name: user.name, email: user.email }).from(user).where(sql`${user.deactivatedAt} is null`).orderBy(user.name)]);
  return { kind: "deals", pipelines: pipelines.map((p) => ({ id: p.id, name: p.name, stages: p.stages.filter((s) => s.kind === "open").map(({ id, name }) => ({ id, name })) })), members };
}

/** Where a deal came from, for its page (FR-005). */
export async function sourceOf(dealId: string) {
  const [row] = await db.select({ app: appConnection.app, url: externalRef.url }).from(externalRef).innerJoin(appConnection, eq(appConnection.id, externalRef.connectionId)).where(and(eq(externalRef.localType, "deal"), eq(externalRef.localId, dealId), isNotNull(externalRef.url)));
  return row?.url ? { name: APP_NAMES[row.app], url: row.url } : null;
}

/** One event about a record of the other app at a time. */
export const lockRef = (tx: Tx, connectionId: string, ref: { type: string; id: string }) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ocean_ref:${connectionId}:${ref.type}:${ref.id}`}, 0))`);

type Lead = EventData<"record.send">;
type Known = { id: string; created: boolean };

/** Who the lead is: a new person's fields, or what fills the gaps of one we know (FR-011, FR-012). */
function personOf({ person: given }: Lead): PersonInput | null {
  const address = emailInput.safeParse(given.email ?? "").data ?? null;
  const phone = oneLine(given.phone, MAX.phone) || null;
  const name = oneLine(given.name, MAX.name * 2) || address?.split("@")[0] || phone;
  if (!name) return null;
  const [first, ...last] = name.split(" ");
  return { firstName: cut(first, MAX.name), lastName: cut(last.join(" "), MAX.name) || null, email: address, phone, title: oneLine(given.title, MAX.title) || null, companyId: null };
}

/** Records of other apps that may point to one person. */
const MAX_LEADS = 50;

/** Whether the lead gives the name the person has here: an address can be shared, or typed in by a stranger. */
const sameName = (given: PersonInput, held: { firstName: string | null; lastName: string | null }) =>
  given.firstName.toLowerCase() === held.firstName?.toLowerCase() && (!given.lastName || !held.lastName || given.lastName.toLowerCase() === held.lastName.toLowerCase());

/** False: the person was deleted a moment ago. */
async function fillGaps(tx: Tx, id: string, given: PersonInput, actor: Actor): Promise<boolean> {
  const before = await currentValues(tx, "person", id, true);
  if (!before) return false;
  const held = before.raw as Record<keyof PersonInput, string | null>;
  const input: PersonInput = {
    firstName: held.firstName!,
    lastName: held.lastName ?? (sameName(given, held) ? given.lastName : null),
    email: held.email ?? given.email,
    phone: held.phone ?? (sameName(given, held) ? given.phone : null),
    title: held.title ?? (sameName(given, held) ? given.title : null),
    companyId: held.companyId,
  };
  if (!Object.entries(input).some(([field, value]) => value !== held[field as keyof PersonInput])) return true;
  const saved = await updatePerson(id, input, tx);
  // The address is somebody else's here: the person keeps none.
  if (!saved.ok && saved.error === "email_taken") await updatePerson(id, { ...input, email: held.email }, tx);
  const rows = changedFields(before.raw, (await currentValues(tx, "person", id))!.raw);
  if (rows.length) await tx.insert(voiceChange).values(rows.map((r) => ({ ...r, recordType: "person" as const, recordId: id, source: "connection" as const, ...originOf(actor) })));
  return true;
}

/** By the address, else a new one; a phone or a name never decide (FR-011). */
async function findOrCreate(tx: Tx, given: PersonInput, actor: Actor): Promise<Known> {
  if (given.email) {
    const [known] = await tx.select({ id: person.id }).from(person).where(eq(person.email, given.email)).for("update");
    if (known) return { id: known.id, created: false };
  }
  const saved = await createPerson(actor, given, tx);
  if (saved.ok) return { id: saved.id, created: true };
  // Another event with the same address was a moment faster.
  if (saved.error === "email_taken" && saved.personId) return { id: saved.personId, created: false };
  throw new Error("cannot save the person of a lead");
}

/**
 * `record.send`, inside the transaction of `receive`: everything or nothing. The links decide what is known: the person
 * and the deal of this record of this app, and the reply it came with. A link whose record was deleted here refuses the
 * lead for good.
 */
export async function receiveLead(tx: Tx, from: Sender, data: Lead, sentBy: string | null, occurredAt: string): Promise<Reply<EventResult<"record.send">>> {
  const { ref } = data;
  if (ref.type !== SENDS[from.app]) return refused(400, "invalid");
  // Two events about one record wait for each other, so it never gets two deals (FR-013).
  await lockRef(tx, from.id, ref);
  const links = await tx
    .select({ type: externalRef.remoteType, localId: externalRef.localId, erasedAt: externalRef.erasedAt, erasedBy: sql<string | null>`${externalRef.status}->>'erasedBy'` })
    .from(externalRef)
    .where(and(eq(externalRef.connectionId, from.id), or(and(inArray(externalRef.remoteType, [ref.type, "person"]), eq(externalRef.remoteId, ref.id)), data.email ? and(eq(externalRef.remoteType, "email"), eq(externalRef.remoteId, data.email.id)) : undefined)));
  const linkOf = (type: string) => links.find((l) => l.type === type);
  const [knownPerson, knownDeal] = [linkOf("person"), linkOf(ref.type)];
  // Deleted here, or deleted there: nothing about it comes again.
  if ([knownPerson, knownDeal].some((l) => l?.erasedAt || l?.erasedBy)) return refused(409, "erased_here");
  const given = personOf(data);
  if (!given) return refused(400, "invalid");

  const actor = actorOf(from);
  const { target } = data;
  const uuid = (value: string) => z.uuid().safeParse(value).success;
  // Only where `dealOptions` offers: a lead does not arrive already won.
  const [stage] = uuid(target.stageId) && uuid(target.pipelineId) ? await tx.select({ kind: pipelineStage.kind }).from(pipelineStage).where(eq(pipelineStage.id, target.stageId)) : [];
  if (!knownDeal && stage?.kind !== "open") return refused(409, "target_missing");
  // The deal before the person, as a member's save locks them.
  if (knownDeal && !(await tx.select({ id: deal.id }).from(deal).where(eq(deal.id, knownDeal.localId)).for("key share")).length) return refused(409, "erased_here");
  const who = knownPerson ? { id: knownPerson.localId, created: false } : await findOrCreate(tx, given, actor);
  if (!who.created && !(await fillGaps(tx, who.id, given, actor))) {
    if (knownPerson) return refused(409, "erased_here");
    throw new Error("the person of a lead was deleted meanwhile");
  }
  // Every record keeps the name it was sent with, and each of them is looked for in what an assistant reads.
  if (!knownPerson && !who.created && (await tx.$count(externalRef, and(eq(externalRef.localType, "person"), eq(externalRef.localId, who.id)))) >= MAX_LEADS) return refused(400, "invalid");

  const name = [given.firstName, given.lastName].filter(Boolean).join(" ");
  const company = oneLine(data.person.company) || null;
  // An amount in a currency the app does not hold (or too large for it) is only told in the entry.
  const { amountMinor, currency } = data.deal;
  const held = (amountMinor ?? 0) <= MAX_AMOUNT_MINOR ? CURRENCIES.find((c) => c === currency) : undefined;
  const amount = amountMinor !== null && currency && !held ? `${fromMinor(amountMinor, currency) ?? amountMinor} ${currency}` : null;
  const title = oneLine(data.deal.title, MAX.title) || given.firstName;
  let what: Known;
  if (knownDeal) what = { id: knownDeal.localId, created: false };
  else {
    const saved = await createDeal(
      actor,
      { title, amount: held ? amountMinor : null, currency: held ?? "PLN", pipelineId: target.pipelineId, stageId: target.stageId, ownerId: target.ownerId, companyId: null, personId: who.id, expectedClose: null, lostReason: null },
      tx,
    );
    // The stage was archived or the owner left since the window was opened.
    if (!saved.ok) return refused(409, "target_missing");
    what = { id: saved.id, created: true };
  }

  const url = leadsThere(data.url, from.baseUrl) ? data.url : null;
  // Matched by address, but under another name: a member has to see who wrote (and that the phone was not taken over).
  const [there] = who.created ? [] : await tx.select({ firstName: person.firstName, lastName: person.lastName }).from(person).where(eq(person.id, who.id));
  const writer = there && !sameName(given, there) ? [name, given.phone].filter(Boolean).join(", ") : null;
  const common = { dealId: what.id, sentBy: oneLine(sentBy) || null, company, amount, writer };
  const entry: ReceivedEmail | ReceivedAdLead | null =
    data.email && !linkOf("email")
      ? { type: "email", ...common, subject: oneLine(data.email.subject, 1000), from: oneLine(data.email.from, 500), receivedAt: dateOr(data.email.receivedAt, occurredAt), verified: data.email.verified, truncated: data.email.truncated }
      : // What an ad said about the lead belongs to its first arrival.
        what.created && !data.email
        ? {
            type: "ad_lead",
            ...common,
            createdAt: dateOr(data.attribution?.createdAt ?? occurredAt, occurredAt),
            platform: oneLine(data.attribution?.platform) || null,
            organic: data.attribution?.organic ?? false,
            form: oneLine(data.attribution?.form?.name) || null,
            campaign: oneLine(data.attribution?.campaign?.name) || null,
            adset: oneLine(data.attribution?.adset?.name) || null,
            ad: oneLine(data.attribution?.ad?.name) || null,
            answers: data.answers,
          }
        : null;
  const noteId = entry && (await saveReceived(tx, actor, who.id, entry, { body: data.email?.body }));

  await tx
    .insert(externalRef)
    .values([
      { connectionId: from.id, remoteType: "person", remoteId: ref.id, localType: "person", localId: who.id, url, status: { name } satisfies SentAs },
      { connectionId: from.id, remoteType: ref.type, remoteId: ref.id, localType: "deal", localId: what.id, url, status: { title } satisfies SentAs },
      ...(noteId && data.email ? [{ connectionId: from.id, remoteType: "email", remoteId: data.email.id, localType: "note" as const, localId: noteId, url }] : []),
    ])
    .onConflictDoUpdate({ target: [externalRef.connectionId, externalRef.remoteType, externalRef.remoteId], set: { url: sql`excluded.url` }, setWhere: sql`${externalRef.erasedAt} is null` });
  const made = [...(who.created ? [{ recordType: "person" as const, recordId: who.id }] : []), ...(what.created ? [{ recordType: "deal" as const, recordId: what.id }] : [])];
  if (made.length) await tx.insert(voiceChange).values(made.map((r) => ({ ...r, field: null, source: "connection" as const, ...originOf(actor) })));
  return { ok: true, value: { person: { id: who.id, url: recordUrl("people", who.id) }, deal: { id: what.id, url: recordUrl("deals", what.id) }, created: { person: who.created, deal: what.created } } };
}
