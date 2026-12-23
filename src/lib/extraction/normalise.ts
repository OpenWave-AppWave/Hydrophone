import type { z } from "zod";
import { companyInput, dealInput, noteInput, personInput, taskInput } from "@/lib/crm-input";
import { customSchema } from "@/lib/custom-fields";
import type { ExtractionContext } from "@/lib/extraction/context";
import {
  type AiField,
  type AiFields,
  type Answer,
  type AnswerProposal,
  type Candidates,
  ENTITY_OF,
  NO_AI_FIELDS,
  type Option,
  type Payload,
  plain,
  type ProposalKind,
  type RecordType,
  type StoredProposal,
  TARGET_TYPE,
} from "@/lib/extraction/schema";

/**
 * Turns the model's answer (already zod-checked) into stored proposals (SR-001): aliases mapped back to ids (unknown
 * ones rejected; 008: a stage of another pipeline than the updated deal's too), every value checked with the manual
 * forms' field schemas (invalid ones dropped and named), updates reduced to the fields that really change, several
 * matches turned into a choice, and new people or companies that already exist by email or full name offered as a
 * choice instead of a silent duplicate.
 */
export type Lookups = {
  current: (type: RecordType, id: string) => Promise<{ form: Record<string, string> } | null>;
  duplicates: (type: "person" | "company", values: Record<string, string>) => Promise<{ options: Option[]; exact: string | null }>;
};

const SCHEMA_OF: Record<ProposalKind, z.ZodObject> = {
  create_person: personInput,
  update_person: personInput,
  create_company: companyInput,
  update_company: companyInput,
  create_deal: dealInput,
  update_deal: dealInput,
  create_task: taskInput,
  add_note: noteInput,
};
export const REF_FIELDS = new Set(["companyId", "personId", "link"]);
const REQUIRED: Partial<Record<ProposalKind, string>> = { create_person: "firstName", create_company: "name", create_deal: "title", create_task: "title", add_note: "body" };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * 007: the model's custom values (by alias F1…) as form strings keyed `cf:<id>`; option labels back to ids
 * (case-insensitive, active options only). A label that is no option stays as said and fails validation (dropped).
 * Creates keep only what was said; updates also say "clear" (empty, false).
 */
function customValues(p: AnswerProposal, fields: AiField[], update: boolean) {
  const values: Record<string, string> = {};
  const id = (f: AiField, label: unknown) => f.options.find((o) => plain(o.label).toLowerCase() === String(label).trim().toLowerCase())?.id ?? String(label);
  for (const [alias, said] of Object.entries(p.custom ?? {})) {
    const f = /^F\d+$/.test(alias) ? fields[Number(alias.slice(1)) - 1] : undefined;
    if (!f || said === null || said === undefined) continue;
    const key = `cf:${f.id}`;
    if (f.type === "money") {
      const money = said as { amount?: unknown; currency?: unknown };
      values[key] = String(money.amount ?? "").trim();
      values[`${key}:currency`] = String(money.currency ?? "");
    } else if (f.type === "select") values[key] = id(f, said);
    else if (f.type === "multi_select") values[key] = (Array.isArray(said) ? said : [said]).map((label) => id(f, label)).join(",");
    else if (f.type === "checkbox") values[key] = said === true ? "true" : "";
    else values[key] = String(said).trim();
    if (!update && !values[key]) delete values[key];
  }
  return values;
}

