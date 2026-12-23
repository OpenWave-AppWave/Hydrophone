import { z } from "zod";
import { type About, propose } from "@/lib/connect/proposals";
import { CURRENCIES, MAX_AMOUNT_MINOR } from "@/lib/crm-constants";
import { MAX } from "@/lib/crm-input";
import type { ProposalKind } from "@/lib/extraction/schema";
import { fromMinor } from "@/lib/ocean/contract";
import { defineTool, identity, personal, type Tool } from "@/lib/ocean/mcp";
import { findTokens } from "@/lib/ocean/pii";
import { activePipelines, defaultStage } from "@/lib/pipelines";
import { type Link, peopleAround, recordIds } from "./people";
import { readRecord, recordUuid } from "./read";

/**
 * 017 (FR-038, K24): what an AI client may propose. No answer here may depend on what a token or a name stands for, or it
 * could be guessed: a taken email, a doubled company or a wrong phone is for the member who looks the proposal through.
 */
// Nothing the member would have to scroll past: long gaps could push the rest of a text out of sight.
function gaps(value: string) {
  // Characters that show as nothing count as spaces; a lone carriage return breaks a line in some places only.
  const v = value.replace(/\r\n/g, "\n").replace(/[\u200d\ufe0f\u2800]/g, " ");
  return v.includes("\r") || /[^\S\n]{10}/.test(v) || /(?:\n[^\S\n]*){4}/.test(v);
}
const line = (max: number) => z.string().trim().min(1).max(max).refine((v) => !/[\r\n]/.test(v) && !gaps(v));
const day = z.iso.date().refine((v) => v >= "1000");
const aboutType = z.enum(["person", "company", "deal"]);
const amountMinor = z.number().int().min(0).max(MAX_AMOUNT_MINOR);
const WAITS = "Only a proposal: a team member confirms, corrects or dismisses it in Hydrophone.";
const EMPTY = "null empties a field.";

const exists = async ({ type, id }: About) => Boolean(await readRecord(type, id));
/** The records a proposal is about, the main one first, then the people read together with it. */
async function idsAround(link: Link, main: About[]) {
  if (!(await Promise.all(main.map(exists))).every(Boolean)) return null;
  return [...new Set([...main.map((r) => r.id), ...recordIds((await peopleAround([link])).subjects(link))])];
}
const linkTo = ({ type, id }: About): Link => ({ [`${type}Id`]: id });

/** The form's strings of the fields that were given. */
function form(given: Record<string, string | number | null | undefined>) {
  const values: Record<string, string> = {};
  for (const [field, value] of Object.entries(given)) {
    if (value === undefined) continue;
    // Every currency of the app has two decimal places.
    if (field === "amountMinor") values.amount = value === null ? "" : fromMinor(value as number, "PLN")!;
    else values[field] = String(value ?? "");
  }
  return values;
}
const activeStage = async (id: string, pipelineId?: string) => (await activePipelines()).some((p) => (!pipelineId || p.id === pipelineId) && p.stages.some((s) => s.id === id));

/** A change of one record: only the fields given, at least one. */
function change<S extends z.ZodRawShape>(tool: { name: string; title: string; description: string; type: About["type"]; kind: ProposalKind; shape: S; refuse?: (values: Record<string, string>) => string | false }) {
  return defineTool({
    name: tool.name,
    title: tool.title,
    description: `${tool.description} Give only the fields to change. ${EMPTY} ${WAITS}`,
    kind: "propose",
    input: z.object({ id: recordUuid(), ...tool.shape }) as unknown as z.ZodObject<{ id: z.ZodUUID }>,
    subject: ({ input }) => idsAround(linkTo({ type: tool.type, id: input.id }), [{ type: tool.type, id: input.id }]),
    run: async ({ principal, input: { id, ...given } }) => {
      const values = form(given);
      if (!Object.keys(values).length) return { ok: false, code: "nothing_to_change" };
      const refused = tool.refuse?.(values);
      if (refused) return { ok: false, code: refused };
      if (values.companyId && !(await exists({ type: "company", id: values.companyId }))) return { ok: false, code: "company_missing" };
      if (values.stageId) {
        const current = await readRecord("deal", id);
        if (!current || !(await activeStage(values.stageId, current.pipelineId))) return { ok: false, code: "stage_missing" };
      }
      return propose(principal, tool.kind, { type: tool.type, id }, values);
    },
  });
}

