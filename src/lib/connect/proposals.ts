import { and, desc, eq, gt, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { ProposalView } from "@/components/proposals/proposal-row";
import { apiKey, appConnection, company, deal, externalRef, note, oauthGrant, oceanProposal, person, piiToken, voiceChange } from "@/db/schema";
import { type Link, peopleAround, recordIds } from "@/lib/api/people";
import { stamp } from "@/lib/api/read";
import { linkedRecord } from "@/lib/crm-read";
import { db, withoutQueryValues } from "@/lib/db";
import { applyOne, type Sink } from "@/lib/extraction/apply";
import { currentValues, duplicates } from "@/lib/extraction/context";
import { FIELDS, type Option, type ProposalKind, type RecordType, TARGET_TYPE } from "@/lib/extraction/schema";
import type { NoteParent } from "@/lib/notes";
import { findTokens, unmask, unmaskFor } from "@/lib/ocean/pii";
import type { McpPrincipal } from "@/lib/ocean/mcp";
import { type Actor, originOf } from "@/lib/origin";
import { type Stays, staysWithout } from "@/lib/people";
import { lockStage } from "@/lib/pipelines";
import { actorIsActive } from "@/lib/team";
import { APP_NAMES } from "./receive";
import { tokens } from "./tokens";

/**
 * 017 (FR-038, FR-039, K24): what AI clients propose. Nothing here is written to the CRM until a member confirms, as they
 * edited it, through the same `applyOne` as the proposals of a voice note. The tokens in a proposal are turned back into
 * values only for a member; whatever the values are, the client that proposed gets the same answer.
 */
type Values = Record<string, string>;
export type About = { type: RecordType; id: string };
const DAYS = 14;
/** Waiting proposals of one key; a member could not look through more. */
const MAX_PENDING = 100;
const PAGE = 20;
const TABLES = { person, company, deal };
const origin = () => new URL(process.env.BETTER_AUTH_URL ?? "http://localhost:3003").origin;

/** Keeps a proposal; `values` as the forms hold them, with the client's tokens. */
export async function propose(key: McpPrincipal, kind: ProposalKind, about: About | null, values: Values): Promise<{ ok: true; value: { proposalId: string; url: string } } | { ok: false; code: string }> {
  return db.transaction(async (tx) => {
    // Locked: a key or a sign-in ended meanwhile leaves nothing waiting, and two calls cannot both take the last place.
    const [live] = key.signedIn
      ? await tx.select({ id: oauthGrant.id }).from(oauthGrant).where(and(eq(oauthGrant.id, key.id), isNull(oauthGrant.revokedAt))).for("update")
      : await tx.select({ id: apiKey.id }).from(apiKey).where(and(eq(apiKey.id, key.id), isNull(apiKey.revokedAt))).for("update");
    if (!live) return { ok: false, code: "key_revoked" };
    if ((await tx.$count(oceanProposal, and(eq(oceanProposal.sourceId, key.id), eq(oceanProposal.state, "pending")))) >= MAX_PENDING) return { ok: false, code: "too_many_pending" };
    let version: string | null = null;
    if (about) {
      const table = TABLES[about.type];
      // Held until the proposal is stored: a deletion then takes it along.
      const [record] = await tx.select({ version: stamp(table.updatedAt) }).from(table).where(eq(table.id, about.id)).for("key share");
      if (!record) return { ok: false, code: "not_found" };
      version = record.version;
    }
    const [row] = await tx
      .insert(oceanProposal)
      .values({ source: "mcp", sourceId: key.id, sourceName: key.name, kind, subjectType: about?.type, subjectId: about?.id, subjectVersion: version, params: { values }, expiresAt: new Date(Date.now() + DAYS * 86_400_000) })
      .returning({ id: oceanProposal.id });
    return { ok: true, value: { proposalId: row.id, url: `${origin()}/confirm?p=${row.id}` } };
  });
}

/** What an AI client proposed; what was deleted in another app is a decision of its own (`Erasure`). */
type Row = typeof oceanProposal.$inferSelect & { kind: ProposalKind; subjectType: RecordType | null };
const fromAi = (row: typeof oceanProposal.$inferSelect): row is Row => !row.kind.startsWith("erase_");
const waiting = () => and(eq(oceanProposal.state, "pending"), gt(oceanProposal.expiresAt, new Date()));
export const waitingProposals = () => db.$count(oceanProposal, waiting());

/** What the texts of a proposal are about: the people of these records are hidden in them again when they are read. */
function linkOf(row: Row, values: Values): Link | null {
  if (row.kind === "create_deal") return values.personId || values.companyId ? { personId: values.personId || null, companyId: values.companyId || null } : null;
  if (row.kind === "create_task" || row.kind === "add_note") {
    const [type, id] = (values.link ?? "").split(":");
    return id ? { [`${type}Id`]: id } : null;
  }
  return row.kind.startsWith("update") ? { [`${row.subjectType}Id`]: row.subjectId } : null;
}

/** The values with the tokens put back, for a member; null: someone they stand for was deleted, or is not part of the record in `link`. */
async function decoded(row: Row, link = linkOf(row, row.params.values ?? {})): Promise<Values | null> {
  const given = row.params.values ?? {};
  const used = findTokens(Object.values(given).join("\n"));
  if (!link) {
    const result = await unmask(given, tokens.store);
    if (!result.ok) return null;
    const { name, ...values } = result.value;
    if (row.kind !== "create_person") return result.value;
    const [first, ...last] = (name ?? "").trim().split(/\s+/);
    return { firstName: first, lastName: last.join(" "), ...values };
  }
  const subjects = (await peopleAround([link])).subjects(link);
  if (used.length) {
    const linked = await tokens.store.linked(used, recordIds(subjects));
    if (used.some((token) => !linked.has(token))) return null;
  }
  const result = await unmaskFor(given, subjects, tokens.store);
  return result.ok ? result.value : null;
}

const nameOf = async (type: string, id: string) => (await linkedRecord({ personId: null, companyId: null, dealId: null, [`${type}Id`]: id }))?.label;
/** People or companies a new one may already be. */
const alike = async (kind: ProposalKind, values: Values) => (kind === "create_person" || kind === "create_company" ? await duplicates(kind === "create_person" ? "person" : "company", { ...values, name: values.name ?? "" }) : null);

/** 017 (FR-025, FR-049): someone or a recording `app` sent was deleted there. */
export type Erasure = { id: string; app: string; createdAt: Date; what: "person" | "recording"; name: string; /** Other names they were sent with: only the address matched. */ sentAs: string[]; /** Titles that stay without them. */ stays: Stays; href: string };
async function erasure(row: typeof oceanProposal.$inferSelect): Promise<Erasure> {
  const common = { id: row.id, app: row.sourceName, createdAt: row.createdAt, sentAs: [], stays: { titles: [], more: 0 } };
  if (row.subjectType === "person") {
    // Several apps, or several records of one, may have told of the same person: one decision answers all of them.
    const told = await db
      .select({ app: appConnection.app, name: sql<string | null>`${externalRef.status}->>'name'` })
      .from(externalRef)
      .innerJoin(appConnection, eq(appConnection.id, externalRef.connectionId))
      .where(and(eq(externalRef.localType, "person"), eq(externalRef.localId, row.subjectId!), sql`${externalRef.status}->>'erasedBy' = 'remote'`));
    const name = (await nameOf("person", row.subjectId!)) ?? "";
    const apps = [...new Set([row.sourceName, ...told.map((l) => APP_NAMES[l.app])])];
    return { ...common, app: apps.join(", "), what: "person", name, sentAs: [...new Set(told.flatMap((l) => (l.name && l.name.toLowerCase() !== name.toLowerCase() ? [l.name] : [])))], stays: await staysWithout(row.subjectId!), href: `/people/${row.subjectId}` };
  }
  const [entry] = await db.select({ personId: note.personId, name: sql<string | null>`${note.received}->>'fileName'` }).from(note).where(eq(note.id, row.subjectId!));
  return { ...common, what: "recording", name: entry?.name ?? "", href: `/people/${entry?.personId}#note-${row.subjectId}` };
}
export type OpenProposal = { id: string; client: string; createdAt: Date; /** The people it names are gone: it can only be dismissed. */ gone: boolean; /** The record changed after the AI client read it. */ moved: boolean; version: string | null; href: string | null; proposal: ProposalView };

async function open(row: Row): Promise<OpenProposal> {
  const values = await decoded(row);
  const target = row.kind.startsWith("update") ? row.subjectId : null;
  const type = TARGET_TYPE[row.kind];
  const labels: Values = {};
  const name = async (key: string, kind: string, id: string | undefined) => {
    const found = id && (await nameOf(kind, id));
    if (found) labels[key] = found;
  };
  let before: Values | undefined;
  let version: string | null = null;
  if (values && target && type) {
    const table = TABLES[type];
    const [now] = await db.select({ version: stamp(table.updatedAt) }).from(table).where(eq(table.id, target));
    version = now?.version ?? null;
    const form = (await currentValues(db, type, target))?.form ?? {};
    before = Object.fromEntries(Object.keys(values).map((f) => [f, form[f] ?? ""]));
    if (type === "deal") before.stageId = form.stageId;
    await name(target, type, target);
  }
  for (const v of [values, before]) {
    await name(v?.companyId ?? "", "company", v?.companyId);
    await name(v?.personId ?? "", "person", v?.personId);
  }
  if (values?.link) {
    const [kind, id] = values.link.split(":");
    await name(values.link, kind, id);
  }
  const same = values && (await alike(row.kind, values));
  return {
    id: row.id,
    client: row.sourceName,
    createdAt: row.createdAt,
    gone: !values,
    moved: Boolean(version && version !== row.subjectVersion),
    version,
    href: row.subjectType && `/${{ person: "people", company: "companies", deal: "deals" }[row.subjectType]}/${row.subjectId}`,
    proposal: { id: row.id, position: 0, kind: row.kind, targetId: target, payload: { values: values ?? {}, before, labels }, candidates: same?.options.length ? { target: { options: same.options, allowNew: true } } : null, status: "proposed", error: null },
  };
}

/** Waiting proposals, ready to look through: the one asked for, then the oldest of each client in turns, so none can hide the others'. */
export async function openProposals(first?: string): Promise<{ total: number; items: (OpenProposal | Erasure)[] }> {
  const [total, rows] = await Promise.all([waitingProposals(), db.select().from(oceanProposal).where(waiting()).orderBy(...(first ? [desc(eq(oceanProposal.id, first))] : []), sql`row_number() over (partition by ${oceanProposal.sourceId} order by ${oceanProposal.createdAt}, ${oceanProposal.id})`, oceanProposal.createdAt).limit(PAGE)]);
  const items: (OpenProposal | Erasure)[] = [];
  // One after another: each takes several queries, and other pages need the connections too.
  for (const row of rows) {
    if (fromAi(row)) items.push(await open(row));
    else items.push(await erasure(row));
  }
  return { total, items };
}

/** What a waiting decision would delete. */
export async function toErase(id: string): Promise<{ what: Erasure["what"]; id: string } | null> {
  const [row] = await db.select({ type: oceanProposal.subjectType, id: oceanProposal.subjectId }).from(oceanProposal).where(and(eq(oceanProposal.id, id), inArray(oceanProposal.kind, ["erase_person", "erase_recording"]), waiting()));
  return row?.id ? { what: row.type === "person" ? "person" : "recording", id: row.id } : null;
}

export type ConfirmInput = { id: string; /** The record as the member saw it. */ version: string | null; values: Values; /** An existing record instead of a new one, or "new". */ target: string };
export type ConfirmOutcome = { ok: true } | { ok: false; error: "proposal_gone" | "person_gone" | "record_changed" } | { ok: false; error: "invalid"; fields: Values; failed?: string; /** Who a new one may already be, after the member's edits. */ options?: Option[] };
class Refused extends Error {
  constructor(readonly outcome: ConfirmOutcome) {
    super("refused");
  }
}

/** Writes a proposal as the member edited it, with them as the one who confirmed and the AI client as the origin. */
export async function confirmProposal(memberId: string, input: ConfirmInput): Promise<ConfirmOutcome> {
  const [row] = await db.select().from(oceanProposal).where(and(eq(oceanProposal.id, input.id), waiting()));
  if (!row || !fromAi(row)) return { ok: false, error: "proposal_gone" };
  const proposed = await decoded(row);
  // Still waiting, but it names somebody deleted since: it can only be dismissed.
  if (!proposed) return { ok: false, error: "person_gone" };
  const update = row.kind.startsWith("update");
  // Only fields of this kind; an update touches only the fields that were proposed.
  const values = { ...proposed };
  for (const field of FIELDS[row.kind]) if (input.values[field] !== undefined && (!update || field in values)) values[field] = input.values[field];
  const fields: Values = {};
  for (const field of ["companyId", "personId"]) if (values[field] && !z.uuid().safeParse(values[field]).success) fields[field] = "not_found";
  const [, linkType, linkId] = /^(person|company|deal):([0-9a-f-]{36})$/.exec(values.link ?? "") ?? [];
  if (values.link && !linkId) fields.link = "not_found";
  // Moved to another record: whoever the text names must belong there too, or the client would read their name in it.
  const link = linkOf(row, values);
  if (!Object.keys(fields).length && JSON.stringify(link) !== JSON.stringify(linkOf(row, proposed)) && findTokens(Object.values(row.params.values ?? {}).join("\n")).length && (!link || !(await decoded(row, link)))) {
    for (const field of ["link", "personId", "companyId"]) if ((values[field] ?? "") !== (proposed[field] ?? "")) fields[field] = "names_someone_else";
  }
  const options = (await alike(row.kind, values))?.options;
  // Chosen among the ones shown, or nobody is alike and nobody was chosen: never a new record in place of the chosen one.
  const chosen = options?.some((o) => o.id === input.target);
  if (options && !chosen && input.target !== "new" && (options.length || input.target)) fields.target = "choose";
  if (Object.keys(fields).length) return { ok: false, error: "invalid", fields, ...(fields.target && { options }) };
  const target = update ? row.subjectId : chosen ? input.target : null;
  const actor: Actor = { memberId, origin: { kind: "mcp", id: row.sourceId, name: row.sourceName } };
  try {
    return await db.transaction(async (tx) => {
      // In one order with everything that ends a proposal: the member (a password reset), the stage, the record (their
      // deletions), and only then the proposal itself.
      if (!(await actorIsActive(tx, memberId))) return { ok: false, error: "proposal_gone" } as const;
      const type = TARGET_TYPE[row.kind];
      if (row.kind === "create_deal" || row.kind === "update_deal") {
        const [now] = target ? await tx.select({ stageId: deal.stageId }).from(deal).where(eq(deal.id, target)) : [];
        const stageId = values.stageId || now?.stageId;
        if (stageId && z.uuid().safeParse(stageId).success) await lockStage(tx, stageId);
      }
      if (row.subjectType) {
        const table = TABLES[row.subjectType];
        const [now] = await tx.select({ version: stamp(table.updatedAt) }).from(table).where(eq(table.id, row.subjectId!)).for(update ? "update" : "key share");
        if (!now) return { ok: false, error: "proposal_gone" } as const;
        if (update && now.version !== input.version) return { ok: false, error: "record_changed" } as const;
      }
      const held = chosen && type ? ((await currentValues(tx, type, input.target, true))?.form ?? {}) : null;
      // The records it links before the tokens, as a deletion takes them.
      for (const [key, table] of [["person", person], ["company", company], ["deal", deal]] as const) {
        const ids = [linkType === key ? linkId : "", key === "deal" ? "" : values[`${key}Id`]].filter((v) => z.uuid().safeParse(v).success);
        if (ids.length) await tx.select({ id: table.id }).from(table).where(inArray(table.id, ids)).orderBy(table.id).for("key share");
      }
      // Decoded before the transaction: a person deleted since took their tokens along, and their name must not come back.
      const used = [...new Set(findTokens(Object.values(row.params.values ?? {}).join("\n")))];
      if (used.length && (await tx.select({ token: piiToken.token }).from(piiToken).where(inArray(piiToken.token, used)).orderBy(piiToken.token).for("key share")).length < used.length) return { ok: false, error: "person_gone" } as const;
      // The second of two members finds it decided.
      const [mine] = await tx.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.id, row.id), waiting())).for("update");
      if (!mine) return { ok: false, error: "proposal_gone" } as const;
      // The member sees no values of the one they chose: what it already holds stays, only gaps are filled.
      if (held) for (const field of Object.keys(values)) if (held[field]) delete values[field];
      const changes: (typeof voiceChange.$inferInsert)[] = [];
      const sink: Sink = {
        record: (recordType, recordId, field, before, after) => changes.push({ recordType, recordId, field, before: before ?? null, after: after ?? null, actorId: memberId, source: "mcp", ...originOf(actor) }),
        touched: [],
        current: { personId: null, companyId: null, dealId: null },
      };
      const applied = await applyOne(tx, row.kind, target, values, linkId ? ({ [`${linkType}Id`]: linkId } as NoteParent) : null, actor, sink, undefined);
      if ("errors" in applied) throw new Refused({ ok: false, error: "invalid", fields: applied.errors });
      if ("error" in applied) throw new Refused({ ok: false, error: "invalid", fields: {}, failed: applied.error });
      if (changes.length) await tx.insert(voiceChange).values(changes);
      await tx.update(oceanProposal).set({ state: "approved", decidedById: memberId, decidedAt: new Date(), params: {} }).where(eq(oceanProposal.id, row.id));
      return { ok: true } as const;
    });
  } catch (error) {
    if (error instanceof Refused) return error.outcome;
    throw error;
  }
}

export async function dismissProposal(memberId: string, id: string) {
  return db.transaction(async (tx) => {
    if (!(await actorIsActive(tx, memberId))) return false;
    const rows = await tx.update(oceanProposal).set({ state: "rejected", decidedById: memberId, decidedAt: new Date(), params: {} }).where(and(eq(oceanProposal.id, id), eq(oceanProposal.state, "pending"))).returning({ id: oceanProposal.id });
    return rows.length > 0;
  });
}

/** Daily (worker): nobody answered for 14 days. One that somebody is deciding or deleting right now can wait a day. */
export const expireProposals = (now = new Date()) =>
  withoutQueryValues(
    db
      .update(oceanProposal)
      .set({ state: "expired", decidedAt: now, params: {} })
      .where(inArray(oceanProposal.id, db.select({ id: oceanProposal.id }).from(oceanProposal).where(and(eq(oceanProposal.state, "pending"), lte(oceanProposal.expiresAt, now))).for("update", { skipLocked: true }))),
  );
