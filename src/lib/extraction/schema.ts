import { z } from "zod";
import { CURRENCIES, DEAL_STAGES } from "@/lib/crm-constants";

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
const stage = z.enum(DEAL_STAGES).nullable();
const date = value("A calendar date YYYY-MM-DD resolved from the recording time in Europe/Warsaw.");
const unchanged = " null when unchanged.";
// A one-value enum rather than a literal: `const` in a JSON schema is not supported by every provider.
const kind = <K extends ProposalKind>(name: K) => z.enum([name]);

const personFields = { lastName: value("Last name."), email: value("Only if spoken in the transcript."), phone: value("Only if spoken in the transcript."), title: value("Job title.") };
const companyFields = { website: value("Website."), phone: value("Only if spoken in the transcript."), city: value("City.") };

export const answerSchema = z.strictObject({
  proposals: z
    .array(
      z.union([
        z.strictObject({ kind: kind("create_company"), ref, name: z.string().max(10_000), ...companyFields }),
        z.strictObject({ kind: kind("update_company"), company: refs("The company."), name: value(`New name;${unchanged}`), website: value(unchanged), phone: value(unchanged), city: value(unchanged) }),
        z.strictObject({ kind: kind("create_person"), ref, firstName: z.string().max(10_000), ...personFields, company: refs("Their company.") }),
        z.strictObject({
          kind: kind("update_person"),
          person: refs("The person."),
          firstName: value(unchanged),
          lastName: value(unchanged),
          email: value(unchanged),
          phone: value(unchanged),
          title: value(unchanged),
          company: refs("Their new company; [] when unchanged."),
        }),
        z.strictObject({ kind: kind("create_deal"), title: z.string().max(10_000), amount, currency, stage, expectedClose: date, company: refs("The company."), person: refs("The contact person.") }),
        z.strictObject({ kind: kind("update_deal"), deal: refs("The open deal."), title: value(unchanged), amount, currency, stage, expectedClose: date }),
        z.strictObject({ kind: kind("create_task"), title: z.string().max(10_000), dueDate: date, dueTime: value("HH:MM, only if a time is said."), about: refs("The record the task is about.") }),
        z.strictObject({ kind: kind("add_note"), body: z.string().max(10_000), about: refs("The record the note is about.") }),
      ]),
    )
    .max(30),
});
export type Answer = z.infer<typeof answerSchema>;
export type AnswerProposal = Answer["proposals"][number];

/**
 * The fields of each kind, as the manual forms name them. `companyId`/`personId` and `link` (a task's or note's record,
 * `person:<ref>`) hold a ref: a record id, `#<position>` for a record created earlier in the same set, or "".
 */
export const FIELDS: Record<ProposalKind, readonly string[]> = {
  create_person: ["firstName", "lastName", "email", "phone", "title", "companyId"],
  update_person: ["firstName", "lastName", "email", "phone", "title", "companyId"],
  create_company: ["name", "website", "phone", "city"],
  update_company: ["name", "website", "phone", "city"],
  create_deal: ["title", "amount", "currency", "stage", "expectedClose", "companyId", "personId"],
  update_deal: ["title", "amount", "currency", "stage", "expectedClose"],
  create_task: ["title", "dueDate", "dueTime", "link"],
  add_note: ["body", "link"],
};

export const TARGET_TYPE: Partial<Record<ProposalKind, RecordType>> = {
  create_person: "person",
  update_person: "person",
  create_company: "company",
  update_company: "company",
  update_deal: "deal",
};

export type Option = { id: string; label: string };
/** Records to choose from per field (`target`: the record a proposal updates, or an existing one instead of a new one). */
export type Candidates = Record<string, { options: Option[]; allowNew?: boolean }>;
/** `values`: the fields to write (updates: only the changed ones); `before`: their current values; `labels`: names of the refs used. */
export type Payload = { values: Record<string, string>; before?: Record<string, string>; labels?: Record<string, string>; dropped?: string[] };

export type StoredProposal = { position: number; kind: ProposalKind; targetId: string | null; payload: Payload; candidates: Candidates | null };
