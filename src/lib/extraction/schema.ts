import { z } from "zod";
import { CURRENCIES, type CustomEntity, type CustomOption, type CustomType, MAX_OPTIONS } from "@/lib/crm-constants";

/**
 * 006: what the LLM may answer (`answerSchema`, sent as the strict JSON schema of the request) and the stored shape of
 * a proposal. Dependency-free apart from zod, so the review panel can import the field lists.
 */
export type ProposalKind = "create_person" | "update_person" | "create_company" | "update_company" | "create_deal" | "update_deal" | "create_task" | "add_note";
export type RecordType = "person" | "company" | "deal";

// Strict-mode schemas need every property; null stands for "not said" (research.md).
const value = (description: string) => z.string().max(10_000).nullable().describe(description);
const refs = (description: string) => z.array(z.string().max(12)).max(10).describe(`${description} Aliases from the record list or new refs (N1…); several when the transcript matches several equally; [] for none.`);
const ref = z.string().max(12).describe("A new alias (N1, N2, …) later proposals use to refer to this new record.");
const amount = value('Amount as digits with an optional decimal point, without currency or spaces, e.g. "24000".');
const currency = z.enum(CURRENCIES).nullable().describe("Currency; PLN unless another is said.");
const date = value("A calendar date YYYY-MM-DD resolved from the recording time in Europe/Warsaw.");
const unchanged = " null when unchanged.";
// A one-value enum rather than a literal: `const` in a JSON schema is not supported by every provider.
const kind = <K extends ProposalKind>(name: K) => z.enum([name]);

const personFields = { lastName: value("Last name."), email: value("Only if spoken in the transcript."), phone: value("Only if spoken in the transcript."), title: value("Job title.") };
const companyFields = { website: value("Website."), phone: value("Only if spoken in the transcript."), city: value("City.") };

/** 007: an AI-fillable custom field as extraction sees it (labels only, never stored values: SR-008). */
export type AiField = { id: string; label: string; type: CustomType; hint: string | null; options: CustomOption[] };
export type AiFields = Record<CustomEntity, AiField[]>;
export const NO_AI_FIELDS: AiFields = { person: [], company: [], deal: [], task: [] };
/** The record type whose custom fields a proposal kind writes. */
export const ENTITY_OF: Partial<Record<ProposalKind, CustomEntity>> = {
  create_person: "person",
  update_person: "person",
  create_company: "company",
  update_company: "company",
  create_deal: "deal",
  update_deal: "deal",
  create_task: "task",
};
// Neither the transcript nor a record name or field label can open or close a block: no angle brackets at all.
export const plain = (text: string) => text.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim();

const TYPE_NOTE: Partial<Record<CustomType, string>> = {
  number: " A number.",
  money: " Amount as digits with an optional decimal point.",
  date: " A calendar date YYYY-MM-DD.",
  email: " Only if spoken in the transcript.",
  phone: " Only if spoken in the transcript.",
};
// Member-written labels and hints go only into descriptions and enums, stripped like other prompt text (SR-007).
function customProperty(f: AiField) {
  // The options are the request's enum, but any label parses: one that is no option is dropped later (US4-1), not
  // a failed answer.
  const option = z
    .string()
    .max(200)
    .meta({ enum: [...new Set(f.options.map((o) => plain(o.label)))] });
  const schema =
    f.type === "money"
      ? z.strictObject({ amount: z.string().max(100), currency: z.enum(CURRENCIES) })
      : f.type === "select"
        ? option
        : f.type === "multi_select"
          ? z.array(option).max(MAX_OPTIONS)
          : f.type === "checkbox"
            ? z.boolean()
            : z.string().max(10_000);
  return schema.nullable().describe(`${plain(f.label)}${f.hint ? `: ${plain(f.hint)}` : ""}.${TYPE_NOTE[f.type] ?? ""}`);
}
/** Custom fields under short aliases (F1…): labels may hold characters a schema key should not. */
const customOf = (fields: AiField[]) =>
  fields.length ? { custom: z.strictObject(Object.fromEntries(fields.map((f, i) => [`F${i + 1}`, customProperty(f)]))).describe("Custom fields; null when not said.") } : {};

/**
 * The answer schema; without AI-fillable fields it has no `custom` property at all. 011 (live voice) adds `member`
 * properties to every proposal (its key) and `root` properties next to `proposals` (the intent).
 */
