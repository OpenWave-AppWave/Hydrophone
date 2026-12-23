import { sql } from "drizzle-orm";
import { z } from "zod";
import { REGISTRY_SOURCES, type RegistrySource, registryQuota, VAT_STATUSES } from "@/db/schema";
import { writeRegistry } from "@/lib/companies";
import { db } from "@/lib/db";
import { type KrsFacts, krsLookup, RegistryError, type VatFacts, vatLookup } from "@/lib/registry/clients";
import { type GusFacts, gusLookup } from "@/lib/registry/gus";
import { gusKey } from "@/lib/research/settings";
import { decryptSecret, encryptSecret } from "@/lib/secrets";
import { type Allowed, type Conn } from "@/lib/team";
import { warsawToday } from "@/lib/warsaw";

/**
 * The registry chain (013, plan "Registry chain"): VAT list (under the daily cap), GUS when a key is saved, KRS by the
 * number either of them gave. Facts are public registry data, written without confirmation (owner D4); a column comes
 * only from a registry that answered, by precedence.
 */
const VAT_DAILY_CAP = 90;

const fact = z.string().max(500).nullable();
export const factsSchema = z.object({
  legalName: fact,
  vatStatus: z.enum(VAT_STATUSES).nullable(),
  regon: z.string().regex(/^(\d{9}|\d{14})$/).nullable(),
  krs: z.string().regex(/^\d{10}$/).nullable(),
  legalForm: fact,
  pkd: fact,
  registeredAddress: fact,
  registryRequestId: z.string().max(100).nullable(),
  city: fact,
  website: z.string().max(2048).regex(/^https?:\/\//).nullable(),
});
/** Present keys are the columns some answering registry gave (null: it knows no value). */
export type Facts = Partial<z.infer<typeof factsSchema>>;
export type RegistryResult = { facts: Facts; answered: RegistrySource[]; failed: RegistrySource[]; limit: boolean; found: boolean };

/**
 * Claims one VAT list call for today (Europe/Warsaw) in Postgres, so the cap survives restarts and holds across
 * processes; false once 90 are used. A failed call still counts (MF counts it too).
 */
export async function claimVatCall(conn: Conn = db, now = new Date()) {
  const rows = await conn
    .insert(registryQuota)
    .values({ day: warsawToday(now), vatCalls: 1 })
    .onConflictDoUpdate({ target: registryQuota.day, set: { vatCalls: sql`registry_quota.vat_calls + 1` }, setWhere: sql`registry_quota.vat_calls < ${VAT_DAILY_CAP}` })
    .returning({ calls: registryQuota.vatCalls });
  return rows.length > 0;
}

/** "02-738 WARSZAWA" is "Warszawa", "47-200 KĘDZIERZYN-KOŹLE" is "Kędzierzyn-Koźle": the part after the postcode. */
export function cityFrom(address: string | null | undefined) {
  const city = address && /\b\d{2}-\d{3}\s+(.+)$/.exec(address)?.[1].trim();
  return city ? city.toLocaleLowerCase("pl").replace(/(^|[\s-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toLocaleUpperCase("pl")) : null;
}

type Answers = { vat?: VatFacts; gus?: GusFacts | null; krs?: KrsFacts };

/** Merge by precedence among the registries that answered (plan step 5). */
export function mergeFacts({ vat, gus, krs }: Answers): Facts {
  const facts: Facts = {};
  // `from`: candidates in precedence order; undefined = that registry did not answer (or has no such column).
  const set = <K extends keyof Facts>(key: K, ...from: (Facts[K] | undefined)[]) => {
    const answered = from.filter((v) => v !== undefined);
    if (answered.length) facts[key] = answered.find((v) => v !== null) ?? null;
  };
  const vatFound = vat?.found ? vat : undefined;
  // GUS "not found" (null) answered without values.
  const g = (key: keyof GusFacts) => (gus === undefined ? undefined : (gus?.[key] ?? null));
  set("legalName", vatFound?.legalName, krs?.legalName, g("legalName"));
  set("vatStatus", vat?.vatStatus);
  set("regon", vatFound?.regon, g("regon"));
  set("krs", vatFound?.krs, g("krs"));
  set("legalForm", krs?.legalForm, g("legalForm"));
  set("pkd", krs?.pkd, g("pkd"));
  set("registeredAddress", krs?.address, vatFound?.address, g("address"));
  set("registryRequestId", vat?.requestId);
  set("website", krs?.website, g("website"));
  if (facts.registeredAddress !== undefined) facts.city = cityFrom(facts.registeredAddress);
  return facts;
}

/**
 * Asks the registries about a checksum-valid NIP. `gusKey`: the saved GUS key or null. Never throws a RegistryError:
 * a registry that fails is listed in `failed` (`limit` when the VAT list's daily quota stopped it).
 */
export async function lookupRegistries(nip: string, gusKey: string | null, { claim = claimVatCall, now = new Date() } = {}): Promise<RegistryResult> {
  const answers: Answers = {};
  const failed: RegistrySource[] = [];
  let limit = false;
  const attempt = async <T,>(source: RegistrySource, work: () => Promise<T>) => {
    try {
      return { value: await work() };
    } catch (error) {
      if (!(error instanceof RegistryError)) throw error;
      if (error.code === "registry_limit") limit = true;
      failed.push(source);
      return undefined;
    }
  };
  const vat = await attempt("vat", async () => {
    if (!(await claim())) throw new RegistryError("registry_limit");
    return vatLookup(nip, warsawToday(now));
  });
  if (vat) answers.vat = vat.value;
  if (gusKey) {
    const gus = await attempt("gus", () => gusLookup(gusKey, nip));
    if (gus) answers.gus = gus.value;
  }
  const krsNumber = (answers.vat?.found ? answers.vat.krs : null) ?? answers.gus?.krs;
  if (krsNumber) {
    // Not in either register: KRS did not answer for this entity (spec Edge Cases).
    const krs = await attempt("krs", async () => {
      const found = await krsLookup(krsNumber);
      if (!found) throw new RegistryError("registry_unavailable");
      return found;
    });
    if (krs) answers.krs = krs.value;
  }
  const answered = REGISTRY_SOURCES.filter((s) => answers[s] !== undefined);
  return { facts: mergeFacts(answers), answered, failed, limit, found: Boolean(answers.vat?.found || answers.gus || answers.krs) };
}

const TOKEN_AAD = "company:registry";
const TOKEN_TTL_MS = 30 * 60_000;
const tokenSchema = z.object({ nip: z.string(), at: z.number(), answered: z.array(z.enum(REGISTRY_SOURCES)), facts: factsSchema.partial() });
export type SealedFacts = { facts: Facts; answered: RegistrySource[]; at: Date };

/** The facts the form showed, sealed for its save (FR-006, SR-015): AES-GCM, bound to the NIP, 30 minutes. */
export const sealFacts = (nip: string, result: Pick<RegistryResult, "facts" | "answered">, now = Date.now()) =>
  encryptSecret(JSON.stringify({ nip, at: now, answered: result.answered, facts: result.facts }), TOKEN_AAD);

/** The sealed facts when the token is genuine, fresh and for this NIP; otherwise null (ignored). */
export function openFacts(token: string | null | undefined, nip: string | null | undefined, now = Date.now()): SealedFacts | null {
  if (!token || !nip || token.length > 8_000) return null;
  let sealed;
  try {
    sealed = tokenSchema.safeParse(JSON.parse(decryptSecret(token, TOKEN_AAD)));
  } catch {
    return null;
  }
  if (!sealed.success || sealed.data.nip !== nip || !(now - sealed.data.at < TOKEN_TTL_MS && sealed.data.at <= now)) return null;
  return { facts: sealed.data.facts, answered: sealed.data.answered, at: new Date(sealed.data.at) };
}

/** "Research company" and a confirmed NIP: the chain for the company's NIP, written at once (FR-003, FR-004). */
/** `allowed`: asked again after the registries answered; without it nothing is written. */
export async function refreshRegistry(companyId: string, nip: string, allowed: Allowed): Promise<RegistryResult> {
  const result = await lookupRegistries(nip, await gusKey());
  await db.transaction(async (tx) => {
    if (await allowed(tx)) await writeRegistry(tx, companyId, nip, result);
  });
  return result;
}
