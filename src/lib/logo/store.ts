import { createHash } from "node:crypto";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { company, companyLogo } from "@/db/schema";
import { db } from "@/lib/db";
import { readLogo } from "@/lib/logo/fetch";
import { looksLikeSvg, MAX_LOGO_BYTES, sniffImage } from "@/lib/logo/image";
import { isForeignKeyViolation } from "@/lib/team";

// 018: a company's logo: read from its website by the worker, or a member's own choice, which nothing automatic changes.
const PER_RUN = 10;
const AT_ONCE = 5;
const TRIES = 3;

// Written out with table names: Drizzle leaves them off in a select from one table, and `website` would then be the logo's.
/** A member's, or read from the website the company has now. */
const shown = sql.raw(`(company_logo.source = 'member' or company_logo.website = company.website)`);
/** The version of the shown logo for a query with `company` in it; null: the letter. */
export const logoHash = sql<string | null>`(select company_logo.hash from company_logo where company_logo.company_id = company.id and ${shown})`;
/** Not read yet, read from another website, or without a result a day ago, three times at most (FR-007, FR-010). */
export const logoDue = sql<boolean>`(company.website is not null and not exists (select 1 from company_logo where company_logo.company_id = company.id and (company_logo.source = 'member' or (company_logo.website = company.website and (company_logo.hash is not null or company_logo.tries >= ${sql.raw(String(TRIES))} or company_logo.updated_at > now() - interval '1 day')))))`;

const versionOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/** One run of the worker: reads what is due, a few at a time, so one slow site holds up nobody for long (SC-005). */
export async function refreshLogos(read = readLogo) {
  // New companies first: somebody may be looking.
  const due = await db.select({ id: company.id, website: company.website }).from(company).where(logoDue).orderBy(sql`exists (select 1 from company_logo where company_logo.company_id = company.id)`, desc(company.createdAt)).limit(PER_RUN);
  let found = 0;
  const next = async () => {
    for (let c = due.shift(); c; c = due.shift()) if (await saveReading(c.id, c.website!, await read(c.website!).catch(() => null))) found++;
  };
  const count = due.length;
  await Promise.all(Array.from({ length: AT_ONCE }, next));
  return { read: count, found };
}

/** Kept only while the company still has that website, and never over a member's choice (FR-012). */
async function saveReading(id: string, website: string, logo: Awaited<ReturnType<typeof readLogo>>) {
  const row = { image: logo?.bytes ?? null, type: logo?.type ?? null, hash: logo && versionOf(logo.bytes) };
  await db.transaction(async (tx) => {
    const [same] = await tx.select({ id: company.id }).from(company).where(and(eq(company.id, id), eq(company.website, website))).for("key share");
    if (!same) return;
    const tries = logo ? sql`0` : sql`case when ${companyLogo.website} = ${website} then ${companyLogo.tries} + 1 else 1 end`;
    await tx
      .insert(companyLogo)
      .values({ companyId: id, source: "website", website, ...row, tries: logo ? 0 : 1 })
      .onConflictDoUpdate({ target: companyLogo.companyId, set: { website, ...row, tries, updatedAt: new Date() }, setWhere: eq(companyLogo.source, "website") });
  });
  return logo !== null;
}

type Changed = { ok: true } | { ok: false; error: "not_found" | "logo_unsupported" | "logo_svg" | "logo_too_large" };

/** A member's logo; `bytes` null: none, on purpose. */
export async function setLogo(id: string, bytes: Buffer | null): Promise<Changed> {
  if (bytes && bytes.length > MAX_LOGO_BYTES) return { ok: false, error: "logo_too_large" };
  const type = bytes && sniffImage(bytes)?.type;
  if (bytes && !type) return { ok: false, error: looksLikeSvg(bytes) ? "logo_svg" : "logo_unsupported" };
  const row = { source: "member" as const, website: null, image: bytes, type: type ?? null, hash: bytes && versionOf(bytes), tries: 0, updatedAt: new Date() };
  try {
    await db.insert(companyLogo).values({ companyId: id, ...row }).onConflictDoUpdate({ target: companyLogo.companyId, set: row });
    return { ok: true };
  } catch (error) {
    if (isForeignKeyViolation(error)) return { ok: false, error: "not_found" };
    throw error;
  }
}

/** Back to the website's: due again as if it had never been read. */
export const forgetLogo = (id: string) => db.delete(companyLogo).where(eq(companyLogo.companyId, id));

export async function logoFile(id: string) {
  const [row] = await db.select({ image: companyLogo.image, type: companyLogo.type, hash: companyLogo.hash }).from(companyLogo).innerJoin(company, eq(company.id, companyLogo.companyId)).where(and(eq(companyLogo.companyId, id), isNotNull(companyLogo.image), shown));
  return row ? { image: row.image!, type: row.type!, hash: row.hash! } : null;
}