export function buildAnswer(stages: [string, ...string[]], ai: AiFields, member: z.ZodRawShape = {}, root: z.ZodRawShape = {}) {
  const custom = (entity: CustomEntity) => ({ ...customOf(ai[entity]), ...member });
  // 008: the team's active stages under aliases (S1…), never their names: renamed or odd names cannot break the schema.
  const stage = z.enum(stages).nullable().describe("A stage alias from the stage list; null when not said.");
  return z.strictObject({
    ...root,
    proposals: z
      .array(
        z.union([
          z.strictObject({ kind: kind("create_company"), ref, name: z.string().max(10_000), ...companyFields, ...custom("company") }),
          z.strictObject({ kind: kind("update_company"), company: refs("The company."), name: value(`New name;${unchanged}`), website: value(unchanged), phone: value(unchanged), city: value(unchanged), ...custom("company") }),
          z.strictObject({ kind: kind("create_person"), ref, firstName: z.string().max(10_000), ...personFields, company: refs("Their company."), ...custom("person") }),
          z.strictObject({
            kind: kind("update_person"),
            person: refs("The person."),
            firstName: value(unchanged),
            lastName: value(unchanged),
            email: value(unchanged),
            phone: value(unchanged),
            title: value(unchanged),
            company: refs("Their new company; [] when unchanged."),
            ...custom("person"),
          }),
          z.strictObject({ kind: kind("create_deal"), title: z.string().max(10_000), amount, currency, stage, expectedClose: date, company: refs("The company."), person: refs("The contact person."), ...custom("deal") }),
          z.strictObject({ kind: kind("update_deal"), deal: refs("The open deal."), title: value(unchanged), amount, currency, stage, expectedClose: date, ...custom("deal") }),
          z.strictObject({ kind: kind("create_task"), title: z.string().max(10_000), dueDate: date, dueTime: value("HH:MM, only if a time is said."), about: refs("The record the task is about."), ...custom("task") }),
          z.strictObject({ kind: kind("add_note"), body: z.string().max(10_000), about: refs("The record the note is about."), ...member }),
        ]),
      )
      .max(30),
  });
}
/** `custom`: values by alias (F1…) when the record type has AI-fillable fields. */
export type AnswerProposal = z.infer<ReturnType<typeof buildAnswer>>["proposals"][number] & { custom?: Record<string, unknown> | null };
export type Answer = { proposals: AnswerProposal[] };

/**
 * What the LLM may answer, sent as the strict JSON schema of the request; `stages`: the aliases of the active stages
 * (there is always one: the last pipeline keeps an open stage); `ai`: the AI-fillable fields per record type.
 */
export const answerSchema = (stages: [string, ...string[]], ai: AiFields = NO_AI_FIELDS) => buildAnswer(stages, ai) as unknown as z.ZodType<Answer>;

/**
 * The fields of each kind, as the manual forms name them. `companyId`/`personId` and `link` (a task's or note's record,
 * `person:<ref>`) hold a ref: a record id, `#<position>` for a record created earlier in the same set, or "".
 */
export const FIELDS: Record<ProposalKind, readonly string[]> = {
  create_person: ["firstName", "lastName", "email", "phone", "title", "companyId"],
  update_person: ["firstName", "lastName", "email", "phone", "title", "companyId"],
  create_company: ["name", "website", "phone", "city"],
  update_company: ["name", "website", "phone", "city"],
  create_deal: ["title", "amount", "currency", "stageId", "expectedClose", "companyId", "personId"],
  update_deal: ["title", "amount", "currency", "stageId", "expectedClose"],
  create_task: ["title", "dueDate", "dueTime", "link"],
  add_note: ["body", "link"],
};

/** A kind's fields plus the custom ones its proposal carries (`cf:<id>`, money also `cf:<id>:currency`). */
export const fieldsOf = (kind: ProposalKind, values: Record<string, string>) => [...FIELDS[kind], ...Object.keys(values).filter((f) => f.startsWith("cf:"))];

export const TARGET_TYPE: Partial<Record<ProposalKind, RecordType>> = {
  create_person: "person",
  update_person: "person",
  create_company: "company",
  update_company: "company",
  update_deal: "deal",
};

export type Option = { id: string; label: string };
/** Records to choose from per field (`target`: the record a proposal updates, or an existing one instead of a new one). */
/** `before`: what a matched record holds in the fields an update would change (`target` only). */
export type Candidates = Record<string, { options: (Option & { before?: Record<string, string> })[]; allowNew?: boolean }>;
/** `values`: the fields to write (updates: only the changed ones); `before`: their current values; `labels`: names of the refs used. */
// 012: an analysis's next step also carries its reason and citations (note id, recording turn), shown in the review.
export type Payload = { values: Record<string, string>; before?: Record<string, string>; labels?: Record<string, string>; dropped?: string[]; why?: string; cites?: { note: string; turn?: number }[] };

export type StoredProposal = { position: number; kind: ProposalKind; targetId: string | null; payload: Payload; candidates: Candidates | null };
