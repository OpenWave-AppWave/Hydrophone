import { isIP } from "node:net";
import { and, eq } from "drizzle-orm";
import { company, companyResearch, type ResearchProposal } from "@/db/schema";
import { chatJson, chatSearch, type Citation } from "@/lib/ai/chat";
import { AiError } from "@/lib/ai/providers";
import { aiConfig } from "@/lib/ai/settings";
import { isValidNip } from "@/lib/crm-input";
import { db } from "@/lib/db";
import { HOSTNAME } from "@/lib/net-guard";
import { searchMessages, type Source, summaryMessages, summarySchema } from "@/lib/research/prompt";
import { webSearchOn } from "@/lib/research/settings";
import { RETRYABLE } from "@/lib/voice-notes";

const MAX_SOURCES = 8;
const MAX_EXCERPT = 2_000;
const MAX_TITLE = 200;

/**
 * The domain web research searches (SR-006): the stored website's host without a leading "www.", a host name with a
 * dot, never an IP address; null otherwise.
 */
export function domainOf(website: string | null | undefined) {
  const host = website ? URL.parse(website)?.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "") : undefined;
  // Checked after "www." is gone: "www.pl" leaves "pl", a bare TLD.
  if (!host || isIP(host.replace(/^\[|\]$/g, "")) || !HOSTNAME.test(host) || !host.includes(".")) return null;
  return host;
}

/**
 * The cited pages that may reach the summary (SR-006): http(s) on the domain or its subdomains, without a fragment,
 * each once, at most 8, excerpts cut to 2,000 characters and titles to 200; ids S1….
 */
export function sourcesFrom(citations: Citation[], domain: string): Source[] {
  const seen = new Set<string>();
  const sources: Source[] = [];
  for (const c of citations) {
    const url = URL.parse(c.url);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) continue;
    const host = url.hostname.toLowerCase();
    if (host !== domain && !host.endsWith(`.${domain}`)) continue;
    url.hash = "";
    if (seen.has(url.href)) continue;
    seen.add(url.href);
    sources.push({ id: `S${sources.length + 1}`, url: url.href, title: (c.title ?? "").trim().slice(0, MAX_TITLE) || url.hostname, content: (c.content ?? "").slice(0, MAX_EXCERPT) });
    if (sources.length === MAX_SOURCES) break;
  }
  return sources;
}

/** A NIP from the site is offered only when it is checksum-valid and not the company's own already. */
export function offeredNip(nip: string | null, current: string | null) {
  const digits = nip?.replace(/[\s-]/g, "").replace(/^pl/i, "") ?? "";
  return isValidNip(digits) && digits !== current ? digits : null;
}

type Outcome = "proposed" | "failed" | "skipped";

/** Ends a pending run with an error code (no job will finish it); a run no longer pending is left alone. */
export async function failResearch(id: string, error: string) {
  await db.update(companyResearch).set({ status: "failed", error, updatedAt: new Date() }).where(and(eq(companyResearch.id, id), eq(companyResearch.status, "pending")));
}

/**
 * The worker's `company-research` job (FR-008): web search on the company's domain, then a tool-less summary over the
 * excerpts, stored as a proposal. Nothing is written to the company here (D5). Only a `pending` row is worked on and the
 * result is stored only while it still is. The switch and the key are read again first: turned off while the job
 * waited means no request (SR-008). `canRetry`: a passing failure throws so the queue tries once more.
 */
export async function runResearch(id: string, canRetry = false): Promise<{ outcome: Outcome; error?: string; cost?: number }> {
  const [row] = await db
    .select({ status: companyResearch.status, domain: companyResearch.domain, locale: companyResearch.locale, name: company.name, legalName: company.legalName, krs: company.krs, nip: company.nip })
    .from(companyResearch)
    .innerJoin(company, eq(company.id, companyResearch.companyId))
    .where(eq(companyResearch.id, id));
  if (!row || row.status !== "pending") return { outcome: "skipped" };
  const pending = and(eq(companyResearch.id, id), eq(companyResearch.status, "pending"));
  const fail = async (error: string, cost?: number) => {
    await failResearch(id, error);
    return { outcome: "failed" as const, error, cost };
  };
  const { llm } = await aiConfig();
  if (!(await webSearchOn())) return fail("web_off");
  if (!llm.key) return fail("no_llm");
  const target = { provider: "openrouter" as const, key: llm.key };
  // SR-010: a company without a KRS number (a sole trader, or never checked) is researched by its domain alone.
  const name = row.krs ? (row.legalName ?? row.name) : null;
  let cost = 0;
  let proposal: ResearchProposal;
  try {
    const search = await chatSearch(target, llm.model, searchMessages(name, row.domain), row.domain);
    cost += search.cost;
    const sources = sourcesFrom(search.citations, row.domain);
    if (!sources.length) return fail("no_sources", cost);
    const ids = sources.map((s) => s.id) as [string, ...string[]];
    const summary = await chatJson(target, llm.model, summarySchema(ids), summaryMessages(name, row.domain, sources, row.locale));
    cost += summary.cost;
    const { description, nipSource } = summary.data;
    if (!description) return fail("no_sources", cost);
    const nip = offeredNip(summary.data.nip, row.nip);
    const cited = new Set(summary.data.sources);
    proposal = {
      description,
      sources: sources.filter((s) => cited.has(s.id)).map(({ id: sourceId, url, title }) => ({ id: sourceId, url, title })),
      nip,
      nipSource: nip && nipSource ? nipSource : null,
    };
    // The NIP's page goes with the proposal even when the description does not cite it.
    const nipPage = nip && nipSource ? sources.find((s) => s.id === nipSource && !cited.has(s.id)) : undefined;
    if (nipPage) proposal.sources.push({ id: nipPage.id, url: nipPage.url, title: nipPage.title });
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    cost += error.cost;
    if (canRetry && RETRYABLE.test(error.code)) {
      if (cost) console.log(`research: ${error.code}, retrying, cost ${cost}`);
      throw error;
    }
    return fail(error.code, cost);
  }
  const [stored] = await db.update(companyResearch).set({ status: "proposed", proposal, error: null, updatedAt: new Date() }).where(pending).returning({ id: companyResearch.id });
  return stored ? { outcome: "proposed", cost } : { outcome: "skipped", cost };
}
