import { isNotNull, isNull, or, type SQL, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { company, deal, person, pipeline, pipelineStage, REGISTRY_SOURCES, task, user, VAT_STATUSES } from "@/db/schema";
import { peopleCount } from "@/lib/companies";
import { STAGE_KINDS } from "@/lib/crm-constants";
import type { CustomField } from "@/lib/custom-fields";
import { nameSql } from "@/lib/people";
import { kindOrder } from "@/lib/pipelines";
import type { FieldMeta, FieldType, RefKind, ViewEntity } from "@/lib/views/config";

type Expr = SQL | AnyPgColumn;

/**
 * One built-in field of a list: the whitelist entry that is the only way from its key to SQL (SR-001). `expr` is what
 * filters compare, `sort` what it sorts by (several: tasks' due date then time; none: not sortable). Operators and
 * value checks come from `type`; the label is the message `views.fields.<entity>.<key>`.
 */
export type BuiltIn = {
  type: FieldType;
  expr?: Expr;
  /** Money: the currency column next to `expr` (minor units). */
  currency?: Expr;
  sort?: Expr[];
  ref?: RefKind;
  values?: readonly string[];
  /** Replaces `expr in (…)` for a computed state (task status). */
  match?: (values: string[]) => SQL | undefined;
  /** Shown as a column (default) / offered as a filter (default when `expr` is set). */
  column?: false;
  first?: true;
};

const lower = (e: Expr) => sql`lower(${e})`;

/**
 * The whitelist (plan "Field catalog"), one self-contained entry per field: a later feature adds a column by adding an
 * entry and its messages. Stage keys follow 008 (pipeline, stage, stage kind from the joined stage).
 */
export const BUILT_INS = {
  person: {
    name: { type: "text", expr: nameSql, sort: [lower(nameSql)], first: true },
    companyId: { type: "ref", ref: "company", expr: person.companyId, sort: [lower(company.name)] },
    email: { type: "email", expr: person.email, sort: [person.email] },
    phone: { type: "phone", expr: person.phone, sort: [person.phone] },
    title: { type: "text", expr: person.title, sort: [lower(person.title)] },
    createdAt: { type: "timestamp", expr: person.createdAt, sort: [person.createdAt] },
    updatedAt: { type: "timestamp", expr: person.updatedAt, sort: [person.updatedAt] },
  },
  company: {
    name: { type: "text", expr: company.name, sort: [lower(company.name)], first: true },
    city: { type: "text", expr: company.city, sort: [lower(company.city)] },
    website: { type: "url", expr: company.website, sort: [lower(company.website)] },
    phone: { type: "phone", expr: company.phone, sort: [company.phone] },
    people: { type: "number", expr: peopleCount, sort: [peopleCount] },
    // 013: registry facts and the description.
    nip: { type: "text", expr: company.nip, sort: [company.nip] },
    regon: { type: "text", expr: company.regon, sort: [company.regon] },
    krs: { type: "text", expr: company.krs, sort: [company.krs] },
    legalName: { type: "text", expr: company.legalName, sort: [lower(company.legalName)] },
    legalForm: { type: "text", expr: company.legalForm, sort: [lower(company.legalForm)] },
    pkd: { type: "text", expr: company.pkd, sort: [company.pkd] },
    registeredAddress: { type: "text", expr: company.registeredAddress, sort: [lower(company.registeredAddress)] },
    vatStatus: { type: "enum", values: VAT_STATUSES, expr: company.vatStatus, sort: [company.vatStatus] },
    // Who answered at the last check: any of the chosen registries (array overlap, values bound).
    registrySources: { type: "enum", values: REGISTRY_SOURCES, expr: company.registrySources, match: (v) => sql`${company.registrySources} && ${sql.param(v)}::text[]` },
    registryCheckedAt: { type: "timestamp", expr: company.registryCheckedAt, sort: [company.registryCheckedAt] },
    description: { type: "text", expr: company.description, sort: [lower(company.description)] },
    createdAt: { type: "timestamp", expr: company.createdAt, sort: [company.createdAt] },
    updatedAt: { type: "timestamp", expr: company.updatedAt, sort: [company.updatedAt] },
  },
  deal: {
    title: { type: "text", expr: deal.title, sort: [lower(deal.title)], first: true },
    pipelineId: { type: "ref", ref: "pipeline", expr: deal.pipelineId, sort: [pipeline.position] },
    stageId: { type: "ref", ref: "stage", expr: deal.stageId, sort: [pipeline.position, kindOrder, pipelineStage.position] },
    stageKind: { type: "enum", values: STAGE_KINDS, expr: pipelineStage.kind, sort: [kindOrder], column: false },
    amount: { type: "money", expr: deal.amountMinor, currency: deal.currency, sort: [deal.amountMinor] },
    companyId: { type: "ref", ref: "company", expr: deal.companyId, sort: [lower(company.name)] },
    personId: { type: "ref", ref: "person", expr: deal.personId, sort: [lower(person.firstName)] },
    ownerId: { type: "member", expr: deal.ownerId, sort: [lower(user.name)] },
    expectedClose: { type: "date", expr: deal.expectedClose, sort: [deal.expectedClose] },
    closedAt: { type: "timestamp", expr: deal.closedAt, sort: [deal.closedAt] },
    lostReason: { type: "text", expr: deal.lostReason, sort: [lower(deal.lostReason)] },
    createdAt: { type: "timestamp", expr: deal.createdAt, sort: [deal.createdAt] },
    updatedAt: { type: "timestamp", expr: deal.updatedAt, sort: [deal.updatedAt] },
  },
  task: {
    title: { type: "text", expr: task.title, sort: [lower(task.title)], first: true },
    dueDate: { type: "date", expr: task.dueDate, sort: [task.dueDate, task.dueTime] },
    status: { type: "enum", values: ["open", "done"], match: (v) => or(v.includes("open") ? isNull(task.doneAt) : undefined, v.includes("done") ? isNotNull(task.doneAt) : undefined), column: false },
    doneAt: { type: "timestamp", expr: task.doneAt, sort: [task.doneAt] },
    assigneeId: { type: "member", expr: task.assigneeId, sort: [lower(user.name)] },
    // One "Linked to" column as before; the three links filter separately.
    record: { type: "text" },
    personId: { type: "ref", ref: "person", expr: task.personId, column: false },
    companyId: { type: "ref", ref: "company", expr: task.companyId, column: false },
    dealId: { type: "ref", ref: "deal", expr: task.dealId, column: false },
    createdAt: { type: "timestamp", expr: task.createdAt, sort: [task.createdAt] },
  },
} satisfies Record<ViewEntity, Record<string, BuiltIn>>;

export type Field = FieldMeta & { builtIn?: BuiltIn };
export type ServerCatalog = ReadonlyMap<string, Field>;

/**
 * A list's catalog: its built-ins, then its active custom fields (007) as `cf:<id>` (multi-select is not sortable,
 * FR-004). Archived custom fields are not in it, so views naming them lose those parts (lenient check).
 */
export function fieldCatalog(entity: ViewEntity, customFields: CustomField[]): ServerCatalog {
  const catalog = new Map<string, Field>();
  for (const [key, b] of Object.entries(BUILT_INS[entity]) as [string, BuiltIn][]) {
    catalog.set(key, {
      key,
      type: b.type,
      ...(b.values && { values: b.values }),
      ...(b.ref && { ref: b.ref }),
      filter: Boolean(b.expr || b.match),
      sort: Boolean(b.sort),
      column: !b.first && b.column !== false,
      ...(b.first && { first: true }),
      builtIn: b,
    });
  }
  for (const f of customFields) {
    if (f.entity !== entity || f.archivedAt) continue;
    const key = `cf:${f.id}`;
    catalog.set(key, { key, type: f.type, label: f.label, ...((f.type === "select" || f.type === "multi_select") && { options: f.options }), filter: true, sort: f.type !== "multi_select", column: true });
  }
  return catalog;
}

/** The catalog without its SQL, for the browser. */
export const fieldMetas = (catalog: ServerCatalog): FieldMeta[] =>
  [...catalog.values()].map((field) => {
    const meta: Field = { ...field };
    delete meta.builtIn;
    return meta;
  });
