import { z } from "zod";
import { CURRENCIES } from "@/lib/crm-constants";
import { parseAmount } from "@/lib/money";

/** Field limits, shared by the schemas and the forms' `maxLength`. */
export const MAX = { name: 200, email: 254, phone: 50, title: 200, city: 200, website: 2048, note: 10_000, lostReason: 500, task: 300, stageName: 60, nip: 20, description: 2000 } as const;

const required = (max: number) => z.string().trim().min(1, "required").max(max, "too_long");
/** 008: a pipeline or stage name (SR-005); uniqueness among active siblings is the database's partial index. */
export const stageNameInput = required(MAX.stageName);
export const optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "too_long")
    .transform((s) => s || null);

export const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(MAX.email, "too_long")
  .pipe(z.union([z.literal(""), z.email("invalid_email")]))
  .transform((s) => s || null);

/** "acme.pl" becomes "https://acme.pl"; any other scheme (javascript:, ftp:) is refused. */
export const website = optional(MAX.website).transform((value, ctx) => {
  if (!value) return null;
  const href = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  const url = URL.parse(href);
  if (url && (url.protocol === "https:" || url.protocol === "http:") && url.hostname) return href;
  ctx.addIssue({ code: "custom", message: "invalid_website" });
  return z.NEVER;
});

/** 013: weights 6 5 7 2 3 4 5 6 7, sum mod 11 is the tenth digit; a remainder of 10 is never valid. */
export function isValidNip(nip: string) {
  if (!/^\d{10}$/.test(nip)) return false;
  const sum = [6, 5, 7, 2, 3, 4, 5, 6, 7].reduce((total, weight, i) => total + weight * Number(nip[i]), 0) % 11;
  return sum !== 10 && sum === Number(nip[9]);
}

/** "PL 725-123-45-61" is "7251234561"; anything else that is not a checksum-valid NIP is `nip_invalid`. */
export const nip = z
  .string()
  .trim()
  .max(MAX.nip, "nip_invalid")
  .transform((value, ctx) => {
  if (!value) return null;
  const digits = value.replace(/[\s-]/g, "").replace(/^pl/i, "");
  if (isValidNip(digits)) return digits;
  ctx.addIssue({ code: "custom", message: "nip_invalid" });
  return z.NEVER;
});

// A malformed id cannot name an existing company.
const companyId = z
  .union([z.literal(""), z.uuid("company_missing")])
  .transform((s) => s || null);
const personId = z
  .union([z.literal(""), z.uuid("person_missing")])
  .transform((s) => s || null);

export const personInput = z.object({
  firstName: required(MAX.name),
  lastName: optional(MAX.name),
  email,
  phone: optional(MAX.phone),
  title: optional(MAX.title),
  companyId,
});
export type PersonInput = z.output<typeof personInput>;

export const companyInput = z.object({
  name: required(MAX.name),
  website,
  phone: optional(MAX.phone),
  city: optional(MAX.city),
  // Optional: callers that do not know them (voice create, tests) leave the stored values untouched.
  nip: nip.optional(),
  description: optional(MAX.description).optional(),
});
export type CompanyInput = z.output<typeof companyInput>;

export const dealInput = z.object({
  title: required(MAX.title),
  amount: z.string().transform((value, ctx) => {
    const minor = parseAmount(value);
    if (minor !== "invalid") return minor;
    ctx.addIssue({ code: "custom", message: "invalid_amount" });
    return z.NEVER;
  }),
  currency: z.enum(CURRENCIES, "invalid_currency"),
  // The stage must be active and in this pipeline: deals.ts checks under a lock (SR-001); an empty select is "choose a stage".
  pipelineId: z.uuid("pipeline_missing"),
  stageId: z.uuid("stage_required"),
  // better-auth ids are opaque strings; the foreign key and the active check in deals.ts decide.
  ownerId: z
    .string()
    .max(100, "owner_inactive")
    .transform((s) => s || null),
  companyId,
  personId,
  expectedClose: z.union([z.literal(""), z.iso.date("invalid_date")]).transform((s) => s || null),
  lostReason: optional(MAX.lostReason),
});
export type DealInput = z.output<typeof dealInput>;

const optionalId = (error: string) => z.union([z.literal(""), z.uuid(error)]).transform((s) => s || null);

export const taskInput = z
  .object({
    title: required(MAX.task),
    dueDate: z.union([z.literal(""), z.iso.date("invalid_date")]).transform((s) => s || null),
    dueTime: z.union([z.literal(""), z.iso.time({ precision: -1, error: "invalid_time" })]).transform((s) => s || null),
    // better-auth ids are opaque strings; the foreign key and the active check in tasks.ts decide.
    assigneeId: z
      .string()
      .max(100, "assignee_inactive")
      .transform((s) => s || null),
    personId: optionalId("not_found"),
    companyId: optionalId("not_found"),
    dealId: optionalId("not_found"),
  })
  .refine((t) => !t.dueTime || t.dueDate, { message: "time_without_date", path: ["dueTime"] })
  .refine((t) => [t.personId, t.companyId, t.dealId].filter(Boolean).length <= 1, { message: "not_found", path: ["personId"] });
export type TaskInput = z.output<typeof taskInput>;

export const noteInput = z.object({ body: z.string().trim().min(1, "note_required").max(MAX.note, "too_long") });

/** Reads the schema's fields from a form; errors come back per field as message codes (`errors.<code>`). */
export function parseForm<S extends z.ZodObject>(schema: S, form: FormData) {
  const raw = Object.fromEntries(Object.keys(schema.shape).map((key) => [key, String(form.get(key) ?? "")]));
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { ok: true, data: parsed.data as z.output<S> } as const;
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) errors[String(issue.path[0])] ??= issue.message;
  return { ok: false, errors } as const;
}

/** `?q=` and `?page=` of a list page; a repeated parameter counts once. */
export function listParams(params: Record<string, string | string[] | undefined>) {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  return { q: one(params.q).trim().slice(0, MAX.name) || undefined, // Offsets beyond this are not useful and very large ones are invalid SQL.
    page: Math.min(Math.max(1, Math.floor(Number(one(params.page))) || 1), 10_000) };
}

export const fullName = (p: { firstName: string; lastName: string | null }) => [p.firstName, p.lastName].filter(Boolean).join(" ");
