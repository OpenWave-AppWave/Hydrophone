import { and, desc, eq, lt, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { company, companyResearch, type ResearchValues, user } from "@/db/schema";
import { aiConfig } from "@/lib/ai/settings";
import { nipTaken } from "@/lib/companies";
import { MAX } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { mayStartPaid } from "@/lib/paid";
import { queueResearch } from "@/lib/queue";
import { domainOf, failResearch } from "@/lib/research/run";
import { webSearchOn } from "@/lib/research/settings";
import { actorIsActive, type Allowed, isUniqueViolation } from "@/lib/team";

/**
 * The web part of company research around the job (013): start (one pending run per company), the latest run for the
 * company page, and the member's confirm or dismiss (constitution IV: nothing from the web is written before a confirm,
 * which records the values before and after and who confirmed).
 */
export type WebState = "queued" | "pending" | "off" | "no_llm" | "no_website" | "limit";
// A run whose job was lost (worker down past the queue's expiry) stops blocking new ones after this.
const STALE = sql`now() - interval '10 minutes'`;

/** Starts a run when web research is on, an LLM is set and the company has a usable website. */
export async function startResearch(companyId: string, memberId: string, locale: "pl" | "en", allowed: Allowed = (tx) => actorIsActive(tx, memberId)): Promise<WebState> {
  if (!(await webSearchOn())) return "off";
  if (!(await aiConfig()).llm.key) return "no_llm";
  const [found] = await db.select({ website: company.website }).from(company).where(eq(company.id, companyId));
  const domain = domainOf(found?.website);
  if (!domain) return "no_website";
  if (!mayStartPaid(memberId)) return "limit";
  let id: string;
  try {
    const started = await db.transaction(async (tx) => {
      if (!(await allowed(tx))) return null;
      await tx
        .update(companyResearch)
        .set({ status: "failed", error: "timeout", updatedAt: new Date() })
        .where(and(eq(companyResearch.companyId, companyId), eq(companyResearch.status, "pending"), lt(companyResearch.createdAt, STALE)));
      // A newer run replaces an older open proposal.
      await tx
        .update(companyResearch)
        .set({ status: "dismissed", updatedAt: new Date() })
        .where(and(eq(companyResearch.companyId, companyId), eq(companyResearch.status, "proposed")));
      const [row] = await tx.insert(companyResearch).values({ companyId, domain, locale, requestedById: memberId }).returning({ id: companyResearch.id });
      return row.id;
    });
    // Signed out while the registries answered: nobody is there to see what the paid run finds.
    if (!started) return "off";
    id = started;
  } catch (error) {
    if (isUniqueViolation(error)) return "pending";
    throw error;
  }
  try {
    await queueResearch(id);
  } catch (error) {
    // Not queued: the run must not stay pending (the panel would wait for it); it shows as failed with Retry.
    console.error(`research not queued (${error instanceof Error ? error.name : "unknown"})`);
    await failResearch(id, "worker");
  }
  return "queued";
}

const requester = alias(user, "requester");

/** The company's latest run with who asked and who resolved it; null when there was none. */
export async function latestResearch(companyId: string) {
  const [row] = await db
    .select({
      id: companyResearch.id,
      status: companyResearch.status,
      error: companyResearch.error,
      domain: companyResearch.domain,
      proposal: companyResearch.proposal,
      createdAt: companyResearch.createdAt,
      resolvedAt: companyResearch.resolvedAt,
      resolvedBy: user.name,
      requestedBy: requester.name,
      stale: sql<boolean>`${companyResearch.status} = 'pending' and ${companyResearch.createdAt} < ${STALE}`,
    })
    .from(companyResearch)
    .leftJoin(user, eq(user.id, companyResearch.resolvedById))
    .leftJoin(requester, eq(requester.id, companyResearch.requestedById))
    .where(eq(companyResearch.companyId, companyId))
    .orderBy(desc(companyResearch.createdAt))
    .limit(1);
  if (!row) return null;
  // A pending run past 10 minutes lost its job: shown as failed (with Retry), not as running.
  const { stale, ...latest } = row;
  return stale ? { ...latest, status: "failed" as const, error: "timeout" } : latest;
}

/** Who confirmed the company's current description and when (the latest applied run). */
export async function confirmedBy(companyId: string) {
  const [row] = await db
    .select({ name: user.name, at: companyResearch.resolvedAt })
    .from(companyResearch)
    .leftJoin(user, eq(user.id, companyResearch.resolvedById))
    .where(and(eq(companyResearch.companyId, companyId), eq(companyResearch.status, "applied")))
    .orderBy(desc(companyResearch.resolvedAt))
    .limit(1);
  return row ?? null;
}

export type ConfirmResult = { ok: true; companyId: string; nip: string | null } | { ok: false; error: "changed" | "not_found" | "too_long" | "required" | "unauthorized" } | { ok: false; error: "nip_taken"; owner: { id: string; name: string } };

/**
 * Writes the (possibly edited) description with its cited sources and, when ticked, the NIP found on the site, in one
 * transaction with the run locked (SR-009); a second confirm or dismiss is `changed`, a NIP another company has rolls
 * the whole confirm back (`nip_taken`). The caller runs the registry chain for a confirmed NIP after the commit.
 */
export async function confirmResearch(id: string, input: { description: string; includeNip: boolean }, actorId: string, allowed: Allowed = (tx) => actorIsActive(tx, actorId)): Promise<ConfirmResult> {
  const description = input.description.trim();
  if (!description) return { ok: false, error: "required" };
  if (description.length > MAX.description) return { ok: false, error: "too_long" };
  let nip: string | null = null;
  try {
    return await db.transaction(async (tx) => {
      if (!(await allowed(tx))) return { ok: false, error: "unauthorized" } as const;
      const [run] = await tx.select({ status: companyResearch.status, companyId: companyResearch.companyId, proposal: companyResearch.proposal }).from(companyResearch).where(eq(companyResearch.id, id)).for("update");
      if (!run) return { ok: false, error: "not_found" } as const;
      if (run.status !== "proposed" || !run.proposal) return { ok: false, error: "changed" } as const;
      const [current] = await tx
        .select({ description: company.description, descriptionSources: company.descriptionSources, nip: company.nip })
        .from(company)
        .where(eq(company.id, run.companyId))
        .for("update");
      if (!current) return { ok: false, error: "not_found" } as const;
      nip = input.includeNip && run.proposal.nip && !current.nip ? run.proposal.nip : null;
      const after: ResearchValues = { description, descriptionSources: run.proposal.sources.map(({ url, title }) => ({ url, title })), nip: nip ?? current.nip };
      await tx.update(company).set({ ...after, updatedAt: new Date() }).where(eq(company.id, run.companyId));
      await tx.update(companyResearch).set({ status: "applied", before: current, after, resolvedById: actorId, resolvedAt: new Date(), updatedAt: new Date() }).where(eq(companyResearch.id, id));
      return { ok: true, companyId: run.companyId, nip } as const;
    });
  } catch (error) {
    const taken = await nipTaken(error, nip);
    return taken.error === "nip_taken" ? { ok: false, ...taken } : { ok: false, error: "not_found" };
  }
}

/** The proposal is set aside; the company is unchanged. */
export async function dismissResearch(id: string, actorId: string): Promise<{ ok: true } | { ok: false; error: "changed" }> {
  const rows = await db
    .update(companyResearch)
    .set({ status: "dismissed", resolvedById: actorId, resolvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(companyResearch.id, id), eq(companyResearch.status, "proposed")))
    .returning({ id: companyResearch.id });
  return rows.length ? { ok: true } : { ok: false, error: "changed" };
}
