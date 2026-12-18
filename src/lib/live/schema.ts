import { z } from "zod";
import { type AiFields, type Answer, buildAnswer, NO_AI_FIELDS } from "@/lib/extraction/schema";

/**
 * 011: what the LLM may answer during and after live speech (FR-007, FR-012, SR-003): the 006 proposals, each with the
 * key of the earlier proposal it updates, plus exactly one allow-listed intent. Every argument is an enum, an alias of
 * the record list (≤ 12 characters) or short search text; nothing else can be requested. Strict-mode rules of 006
 * apply: null for "not said", one-value enums, no length keywords in the schema sent.
 */
export const INTENTS = ["note", "navigate", "search", "question", "unsupported"] as const;
export const PAGES = ["home", "tasks", "deals", "people", "companies", "voice", "integrations", "team", "account"] as const;
export const LISTS = ["people", "companies", "deals", "tasks"] as const;
export const QUERIES = ["open_deals", "deals_closing", "my_tasks", "last_contact", "won_lost"] as const;
export const CLOSING = ["this_week", "this_month", "next_month", "overdue"] as const;
export const TASK_WINDOWS = ["today", "tomorrow", "this_week", "overdue", "all_open"] as const;
export const PERIODS = ["this_month", "last_month", "this_quarter", "this_year"] as const;

export type Intent = (typeof INTENTS)[number];
export type Page = (typeof PAGES)[number];
export type List = (typeof LISTS)[number];
export type QueryName = (typeof QUERIES)[number];

const aliases = (description: string) => z.array(z.string().max(12)).max(10).describe(`${description} Aliases from the record list; [] for none.`);
const one = <K extends string>(name: K) => z.enum([name]);

const questionSchema = (stage: z.ZodType) =>
  z
    .union([
      z.strictObject({ name: one("open_deals"), stage, about: aliases("The company or person whose deals are asked about."), mine: z.boolean().describe("True when the speaker asks about their own deals (mam, moje).") }),
      z.strictObject({ name: one("deals_closing"), window: z.enum(CLOSING) }),
      z.strictObject({ name: one("my_tasks"), window: z.enum(TASK_WINDOWS) }),
      z.strictObject({ name: one("last_contact"), about: aliases("The person, company or deal asked about.") }),
      z.strictObject({ name: one("won_lost"), outcome: z.enum(["won", "lost"]), period: z.enum(PERIODS) }),
    ])
    .nullable()
    .describe("The named question, only when intent is question; otherwise null.");

export type LiveQuestion =
  | { name: "open_deals"; stage: string | null; about: string[]; mine: boolean }
  | { name: "deals_closing"; window: (typeof CLOSING)[number] }
  | { name: "my_tasks"; window: (typeof TASK_WINDOWS)[number] }
  | { name: "last_contact"; about: string[] }
  | { name: "won_lost"; outcome: "won" | "lost"; period: (typeof PERIODS)[number] };

export type LiveAnswer = {
  intent: Intent;
  navigate: { target: string[]; page: Page | null } | null;
  search: { text: string; list: List } | null;
  question: LiveQuestion | null;
  proposals: (Answer["proposals"][number] & { key: string | null })[];
};

/** `stages`: the aliases of the active stages, as in 006; `ai`: the AI-fillable fields per record type. */
export function liveAnswerSchema(stages: [string, ...string[]], ai: AiFields = NO_AI_FIELDS) {
  const stage = z.enum(stages).nullable().describe("A stage alias from the stage list; null when not said.");
  return buildAnswer(
    stages,
    ai,
    { key: z.string().max(4).nullable().describe("The key (K1, K2, …) of the earlier proposal this one updates; null for a new one.") },
    {
      intent: z.enum(INTENTS).describe("What the speaker wants: note (the default), navigate, search, question or unsupported."),
      navigate: z
        .strictObject({ target: aliases("The record to open."), page: z.enum(PAGES).nullable().describe("A fixed page to open instead of a record; null for a record.") })
        .nullable()
        .describe("Only when intent is navigate; otherwise null."),
      search: z
        .strictObject({ text: z.string().max(100).describe("The words to search for."), list: z.enum(LISTS) })
        .nullable()
        .describe("Only when intent is search; otherwise null."),
      question: questionSchema(stage),
    },
  ) as unknown as z.ZodType<LiveAnswer>;
}