export async function normalise(answer: Answer, context: ExtractionContext, lookups: Lookups, ai: AiFields = NO_AI_FIELDS): Promise<StoredProposal[]> {
  const byAlias = new Map(context.records.map((r) => [r.alias.toUpperCase(), r]));
  // New records by their ref: position in the answer, type and name.
  const created = new Map<string, { position: number; type: RecordType; label: string }>();
  answer.proposals.forEach((p, position) => {
    if (p.kind === "create_person") created.set(p.ref.toUpperCase(), { position, type: "person", label: [p.firstName, p.lastName].filter(Boolean).join(" ") });
    if (p.kind === "create_company") created.set(p.ref.toUpperCase(), { position, type: "company", label: p.name });
  });
  const home = context.home ? byAlias.get(context.home.toUpperCase()) : undefined;
  const stageOf = new Map(context.stages.map((s) => [s.alias.toUpperCase(), s]));
  // FR-008: no stage said, the first open stage of the first pipeline (the context lists them in board order).
  const firstOpen = context.stages.find((s) => s.kind === "open")?.id ?? "";

  const out: StoredProposal[] = [];
  for (const [position, p] of answer.proposals.entries()) {
    const labels: Record<string, string> = {};
    const candidates: Candidates = {};
    // Aliases to refs of the allowed types; `typed` refs carry their type (a task's or note's record).
    const resolve = (aliases: string[], types: RecordType[], typed = false) => {
      const options: Option[] = [];
      for (const alias of aliases) {
        const key = alias.trim().toUpperCase();
        const found = byAlias.get(key);
        const made = created.get(key);
        const hit = found ? { type: found.type, ref: found.id, label: found.label } : made && made.position !== position ? { type: made.type, ref: `#${made.position}`, label: made.label } : null;
        if (!hit || !types.includes(hit.type)) continue;
        const id = typed ? `${hit.type}:${hit.ref}` : hit.ref;
        if (options.some((o) => o.id === id)) continue;
        options.push({ id, label: hit.label });
        labels[id] = hit.label;
      }
      return options;
    };
    const pick = (field: string, options: Option[]) => {
      if (options.length > 1) candidates[field] = { options };
      return options.length === 1 ? options[0].id : "";
    };
    const str = (v: string | null) => v?.trim() ?? "";
    let values: Record<string, string>;
    let targetId: string | null = null;
    let subject: Option[] = [];

    switch (p.kind) {
      case "create_company":
        values = { name: str(p.name), website: str(p.website), phone: str(p.phone), city: str(p.city) };
        break;
      case "update_company":
        subject = resolve(p.company, ["company"]);
        values = Object.fromEntries((["name", "website", "phone", "city"] as const).filter((f) => p[f] !== null).map((f) => [f, str(p[f])]));
        break;
      case "create_person":
        values = { firstName: str(p.firstName), lastName: str(p.lastName), email: str(p.email), phone: str(p.phone), title: str(p.title), companyId: pick("companyId", resolve(p.company, ["company"])) };
        break;
      case "update_person": {
        subject = resolve(p.person, ["person"]);
        values = Object.fromEntries((["firstName", "lastName", "email", "phone", "title"] as const).filter((f) => p[f] !== null).map((f) => [f, str(p[f])]));
        const company = resolve(p.company, ["company"]);
        if (company.length) values.companyId = pick("companyId", company);
        break;
      }
      case "create_deal":
        values = {
          title: str(p.title),
          amount: str(p.amount),
          currency: p.currency ?? "PLN",
          // An unknown alias becomes empty, which the stage rule refuses: dropped and named.
          stageId: p.stage ? (stageOf.get(p.stage.toUpperCase())?.id ?? "") : firstOpen,
          expectedClose: str(p.expectedClose),
          companyId: pick("companyId", resolve(p.company, ["company"])),
          personId: pick("personId", resolve(p.person, ["person"])),
        };
        break;
      case "update_deal": {
        subject = resolve(p.deal, ["deal"]);
        values = Object.fromEntries((["title", "amount", "currency", "expectedClose"] as const).filter((f) => p[f] !== null).map((f) => [f, str(p[f])]));
        // A proposal never moves a deal into another pipeline (FR-014): a stage outside its pipeline is dropped.
        const stage = p.stage ? stageOf.get(p.stage.toUpperCase()) : undefined;
        const inPipeline = stage && subject.every((o) => context.records.find((r) => r.id === o.id)?.pipelineId === stage.pipelineId);
        if (p.stage) values.stageId = inPipeline ? stage.id : "";
        break;
      }
      case "create_task":
      case "add_note": {
        const link = pick("link", resolve(p.about, ["person", "company", "deal"], true));
        const fallback = home && !candidates.link ? `${home.type}:${home.id}` : "";
        if (!link && fallback) labels[fallback] = home!.label;
        values = p.kind === "add_note" ? { body: str(p.body), link: link || fallback } : { title: str(p.title), dueDate: str(p.dueDate), dueTime: str(p.dueTime), link: link || fallback };
        break;
      }
    }

    const entity = ENTITY_OF[p.kind];
    const fields = entity ? ai[entity] : [];
    Object.assign(values, customValues(p, fields, p.kind.startsWith("update")));
    // Field by field through the manual forms' schemas (custom ones: the forms' runtime schema): a value they refuse is
    // dropped, not guessed.
    const shape: Record<string, z.ZodType> = { ...SCHEMA_OF[p.kind].shape, ...customSchema(fields).shape };
    const dropped: string[] = [];
    for (const [field, value] of Object.entries(values)) {
      if (REF_FIELDS.has(field) || shape[field]?.safeParse(value).success) continue;
      if (TARGET_TYPE[p.kind] && p.kind.startsWith("update")) delete values[field];
      else values[field] = "";
      dropped.push(field);
    }
    if (values.dueTime && !values.dueDate) values.dueTime = "";
    const required = REQUIRED[p.kind];
    if (required && !values[required]) continue;

    const payload: Payload = { values, labels };
    const type = TARGET_TYPE[p.kind];
    if (type && p.kind.startsWith("update")) {
      if (!subject.length || subject.some((o) => o.id.startsWith("#"))) continue;
      if (subject.length > 1) {
        const options: Candidates[string]["options"] = [];
        for (const option of subject) {
          const current = await lookups.current(type, option.id);
          if (!current) continue;
          options.push({ ...option, before: Object.fromEntries(Object.keys(values).map((f) => [f, current.form[f] ?? ""])) });
          if (values.companyId !== undefined && current.form.companyId) labels[current.form.companyId] ??= context.records.find((r) => r.id === current.form.companyId)?.label ?? "";
        }
        candidates.target = { options };
      } else {
        targetId = subject[0].id;
        const current = await lookups.current(type, targetId);
        if (!current) continue;
        // Only what really changes, compared as the form would store it.
        const said = { ...values };
        for (const field of Object.keys(values)) {
          if (candidates[field]) continue;
          const parse = (v: string | undefined) => (REF_FIELDS.has(field) ? v : shape[field].safeParse(v ?? "").data);
          if (same(parse(values[field]), parse(current.form[field]))) delete values[field];
        }
        // An amount and its currency are one value: shown and changed together, or not at all.
        for (const [key, value] of Object.entries(said)) {
          if (!key.endsWith(":currency")) continue;
          const amount = key.slice(0, -":currency".length);
          if (dropped.includes(amount)) delete values[key];
          else if (amount in values || key in values) Object.assign(values, { [amount]: said[amount], [key]: value });
        }
        payload.before = Object.fromEntries(Object.keys(values).map((f) => [f, current.form[f] ?? ""]));
        const before = payload.before.companyId;
        if (before) labels[before] ??= context.records.find((r) => r.id === before)?.label ?? "";
      }
      if (!Object.keys(values).length) continue;
    }
    if (p.kind === "create_person" || p.kind === "create_company") {
      const found = await lookups.duplicates(p.kind === "create_person" ? "person" : "company", values);
      if (found.options.length) {
        candidates.target = { options: found.options, allowNew: true };
        targetId = found.exact;
      }
    }
    if (dropped.length) payload.dropped = dropped;
    out.push({ position, kind: p.kind, targetId, payload, candidates: Object.keys(candidates).length ? candidates : null });
  }

  // A ref to a new record that was dropped links nothing.
  const kept = new Set(out.map((p) => `#${p.position}`));
  const live = (ref: string) => !ref.replace(/^\w+:/, "").startsWith("#") || kept.has(ref.replace(/^\w+:/, ""));
  for (const p of out) {
    for (const field of REF_FIELDS) if (p.payload.values[field] && !live(p.payload.values[field])) p.payload.values[field] = "";
    for (const c of Object.values(p.candidates ?? {})) c.options = c.options.filter((o) => live(o.id));
  }
  return out;
}
