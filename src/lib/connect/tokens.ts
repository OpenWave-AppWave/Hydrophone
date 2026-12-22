import { and, eq, inArray, lt, notExists, sql } from "drizzle-orm";
import { company, oceanProposal, person, piiToken, piiTokenRef } from "@/db/schema";
import { db, withoutQueryValues } from "@/lib/db";
import { findTokens, type Kind, newToken, piiHmac, type PiiStore, type PiiValue } from "@/lib/ocean/pii";
import { decryptSecret, derivedKeys, encryptSecret } from "@/lib/secrets";
import type { Tx } from "@/lib/team";

/** 017 (FR-035 to FR-037): people's values as tokens for AI clients. The library masks and unmasks; this is its store. */
const aad = (token: string) => `pii_token:${token}:value`;
const TRIES = 5;
/** Links of one value: a stranger's email in a note about 300 people needs no 300 links. A person's present data goes with `eraseTokens` anyway. */
const MAX_LINKS = 30;
const MEMBER = "member:";

/** The tokens of values, made where missing and linked to the people and companies they belong to. */
async function issue(values: PiiValue[]): Promise<Map<string, string>> {
  // In one order, so that two answers about the same people cannot wait for each other.
  const byHmac = new Map([...new Map(values.map((v) => [v.hmac, v]))].sort(([a], [b]) => a.localeCompare(b)));
  const records = [...new Set(values.flatMap(({ subject }) => (subject && !subject.startsWith(MEMBER) ? [subject] : [])))];
  return db.transaction(async (tx) => {
    if (records.length) {
      // `key share` holds back a deletion (not the deletion of their company, which updates them) until the links are stored; a record deleted since it was read gets no token.
      const live = [
        ...(await tx.select({ id: person.id }).from(person).where(inArray(person.id, records)).orderBy(person.id).for("key share")),
        ...(await tx.select({ id: company.id }).from(company).where(inArray(company.id, records)).orderBy(company.id).for("key share")),
      ];
      if (live.length !== records.length) throw new Error("a record was deleted meanwhile");
    }
    const tokens = new Map<string, string>();
    for (let i = 0; tokens.size < byHmac.size; i++) {
      if (i === TRIES) throw new Error("no free token");
      const missing = [...byHmac.values()].filter((v) => !tokens.has(v.hmac));
      if (i > 0) {
        const rows = missing.map((v) => ({ token: newToken(v.kind), v }));
        // A conflict is a value someone else just stored, or a token already taken: the next round tells.
        await tx.insert(piiToken).values(rows.map(({ token, v }) => ({ token, kind: v.kind, valueHmac: v.hmac, valueEnc: encryptSecret(v.value, aad(token)) }))).onConflictDoNothing();
      }
      const found = await tx.select({ token: piiToken.token, hmac: piiToken.valueHmac }).from(piiToken).where(inArray(piiToken.valueHmac, missing.map((v) => v.hmac)));
      for (const row of found) tokens.set(row.hmac, row.token);
    }
    // Contact data found in a text belongs to nobody known, so to the people there: the nearest ones first, the team not.
    const links = new Map<string, Set<string>>();
    for (const { kind, hmac, subject } of values) {
      const of = links.get(hmac) ?? new Set<string>();
      if (subject && of.size < MAX_LINKS && (kind === "OSOBA" || !subject.startsWith(MEMBER))) links.set(hmac, of.add(subject));
    }
    const refs = [...links].flatMap(([hmac, of]) => [...of].map((subject) => ({ token: tokens.get(hmac)!, subject })));
    // As two arrays: more links than an INSERT has parameters for. In one order, like the values.
    if (refs.length)
      await tx.execute(sql`insert into ${piiTokenRef} (token, subject)
        select token, subject from unnest(${sql.param(refs.map((r) => r.token))}::text[], ${sql.param(refs.map((r) => r.subject))}::text[]) as r (token, subject)
        order by token, subject on conflict do nothing`);
    return tokens;
  });
}

/** K24: which tokens belong to one of these records, asked before a proposal may use them. */
async function linked(tokens: string[], subjects: string[]): Promise<Set<string>> {
  const rows = await db.select({ token: piiTokenRef.token }).from(piiTokenRef).where(and(inArray(piiTokenRef.token, tokens), inArray(piiTokenRef.subject, subjects)));
  return new Set(rows.map((r) => r.token));
}

async function reveal(tokens: string[]): Promise<Map<string, string>> {
  if (!tokens.length) return new Map();
  const rows = await db.select({ token: piiToken.token, value: piiToken.valueEnc }).from(piiToken).where(inArray(piiToken.token, tokens));
  return new Map(rows.map((r) => [r.token, decryptSecret(r.value, aad(r.token))]));
}

export const tokens: { store: PiiStore; readonly hmacKey: Buffer } = {
  store: { issue: (values) => withoutQueryValues(issue(values)), reveal: (list) => withoutQueryValues(reveal(list)), linked: (list, subjects) => withoutQueryValues(linked(list, subjects)) },
  get hmacKey() {
    return derivedKeys("pii_token")[0];
  },
};

/** SR-013: also deletes the tokens of these values that somebody else's text made; the record's own go by trigger. */
export async function eraseTokens(tx: Tx, values: [Kind, string | null][]) {
  const hmacs = derivedKeys("pii_token").flatMap((key) => values.flatMap(([kind, value]) => (value?.trim() ? [piiHmac(key, kind, value)] : [])));
  if (hmacs.length) await tx.delete(piiToken).where(inArray(piiToken.valueHmac, hmacs));
}

const ORPHAN_DAYS = 30;
/**
 * Daily (worker): a value found in a record nobody is linked to belongs to no one whose deletion would take its token, so
 * it goes after a while, unless a waiting proposal holds it. An answer that needs it again makes a new one.
 */
export const cleanupTokens = (now = new Date()) =>
  db.delete(piiToken).where(and(lt(piiToken.createdAt, new Date(now.getTime() - ORPHAN_DAYS * 86_400_000)), notExists(db.select({ one: sql`1` }).from(piiTokenRef).where(eq(piiTokenRef.token, piiToken.token))), notExists(db.select({ one: sql`1` }).from(oceanProposal).where(and(eq(oceanProposal.state, "pending"), sql`strpos(${oceanProposal.params}::text, ${piiToken.token}) > 0`)))));

/** For a signed-in member only (SR-010): the text with the values back, and how many tokens stand for nobody any more. */
export async function decodeTokens(text: string): Promise<{ text: string; unknown: number }> {
  const found = findTokens(text);
  const values = await tokens.store.reveal(found);
  return { text: found.reduce((all, token) => all.replaceAll(token, () => values.get(token) ?? token), text), unknown: found.length - values.size };
}