export const proposeTools: Tool[] = [
  defineTool({
    name: "propose_person",
    title: "Propose a new person",
    description: `A person to add. name: the whole name. ${WAITS} Look with find_people first.`,
    kind: "propose",
    input: z.object({ name: identity(line(MAX.name), "OSOBA"), email: identity(line(MAX.email), "EMAIL").optional(), phone: identity(line(MAX.phone), "TELEFON").optional(), title: line(MAX.title).optional().describe("Job title."), companyId: recordUuid().optional() }),
    subject: async () => "new" as const,
    run: async ({ principal, input }) => {
      const company: About | null = input.companyId ? { type: "company", id: input.companyId } : null;
      if (company && !(await exists(company))) return { ok: false, code: "company_missing" };
      return propose(principal, "create_person", company, form({ email: "", phone: "", title: "", companyId: "", ...input }));
    },
  }),
  defineTool({
    name: "propose_company",
    title: "Propose a new company",
    description: `A company to add. ${WAITS} Look with find_companies first.`,
    kind: "propose",
    input: z.object({ name: identity(line(MAX.name), "FIRMA"), phone: identity(line(MAX.phone), "TELEFON").optional(), website: line(MAX.website).optional(), city: line(MAX.city).optional() }),
    subject: async () => "new" as const,
    run: ({ principal, input }) => propose(principal, "create_company", null, form({ website: "", phone: "", city: "", ...input })),
  }),
  defineTool({
    name: "propose_deal",
    title: "Propose a new deal",
    description: `A deal to add, for a person or a company when given. Without stageId it starts in the first stage of the first pipeline. The member who confirms becomes its owner. ${WAITS}`,
    kind: "propose",
    input: z.object({ title: personal(line(MAX.title)), personId: recordUuid().optional(), companyId: recordUuid().optional(), stageId: recordUuid().optional(), amountMinor: amountMinor.optional(), currency: z.enum(CURRENCIES).default("PLN"), expectedClose: day.optional() }),
    subject: async ({ input: { personId, companyId } }) => {
      const main: About[] = [...(personId ? [{ type: "person" as const, id: personId }] : []), ...(companyId ? [{ type: "company" as const, id: companyId }] : [])];
      return main.length ? idsAround({ personId, companyId }, main) : "new";
    },
    run: async ({ principal, input }) => {
      if (input.stageId && !(await activeStage(input.stageId))) return { ok: false, code: "stage_missing" };
      const about: About | null = input.personId ? { type: "person", id: input.personId } : input.companyId ? { type: "company", id: input.companyId } : null;
      return propose(principal, "create_deal", about, form({ amountMinor: null, expectedClose: "", companyId: "", personId: "", ...input, stageId: input.stageId ?? (await defaultStage(null)).id }));
    },
  }),
  defineTool({
    name: "propose_task",
    title: "Propose a task",
    description: `A task to add, about a record when given (aboutType with aboutId). It goes to the member who confirms. ${WAITS}`,
    kind: "propose",
    input: z.object({ title: personal(line(MAX.task)), dueDate: day.optional(), dueTime: z.iso.time({ precision: -1 }).optional().describe("HH:MM, only with dueDate."), aboutType: aboutType.optional(), aboutId: recordUuid().optional() }),
    subject: async ({ input: { aboutType: type, aboutId: id } }) => (type && id ? idsAround(linkTo({ type, id }), [{ type, id }]) : "new"),
    run: async ({ principal, input: { aboutType: type, aboutId: id, title, dueDate, dueTime } }) => {
      if (Boolean(type) !== Boolean(id)) return { ok: false, code: "give_type_and_id" };
      if (dueTime && !dueDate) return { ok: false, code: "time_without_date" };
      return propose(principal, "create_task", type && id ? { type, id } : null, form({ title, dueDate: dueDate ?? "", dueTime: dueTime ?? "", link: type && id ? `${type}:${id}` : "" }));
    },
  }),
  defineTool({
    name: "propose_note",
    title: "Propose a note",
    description: `A note on the timeline of a person, company or deal. ${WAITS}`,
    kind: "propose",
    input: z.object({ aboutType, aboutId: recordUuid(), text: personal(z.string().trim().min(1).max(MAX.note).refine((v) => !gaps(v))) }),
    subject: ({ input: { aboutType: type, aboutId: id } }) => idsAround(linkTo({ type, id }), [{ type, id }]),
    run: ({ principal, input: { aboutType: type, aboutId: id, text } }) => propose(principal, "add_note", { type, id }, { body: text, link: `${type}:${id}` }),
  }),
  change({
    name: "propose_person_change",
    title: "Propose a change of a person",
    description: "New contact data, job title or company of a person. A token in title only when title is the only change.",
    // With a new name, phone or company the value behind the token may no longer be hidden in the title.
    refuse: (values) => findTokens(values.title ?? "").length > 0 && Object.keys(values).length > 1 && "token_in_title",
    type: "person",
    kind: "update_person",
    shape: { firstName: personal(line(MAX.name)).optional(), lastName: personal(line(MAX.name)).nullable().optional(), email: personal(line(MAX.email)).nullable().optional(), phone: personal(line(MAX.phone)).nullable().optional(), title: personal(line(MAX.title)).nullable().optional(), companyId: recordUuid().nullable().optional() },
  }),
  change({
    name: "propose_company_change",
    title: "Propose a change of a company",
    description: "A new name, website, phone or city of a company.",
    type: "company",
    kind: "update_company",
    // No token in the name: "[FIRMA_…] sp. z o.o." would become a legal entity's name, which is shown.
    shape: { name: line(MAX.name).optional(), website: line(MAX.website).nullable().optional(), phone: personal(line(MAX.phone)).nullable().optional(), city: line(MAX.city).nullable().optional() },
  }),
  change({
    name: "propose_deal_change",
    title: "Propose a change of a deal",
    description: "Another stage of its pipeline (stageId from get_deal), amount, currency, expected close or title of a deal.",
    type: "deal",
    kind: "update_deal",
    shape: { stageId: recordUuid().optional(), amountMinor: amountMinor.nullable().optional(), currency: z.enum(CURRENCIES).optional(), expectedClose: day.nullable().optional(), title: personal(line(MAX.title)).optional() },
  }),
];
