import type { ExtractionContext } from "@/lib/extraction/context";
import type { ProposalKind, RecordType } from "@/lib/extraction/schema";
import type { LiveAnswer, LiveQuestion, List, Page } from "@/lib/live/schema";

/**
 * 011: what a live utterance asks for (FR-012–FR-016, SR-003). Intents other than a note count only for a short
 * utterance (≤ 30 words, ≤ 30 s) without proposals other than the summary note; aliases resolve only to records of the
 * context that was sent; every href is built here from fixed route and page maps.
 */
export const ROUTES: Record<RecordType, string> = { person: "/people/", company: "/companies/", deal: "/deals/" };
export const PAGE_HREF: Record<Page, string> = {
  home: "/",
  tasks: "/tasks",
  deals: "/deals",
  people: "/people",
  companies: "/companies",
  voice: "/voice",
  integrations: "/integrations",
  team: "/team",
  account: "/account",
};
export const MAX_COMMAND_WORDS = 30;
export const MAX_COMMAND_SECONDS = 30;

export type Ref = { type: RecordType; id: string; label: string };
export type Link = { href: string; label: string };
export type ResolvedQuestion =
  | { name: "open_deals"; stageId: string | null; stageName: string | null; about: Ref[]; mine: boolean }
  | { name: "deals_closing"; window: Extract<LiveQuestion, { name: "deals_closing" }>["window"] }
  | { name: "my_tasks"; window: Extract<LiveQuestion, { name: "my_tasks" }>["window"] }
  | { name: "last_contact"; about: Ref[] }
  | { name: "won_lost"; outcome: "won" | "lost"; period: Extract<LiveQuestion, { name: "won_lost" }>["period"] };
export type Resolved =
  | { intent: "note" }
  | { intent: "navigate"; href: string; label: string; page?: Page }
  | { intent: "navigate"; choices: Link[] }
  | { intent: "search"; href: string; text: string; list: List }
  | { intent: "question"; question: ResolvedQuestion }
  | { intent: "unsupported" };

export const hrefOf = (ref: Ref) => `${ROUTES[ref.type]}${ref.id}`;

/** FR-016: may this utterance be a command or a question rather than a note? */
export function commandAllowed(text: string, durationS: number, kinds: ProposalKind[]) {
  const words = text.split(/\s+/).filter(Boolean).length;
  return words <= MAX_COMMAND_WORDS && durationS <= MAX_COMMAND_SECONDS && kinds.every((k) => k === "add_note");
}

/** Aliases to records of the context, of the allowed types; unknown aliases are dropped, duplicates once. */
export function refs(aliases: string[], context: ExtractionContext, types: RecordType[]): Ref[] {
  const out: Ref[] = [];
  for (const alias of aliases) {
    const found = context.records.find((r) => r.alias.toUpperCase() === alias.trim().toUpperCase());
    if (found && types.includes(found.type) && !out.some((r) => r.id === found.id)) out.push({ type: found.type, id: found.id, label: found.label });
  }
  return out;
}

export function resolveIntent(answer: LiveAnswer | null, context: ExtractionContext | null, text: string, durationS: number, kinds: ProposalKind[]): Resolved {
  if (!answer || answer.intent === "note" || !commandAllowed(text, durationS, kinds)) return { intent: "note" };
  if (answer.intent === "unsupported" || !context) return { intent: "unsupported" };
  if (answer.intent === "navigate" && answer.navigate) {
    if (answer.navigate.page) return { intent: "navigate", href: PAGE_HREF[answer.navigate.page], label: answer.navigate.page, page: answer.navigate.page };
    const targets = refs(answer.navigate.target, context, ["person", "company", "deal"]);
    if (targets.length === 1) return { intent: "navigate", href: hrefOf(targets[0]), label: targets[0].label };
    if (targets.length > 1) return { intent: "navigate", choices: targets.map((r) => ({ href: hrefOf(r), label: r.label })) };
    return { intent: "unsupported" };
  }
  if (answer.intent === "search" && answer.search?.text.trim()) {
    const { list } = answer.search;
    const query = answer.search.text.trim();
    return { intent: "search", href: `${PAGE_HREF[list]}?q=${encodeURIComponent(query)}`, text: query, list };
  }
  if (answer.intent === "question" && answer.question) {
    const q = answer.question;
    switch (q.name) {
      case "open_deals": {
        const stage = q.stage ? context.stages.find((s) => s.alias.toUpperCase() === q.stage!.toUpperCase()) : undefined;
        return { intent: "question", question: { name: q.name, stageId: stage?.id ?? null, stageName: stage?.name ?? null, about: refs(q.about, context, ["company", "person"]), mine: q.mine } };
      }
      case "last_contact": {
        const about = refs(q.about, context, ["person", "company", "deal"]);
        return about.length ? { intent: "question", question: { name: q.name, about } } : { intent: "unsupported" };
      }
      default:
        return { intent: "question", question: q };
    }
  }
  return { intent: "unsupported" };
}
