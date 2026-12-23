import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { bigint, boolean, check, customType, date, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, smallint, text, time, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { session, user } from "./auth-schema";
import { CURRENCIES, CUSTOM_ENTITIES, CUSTOM_MAX, CUSTOM_TYPES, type CustomOption, MAX_AMOUNT_MINOR, STAGE_KINDS } from "../lib/crm-constants";
import { END_REASONS } from "../lib/assistant/events";
import { ENGINES, FALLBACK_REASONS } from "../lib/assistant/realtime";
import type { Diarization, Insight } from "../lib/insights/schema";
import { LOGO_TYPES, MAX_LOGO_BYTES } from "../lib/logo/image";
import type { Received } from "../lib/received";
import type { ViewConfig } from "../lib/views/config";

export * from "./auth-schema";
export * from "./oauth-schema";

export const invite = pgTable(
  "invite",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    acceptedAt: timestamp("accepted_at"),
    acceptedUserId: text("accepted_user_id").references(() => user.id),
    revokedAt: timestamp("revoked_at"),
    revokedById: text("revoked_by_id").references(() => user.id),
  },
  // One open invite per email; expired open invites are revoked before a new one is created.
  (table) => [uniqueIndex("invite_open_email_idx").on(table.email).where(sql`accepted_at is null and revoked_at is null`)],
);

export const ACCOUNT_EVENT_TYPES = [
  "member_created",
  "invite_created",
  "invite_accepted",
  "invite_revoked",
  "integrations_to_check",
  "temporary_password_set",
  "member_deactivated",
  "member_reactivated",
  "password_reset_requested",
  "password_reset",
  "smtp_saved",
  "smtp_removed",
  "smtp_unconfirmed",
  "smtp_confirmed",
  "temporary_password_ended",
  "accounts_to_check",
  "password_changed",
  "ai_key_saved",
  "ai_key_removed",
  "ai_settings_saved",
  "recording_retention_saved",
  "live_voice_saved",
  "registry_key_saved",
  "registry_key_removed",
  "research_settings_saved",
  "assistant_saved",
  "api_key_created",
  "api_key_revoked",
  "assistant_connected",
  "assistant_disconnected",
  "app_connected",
  "app_disconnected",
] as const;
export type AccountEventType = (typeof ACCOUNT_EVENT_TYPES)[number];

/** A "forgot password" link: only the SHA-256 of the token is stored; one open link per member. */
export const passwordReset = pgTable(
  "password_reset",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => [index("password_reset_user_idx").on(table.userId)],
);

/** Append-only: a trigger in the migration rejects UPDATE, DELETE and TRUNCATE. */
export const accountEvent = pgTable(
  "account_event",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type", { enum: ACCOUNT_EVENT_TYPES }).notNull(),
    actorId: text("actor_id").references(() => user.id),
    targetUserId: text("target_user_id").references(() => user.id),
    inviteId: uuid("invite_id").references(() => invite.id),
    email: text("email"),
    // System mail events: server and sender; reset events: the visitor's address. Never a secret.
    detail: text("detail"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("account_event_type_check", sql`${table.type} in (${sql.raw(ACCOUNT_EVENT_TYPES.map((t) => `'${t}'`).join(", "))})`),
    index("account_event_created_at_idx").on(table.createdAt),
  ],
);

// 007: a record's custom field values keyed by field id (custom-fields.ts); an object of at most 64 KiB.
const custom = () => jsonb("custom").$type<Record<string, unknown>>().notNull().default({});
const customCheck = (name: string, column: unknown) => check(name, sql`jsonb_typeof(${column}) = 'object' and octet_length(${column}::text) <= 65536`);

export const VAT_STATUSES = ["active", "exempt", "not_registered", "not_found"] as const;
export const REGISTRY_SOURCES = ["vat", "gus", "krs"] as const;
export type RegistrySource = (typeof REGISTRY_SOURCES)[number];
export type DescriptionSource = { url: string; title: string };

export const company = pgTable(
  "company",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    website: text("website"),
    phone: text("phone"),
    city: text("city"),
    custom: custom(),
    // 013: facts from public registers (registry/lookup.ts), written as given; `registry_sources`: who answered at the
    // last check, `registry_request_id` the VAT list's proof of that check.
    nip: text("nip"),
    regon: text("regon"),
    krs: text("krs"),
    legalName: text("legal_name"),
    legalForm: text("legal_form"),
    pkd: text("pkd"),
    registeredAddress: text("registered_address"),
    vatStatus: text("vat_status", { enum: VAT_STATUSES }),
    registrySources: text("registry_sources", { enum: REGISTRY_SOURCES }).array(),
    registryRequestId: text("registry_request_id"),
    registryCheckedAt: timestamp("registry_checked_at"),
    // 013: what the company does; `description_sources` only while it is a confirmed web research summary.
    description: text("description"),
    descriptionSources: jsonb("description_sources").$type<DescriptionSource[]>(),
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("company_updated_at_idx").on(table.updatedAt.desc()),
    customCheck("company_custom_check", table.custom),
    uniqueIndex("company_nip_idx").on(table.nip).where(sql`nip is not null`),
    check("company_nip_check", sql`${table.nip} ~ '^[0-9]{10}$'`),
    check("company_regon_check", sql`${table.regon} ~ '^([0-9]{9}|[0-9]{14})$'`),
    check("company_krs_check", sql`${table.krs} ~ '^[0-9]{10}$'`),
    check("company_vat_status_check", sql`${table.vatStatus} in (${sql.raw(VAT_STATUSES.map((v) => `'${v}'`).join(", "))})`),
    check("company_registry_sources_check", sql`${table.registrySources} <@ array[${sql.raw(REGISTRY_SOURCES.map((v) => `'${v}'`).join(", "))}]::text[]`),
  ],
);

const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });
/** 018: a company's logo (`logo/store.ts`). `member`: uploaded, or removed (no image); `website`: what was read from it, `tries` times without a result. */
export const companyLogo = pgTable(
  "company_logo",
  {
    companyId: uuid("company_id").primaryKey().references(() => company.id, { onDelete: "cascade" }),
    source: text("source", { enum: ["website", "member"] }).notNull(),
    website: text("website"),
    image: bytea("image"),
    type: text("type", { enum: LOGO_TYPES }),
    hash: text("hash"),
    tries: smallint("tries").notNull().default(0),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("company_logo_source_check", sql`${table.source} in ('website', 'member') and (${table.source} = 'website') = (${table.website} is not null)`),
    check("company_logo_image_check", sql`num_nulls(${table.image}, ${table.type}, ${table.hash}) in (0, 3) and octet_length(${table.image}) <= ${sql.raw(String(MAX_LOGO_BYTES))}`),
    check("company_logo_type_check", inList(table.type, LOGO_TYPES)),
  ],
);

export const person = pgTable(
  "person",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name"),
    // Stored trimmed and lower-cased (crm-input.ts), so the plain unique index is case-insensitive.
    email: text("email"),
    phone: text("phone"),
    title: text("title"),
    companyId: uuid("company_id").references(() => company.id, { onDelete: "set null" }),
    custom: custom(),
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    customCheck("person_custom_check", table.custom),
    uniqueIndex("person_email_idx").on(table.email).where(sql`email is not null`),
    index("person_company_idx").on(table.companyId),
    index("person_updated_at_idx").on(table.updatedAt.desc()),
  ],
);

const inList = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;

// 008: who created and last changed a pipeline or stage (SR-003), and when.
const audit = () => ({
  createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
  updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
const nameCheck = (name: string, column: unknown) => check(name, sql`char_length(${column}) between 1 and 60`);

/** 008: an ordered set of stages; archived ones stay for history (FR-001, FR-011). */
export const pipeline = pgTable(
  "pipeline",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    archivedAt: timestamp("archived_at"),
    ...audit(),
  },
  (table) => [nameCheck("pipeline_name_check", table.name), uniqueIndex("pipeline_name_idx").on(sql`lower(${table.name})`).where(sql`archived_at is null`)],
);

/**
 * 008: a stage of one pipeline; `kind` decides closing (FR-004). Never deleted while history names it (archived
 * instead, `on delete restrict` everywhere: SR-002/004). `unique(id, pipeline_id)` is the target of deal's composite key.
 */
export const pipelineStage = pgTable(
  "pipeline_stage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => pipeline.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    position: integer("position").notNull(),
    kind: text("kind", { enum: STAGE_KINDS }).notNull(),
    archivedAt: timestamp("archived_at"),
    ...audit(),
  },
  (table) => [
    check("pipeline_stage_kind_check", inList(table.kind, STAGE_KINDS)),
    nameCheck("pipeline_stage_name_check", table.name),
    unique("pipeline_stage_id_pipeline_key").on(table.id, table.pipelineId),
    uniqueIndex("pipeline_stage_name_idx").on(table.pipelineId, sql`lower(${table.name})`).where(sql`archived_at is null`),
    index("pipeline_stage_pipeline_idx").on(table.pipelineId, table.position),
  ],
);

export const deal = pgTable(
  "deal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    // Minor units (grosze, cents): never floats.
    amountMinor: bigint("amount_minor", { mode: "number" }),
    currency: text("currency").notNull().default("PLN"),
    pipelineId: uuid("pipeline_id")
      .notNull()
      .references(() => pipeline.id, { onDelete: "restrict" }),
    // Always a stage of `pipelineId` (composite key below: FR-003, SR-002).
    stageId: uuid("stage_id").notNull(),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "set null" }),
    companyId: uuid("company_id").references(() => company.id, { onDelete: "set null" }),
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    expectedClose: date("expected_close"),
    closedAt: timestamp("closed_at"),
    lostReason: text("lost_reason"),
    custom: custom(),
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("deal_currency_check", inList(table.currency, CURRENCIES)),
    customCheck("deal_custom_check", table.custom),
    check("deal_amount_check", sql`${table.amountMinor} between 0 and ${sql.raw(String(MAX_AMOUNT_MINOR))}`),
    foreignKey({ name: "deal_stage_fk", columns: [table.stageId, table.pipelineId], foreignColumns: [pipelineStage.id, pipelineStage.pipelineId] }).onDelete("restrict"),
    index("deal_pipeline_stage_idx").on(table.pipelineId, table.stageId, table.updatedAt.desc()),
    index("deal_owner_idx").on(table.ownerId),
    index("deal_company_idx").on(table.companyId),
    index("deal_person_idx").on(table.personId),
  ],
);

/**
 * 007: a custom field of one record type. Archived fields keep their values in the records (`custom`); only an
 * explicit purge removes them. `options`: select choices in display order, never removed while values may use them.
 */
export const customField = pgTable(
  "custom_field",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entity: text("entity", { enum: CUSTOM_ENTITIES }).notNull(),
    label: text("label").notNull(),
    type: text("type", { enum: CUSTOM_TYPES }).notNull(),
    options: jsonb("options").$type<CustomOption[]>().notNull().default([]),
    position: integer("position").notNull(),
    aiFill: boolean("ai_fill").notNull().default(false),
    aiHint: text("ai_hint"),
    archivedAt: timestamp("archived_at"),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("custom_field_entity_check", inList(table.entity, CUSTOM_ENTITIES)),
    check("custom_field_type_check", inList(table.type, CUSTOM_TYPES)),
    check("custom_field_label_check", sql`char_length(${table.label}) between 1 and ${sql.raw(String(CUSTOM_MAX.label))}`),
    check("custom_field_hint_check", sql`char_length(${table.aiHint}) <= ${sql.raw(String(CUSTOM_MAX.hint))}`),
    check("custom_field_options_check", sql`jsonb_typeof(${table.options}) = 'array' and (${table.type} in ('select', 'multi_select') or ${table.options} = '[]'::jsonb)`),
    // Case-insensitive among the active fields of a record type; archived ones may share a label.
    uniqueIndex("custom_field_label_idx").on(table.entity, sql`lower(${table.label})`).where(sql`archived_at is null`),
    index("custom_field_entity_idx").on(table.entity, table.position),
  ],
);

export const ORIGIN_KINDS = ["api_key", "connection", "mcp"] as const;

/** 017: the API key, connected app or AI client a change came from; the name stays readable after the key is gone. */
const originColumns = () => ({ originKind: text("origin_kind", { enum: ORIGIN_KINDS }), originId: uuid("origin_id"), originName: text("origin_name") });
const originCheck = (name: string, table: Record<"originKind" | "originId" | "originName", AnyPgColumn>) =>
  check(name, sql`num_nonnulls(${table.originKind}, ${table.originId}, ${table.originName}) in (0, 3) and ${inList(table.originKind, ORIGIN_KINDS)} and char_length(${table.originName}) <= 200`);

/**
 * Append-only history of a deal's stage (written with the deal update, gone with the deal). A pipeline move is a row
 * whose stages belong to different pipelines.
 */
export const dealStageChange = pgTable(
  "deal_stage_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    fromStageId: uuid("from_stage_id").references(() => pipelineStage.id, { onDelete: "restrict" }),
    toStageId: uuid("to_stage_id")
      .notNull()
      .references(() => pipelineStage.id, { onDelete: "restrict" }),
    actorId: text("actor_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    ...originColumns(),
  },
  (table) => [index("deal_stage_change_deal_idx").on(table.dealId, table.createdAt.desc()), originCheck("deal_stage_change_origin_check", table)],
);

/** 017: entries a connected app sent, with their facts in `note.received`. */
export const RECEIVED_KINDS = ["email", "ad_lead", "recording"] as const;
/** The only kinds a language model may read, everywhere (017, FR-017): a new kind stays out until it is added here. */
export const AI_NOTE_KINDS = ["note", "task_done", "voice"] as const;
export const NOTE_KINDS = [...AI_NOTE_KINDS, "analysis", ...RECEIVED_KINDS] as const;
export const TRANSCRIPT_STATUSES = ["pending", "waiting_provider", "done", "failed"] as const;
export const EXTRACTION_STATUSES = ["none", "pending", "proposed", "applied", "failed", "dismissed"] as const;

/**
 * A typed note on exactly one person, company or deal. A voice note (`voice`) may have no parent yet (the Voice inbox);
 * its body is the transcript, null until transcribed, and its audio file lives on the recordings volume (recordings.ts).
 * 012: an `analysis` is the one AI brief of a deal or person (output in `insight`, next steps as `voice_proposal`
 * rows); a recording of a whole conversation is a voice note with `notice_version` and `diarization`.
 */
export const note = pgTable(
  "note",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    body: text("body"),
    personId: uuid("person_id").references(() => person.id, { onDelete: "cascade" }),
    companyId: uuid("company_id").references(() => company.id, { onDelete: "cascade" }),
    dealId: uuid("deal_id").references(() => deal.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => user.id),
    // `task_done`: written when a linked task is completed (body = the task's title), removed when it is reopened.
    kind: text("kind", { enum: NOTE_KINDS }).notNull().default("note"),
    taskId: uuid("task_id").references((): AnyPgColumn => task.id, { onDelete: "set null" }),
    // Voice notes: the browser's id makes uploads idempotent; the file is `<note id>.<ext>`.
    clientId: uuid("client_id").unique(),
    audioPath: text("audio_path"),
    audioMime: text("audio_mime"),
    durationMs: integer("duration_ms"),
    // When the browser recorded it (a note may wait offline for days); relative dates in it are resolved from here.
    recordedAt: timestamp("recorded_at"),
    audioDeletedAt: timestamp("audio_deleted_at"),
    transcriptStatus: text("transcript_status", { enum: TRANSCRIPT_STATUSES }),
    transcriptError: text("transcript_error"),
    attempts: integer("attempts").notNull().default(0),
    // 006: proposed CRM changes from the transcript (voice_proposal); the version refuses a stale or second confirm.
    extractionStatus: text("extraction_status", { enum: EXTRACTION_STATUSES }).notNull().default("none"),
    extractionError: text("extraction_error"),
    extractionVersion: integer("extraction_version").notNull().default(0),
    // 012: an analysis's last good output; null while the first run is pending or after a cited note was deleted.
    insight: jsonb("insight").$type<Insight>(),
    // 012: a recording: the version of the recording notice the member confirmed (SR-006), and its speaker turns.
    noticeVersion: smallint("notice_version"),
    diarization: jsonb("diarization").$type<Diarization>(),
    received: jsonb("received").$type<Received>(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    ...originColumns(),
  },
  (table) => [
    check("note_kind_check", inList(table.kind, NOTE_KINDS)),
    check(
      "note_received_check",
      sql`(${inList(table.kind, RECEIVED_KINDS)}) = (${table.received} is not null) and (${table.received} is null or (${table.personId} is not null and ${table.originKind} is not null))`,
    ),
    // A deal's timeline lists the entries that came with it; they belong to the person.
    index("note_received_deal_idx").on(sql`(${table.received}->>'dealId')`).where(sql`${table.received} is not null`),
    originCheck("note_origin_check", table),
    check("note_extraction_status_check", inList(table.extractionStatus, EXTRACTION_STATUSES)),
    index("note_task_idx").on(table.taskId),
    check("note_body_check", sql`${table.kind} in ('voice', 'analysis') or ${table.body} is not null`),
    check("note_transcript_status_check", inList(table.transcriptStatus, TRANSCRIPT_STATUSES)),
    check(
      "note_parent_check",
      sql`(num_nonnulls(${table.personId}, ${table.companyId}, ${table.dealId}) = 1 or (${table.kind} = 'voice' and num_nonnulls(${table.personId}, ${table.companyId}, ${table.dealId}) = 0)) and (${table.kind} <> 'analysis' or (${table.companyId} is null and num_nonnulls(${table.personId}, ${table.dealId}) = 1))`,
    ),
    check("note_recording_check", sql`(${table.noticeVersion} is null and ${table.diarization} is null) or ${table.kind} = 'voice' or (${table.kind} = 'recording' and ${table.noticeVersion} is null)`),
    check("note_insight_check", sql`${table.insight} is null or ${table.kind} = 'analysis'`),
    // One analysis per deal and per person (FR-001), also when two members tap Analyse at once.
    uniqueIndex("note_analysis_deal_idx").on(table.dealId).where(sql`kind = 'analysis'`),
    uniqueIndex("note_analysis_person_idx").on(table.personId).where(sql`kind = 'analysis'`),
    // The Voice inbox: voice notes without a parent, or whose transcription failed.
    index("note_voice_idx").on(table.createdAt.desc()).where(sql`${table.kind} = 'voice'`),
    index("note_person_idx").on(table.personId, table.createdAt.desc()),
    index("note_company_idx").on(table.companyId, table.createdAt.desc()),
    index("note_deal_idx").on(table.dealId, table.createdAt.desc()),
  ],
);

/** A to-do with an optional due day (Europe/Warsaw calendar date) and time, linked to at most one record. */
export const task = pgTable(
  "task",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    dueDate: date("due_date"),
    dueTime: time("due_time"),
    assigneeId: text("assignee_id").references(() => user.id, { onDelete: "set null" }),
    // Deleting the record keeps an open task without its link; done tasks are deleted with the record (people.ts etc.).
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    companyId: uuid("company_id").references(() => company.id, { onDelete: "set null" }),
    dealId: uuid("deal_id").references(() => deal.id, { onDelete: "set null" }),
    doneAt: timestamp("done_at"),
    doneById: text("done_by_id").references(() => user.id, { onDelete: "set null" }),
    custom: custom(),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    customCheck("task_custom_check", table.custom),
    check("task_link_check", sql`num_nonnulls(${table.personId}, ${table.companyId}, ${table.dealId}) <= 1`),
    check("task_time_check", sql`${table.dueTime} is null or ${table.dueDate} is not null`),
    index("task_assignee_idx").on(table.assigneeId, table.doneAt, table.dueDate),
    index("task_person_idx").on(table.personId),
    index("task_company_idx").on(table.companyId),
    index("task_deal_idx").on(table.dealId),
  ],
);

export const PROPOSAL_KINDS = ["create_person", "update_person", "create_company", "update_company", "create_deal", "update_deal", "create_task", "add_note"] as const;
export const PROPOSAL_STATUSES = ["proposed", "applied", "skipped", "failed"] as const;

/**
 * One change the LLM proposed from a voice note, shown for review and written only when a member confirms
 * (extraction/apply.ts). `payload`: the form fields as strings (validated with the manual forms' schemas), the values
 * before for updates; `candidates`: records to choose from where the transcript matched several.
 */
export const voiceProposal = pgTable(
  "voice_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id")
      .notNull()
      .references(() => note.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    kind: text("kind", { enum: PROPOSAL_KINDS }).notNull(),
    targetId: uuid("target_id"),
    payload: jsonb("payload").notNull(),
    candidates: jsonb("candidates"),
    status: text("status", { enum: PROPOSAL_STATUSES }).notNull().default("proposed"),
    resultId: uuid("result_id"),
    error: text("error"),
  },
  (table) => [
    check("voice_proposal_kind_check", inList(table.kind, PROPOSAL_KINDS)),
    check("voice_proposal_status_check", inList(table.status, PROPOSAL_STATUSES)),
    uniqueIndex("voice_proposal_note_idx").on(table.noteId, table.position),
  ],
);

export const VOICE_RECORD_TYPES = ["person", "company", "deal", "task", "note"] as const;
export const CHANGE_SOURCES = ["note", "assistant", "inline", "api", "connection", "mcp"] as const;
export const CONFIRMED_VIA = ["voice", "tap"] as const;
/** 009: the lists that have saved views. */
export const VIEW_ENTITIES = ["person", "company", "deal", "task"] as const;

/**
 * What a confirmed voice note changed: one row per field (`field` null: the record was created), with the values
 * before and after and the member who confirmed. The app only adds rows; Undo adds the reverse ones.
 */
export const voiceChange = pgTable(
  "voice_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    noteId: uuid("note_id").references(() => note.id, { onDelete: "set null" }),
    recordType: text("record_type", { enum: VOICE_RECORD_TYPES }).notNull(),
    recordId: uuid("record_id").notNull(),
    field: text("field"),
    before: jsonb("before"),
    after: jsonb("after"),
    actorId: text("actor_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    // 014: changes the assistant wrote after the member confirmed them (no note; how it was confirmed, never the phrase).
    source: text("source", { enum: CHANGE_SOURCES }).notNull().default("note"),
    conversationId: uuid("conversation_id").references((): AnyPgColumn => assistantConversation.id, { onDelete: "set null" }),
    confirmedVia: text("confirmed_via", { enum: CONFIRMED_VIA }),
    ...originColumns(),
  },
  (table) => [
    check("voice_change_record_type_check", inList(table.recordType, VOICE_RECORD_TYPES)),
    check("voice_change_source_check", inList(table.source, CHANGE_SOURCES)),
    originCheck("voice_change_origin_check", table),
    check("voice_change_source_origin_check", sql`${table.originKind} is not distinct from case ${table.source} when 'api' then 'api_key' when 'connection' then 'connection' when 'mcp' then 'mcp' end`),
    check("voice_change_confirmed_via_check", inList(table.confirmedVia, CONFIRMED_VIA)),
    check("voice_change_assistant_check", sql`${table.source} = 'assistant' or (${table.conversationId} is null and ${table.confirmedVia} is null)`),
    index("voice_change_record_idx").on(table.recordId, table.createdAt.desc()),
    index("voice_change_note_idx").on(table.noteId),
  ],
);

export const LIVE_OUTCOMES = ["note", "navigate", "search", "question", "unsupported", "discarded", "fallback", "assistant"] as const;
export const LIVE_PURPOSES = ["note", "assistant"] as const;
export const LIVE_TRANSPORTS = ["elevenlabs", "relay"] as const;

/**
 * 011: one live voice session (one tap of the microphone in live mode): usage per Warsaw day (FR-019) and, on the relay
 * path, the single-use ticket (only its SHA-256, until consumed: SR-010). No transcript, no audio (SR-006).
 */
export const liveSession = pgTable(
  "live_session",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: text("member_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    reservedSeconds: integer("reserved_seconds").notNull(),
    chargedSeconds: integer("charged_seconds"),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
    endedAt: timestamp("ended_at"),
    outcome: text("outcome", { enum: LIVE_OUTCOMES }),
    llmRuns: integer("llm_runs").notNull().default(0),
    llmCost: doublePrecision("llm_cost").notNull().default(0),
    noteId: uuid("note_id").references(() => note.id, { onDelete: "set null" }),
    transport: text("transport", { enum: LIVE_TRANSPORTS }).notNull(),
    language: text("language", { enum: ["pl", "en"] }).notNull(),
    ticketHash: text("ticket_hash").unique(),
    ticketExpiresAt: timestamp("ticket_expires_at"),
    // The sign-in it was made with: its ticket ends with that session.
    sessionId: text("session_id"),
    connectedAt: timestamp("connected_at"),
    measuredSeconds: integer("measured_seconds"),
    // 014: an assistant conversation's listening; the relay takes its commit cap from here (SR-014).
    purpose: text("purpose", { enum: LIVE_PURPOSES }).notNull().default("note"),
  },
  (table) => [
    check("live_session_reserved_check", sql`${table.reservedSeconds} between 1 and 600`),
    check("live_session_charged_check", sql`${table.chargedSeconds} >= 0 and ${table.chargedSeconds} <= ${table.reservedSeconds}`),
    check("live_session_measured_check", sql`${table.measuredSeconds} >= 0 and ${table.measuredSeconds} <= ${table.reservedSeconds}`),
    check("live_session_outcome_check", inList(table.outcome, LIVE_OUTCOMES)),
    check("live_session_transport_check", inList(table.transport, LIVE_TRANSPORTS)),
    check("live_session_language_check", sql`${table.language} in ('pl', 'en')`),
    check("live_session_purpose_check", inList(table.purpose, LIVE_PURPOSES)),
    check("live_session_ticket_check", sql`${table.transport} = 'relay' or ${table.ticketHash} is null`),
    index("live_session_member_day_idx").on(table.memberId, table.startedAt),
  ],
);

export const CONVERSATION_MODES = ["voice", "typed"] as const;

/**
 * 014: one assistant conversation, counters only (FR-033): no transcript, answer or tool argument is ever stored here.
 * The text lives in the web server's memory (`lib/assistant/conversations.ts`). Deleted after 90 days.
 */
export const assistantConversation = pgTable(
  "assistant_conversation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberId: text("member_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    mode: text("mode", { enum: CONVERSATION_MODES }).notNull(),
    liveSessionId: uuid("live_session_id").references(() => liveSession.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at").defaultNow().notNull(),
    lastSeenAt: timestamp("last_seen_at").defaultNow().notNull(),
    endedAt: timestamp("ended_at"),
    endReason: text("end_reason", { enum: END_REASONS }),
    turns: integer("turns").notNull().default(0),
    toolCalls: integer("tool_calls").notNull().default(0),
    writes: integer("writes").notNull().default(0),
    llmCost: doublePrecision("llm_cost").notNull().default(0),
    ttsChars: integer("tts_chars").notNull().default(0),
    // 015 (FR-004): the engine it started with, the first fallback, the realtime cost in USD. No content.
    engine: text("engine", { enum: ENGINES }).notNull().default("cascaded"),
    fallbackReason: text("fallback_reason", { enum: FALLBACK_REASONS }),
    fallbackAt: timestamp("fallback_at"),
    realtimeCost: doublePrecision("realtime_cost").notNull().default(0),
  },
  (table) => [
    check("assistant_conversation_mode_check", inList(table.mode, CONVERSATION_MODES)),
    check("assistant_conversation_end_reason_check", inList(table.endReason, END_REASONS)),
    check("assistant_conversation_turns_check", sql`${table.turns} between 0 and 40`),
    check("assistant_conversation_tts_check", sql`${table.ttsChars} between 0 and 12000`),
    check("assistant_conversation_engine_check", inList(table.engine, ENGINES)),
    check("assistant_conversation_fallback_check", inList(table.fallbackReason, FALLBACK_REASONS)),
    check("assistant_conversation_realtime_cost_check", sql`${table.realtimeCost} >= 0`),
    index("assistant_conversation_member_day_idx").on(table.memberId, table.startedAt),
    // Integrations: the last fallback and the paused state (FR-019, US4).
    index("assistant_conversation_fallback_idx").on(table.fallbackAt).where(sql`fallback_at is not null`),
  ],
);

export const REMINDER_STATUSES = ["sending", "sent", "failed"] as const;

export const REMINDER_CHANNELS = ["email", "push"] as const;

/** One morning task summary per member, Warsaw day and channel; the row is the claim (task-reminders.ts). */
export const taskReminder = pgTable(
  "task_reminder",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    channel: text("channel", { enum: REMINDER_CHANNELS }).notNull().default("email"),
    status: text("status", { enum: REMINDER_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(1),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.day, table.channel] }),
    check("task_reminder_status_check", inList(table.status, REMINDER_STATUSES)),
    check("task_reminder_channel_check", inList(table.channel, REMINDER_CHANNELS)),
  ],
);

/**
 * 010: one browser on one device for one member (Web Push). Deleting the session detaches the row (no pushes); only
 * the same member's next session re-attaches it (push/send.ts, SR-008).
 */
export const pushSubscription = pgTable(
  "push_subscription",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sessionId: text("session_id").references(() => session.id, { onDelete: "set null" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    vapidKeyId: text("vapid_key_id").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    lastSuccessAt: timestamp("last_success_at"),
  },
  (table) => [check("push_subscription_endpoint_check", sql`char_length(${table.endpoint}) <= 1024`), index("push_subscription_user_idx").on(table.userId)],
);

/**
 * 010: one timed push per task, assignee and due moment; the row is the claim. Rescheduling gives a new `due_at`, so a
 * new reminder. shortcut: no partial index on task(due_date) for the sweep, add one if it shows in slow-query logs.
 */
export const taskPush = pgTable(
  "task_push",
  {
    taskId: uuid("task_id")
      .notNull()
      .references(() => task.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    status: text("status", { enum: REMINDER_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(1),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.taskId, table.userId, table.dueAt] }), check("task_push_status_check", inList(table.status, REMINDER_STATUSES))],
);

/**
 * 009: a named list configuration (`lib/views`). Personal views are the owner's alone; shared ones any member may
 * change. `updated_at` is also the token that refuses a stale save (FR-008). Names are unique per list among shared
 * views and per member among their personal ones (FR-009).
 */
export const savedView = pgTable(
  "saved_view",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entity: text("entity", { enum: VIEW_ENTITIES }).notNull(),
    name: text("name").notNull(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => user.id),
    shared: boolean("shared").notNull().default(false),
    config: jsonb("config").$type<ViewConfig>().notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
  },
  (table) => [
    check("saved_view_entity_check", inList(table.entity, VIEW_ENTITIES)),
    check("saved_view_name_check", sql`char_length(${table.name}) between 1 and 100`),
    check("saved_view_config_check", sql`jsonb_typeof(${table.config}) = 'object' and pg_column_size(${table.config}) <= 16384`),
    unique("saved_view_id_entity_key").on(table.id, table.entity),
    uniqueIndex("saved_view_shared_name_idx").on(table.entity, sql`lower(${table.name})`).where(sql`shared`),
    uniqueIndex("saved_view_personal_name_idx").on(table.entity, table.ownerId, sql`lower(${table.name})`).where(sql`not shared`),
    index("saved_view_owner_idx").on(table.ownerId, table.entity),
  ],
);

/** 009: a member's default view of one list; gone with the view (the list then shows the built-in view). */
export const savedViewDefault = pgTable(
  "saved_view_default",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    entity: text("entity", { enum: VIEW_ENTITIES }).notNull(),
    viewId: uuid("view_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.entity] }),
    foreignKey({ name: "saved_view_default_view_fk", columns: [table.viewId, table.entity], foreignColumns: [savedView.id, savedView.entity] }).onDelete("cascade"),
  ],
);

export const SETTING_NAMES = ["system_smtp", "openrouter", "elevenlabs", "ai_functions", "recording_retention", "web_push", "live_voice", "gus_bir", "company_research", "assistant"] as const;

/**
 * Settings changed from the panel; `system_smtp` holds the system mail server with its password encrypted, `openrouter`
 * and `elevenlabs` the provider keys (encrypted, with their last four characters), `ai_functions` provider and model per
 * function, `recording_retention` how long audio is kept (`{ days: number | null }`, null = forever), `web_push` the
 * VAPID key pair (private key encrypted; read only by `vapidKeys()` in push/send.ts), `live_voice` the live minutes per
 * member and day (`{ minutesPerDay, allowNonZdr? }`, 011), `gus_bir` the GUS REGON key (encrypted, with its last four
 * characters), `company_research` `{ webSearch: boolean }` (013).
 */
export const appSetting = pgTable(
  "app_setting",
  {
    name: text("name", { enum: SETTING_NAMES }).primaryKey(),
    value: text("value").notNull(),
    updatedById: text("updated_by_id").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [check("app_setting_name_check", sql`${table.name} in (${sql.raw(SETTING_NAMES.map((n) => `'${n}'`).join(", "))})`)],
);

export const RESEARCH_STATUSES = ["pending", "proposed", "applied", "dismissed", "failed"] as const;
export type ResearchProposal = { description: string; sources: { id: string; url: string; title: string }[]; nip: string | null; nipSource: string | null };
export type ResearchValues = { description: string | null; descriptionSources: DescriptionSource[] | null; nip: string | null };

/**
 * 013: one run of the web part of company research (research/run.ts): the proposal waits here until a member confirms
 * or dismisses it (research/apply.ts), with the company's values before and after a confirm. One pending run per company.
 */
export const companyResearch = pgTable(
  "company_research",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => company.id, { onDelete: "cascade" }),
    status: text("status", { enum: RESEARCH_STATUSES }).notNull().default("pending"),
    // A code: web_off, no_llm, no_sources or an AiErrorCode.
    error: text("error"),
    domain: text("domain").notNull(),
    locale: text("locale", { enum: ["pl", "en"] }).notNull(),
    proposal: jsonb("proposal").$type<ResearchProposal>(),
    before: jsonb("before").$type<ResearchValues>(),
    after: jsonb("after").$type<ResearchValues>(),
    requestedById: text("requested_by_id").references(() => user.id, { onDelete: "set null" }),
    resolvedById: text("resolved_by_id").references(() => user.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("company_research_status_check", inList(table.status, RESEARCH_STATUSES)),
    check("company_research_locale_check", inList(table.locale, ["pl", "en"])),
    uniqueIndex("company_research_pending_idx").on(table.companyId).where(sql`status = 'pending'`),
    index("company_research_company_idx").on(table.companyId, table.createdAt.desc()),
  ],
);

export const CONNECTED_APPS = ["mailocean", "adtsunami"] as const;
export type ConnectedApp = (typeof CONNECTED_APPS)[number];
export const CONNECTION_STATES = ["pending", "active", "closed"] as const;

/** 017: a one-time code that lets another Ocean app connect; only its hash is kept. Good for 15 minutes and one try. */
export const connectionCode = pgTable(
  "connection_code",
  {
    hash: text("hash").primaryKey(),
    app: text("app", { enum: CONNECTED_APPS }).notNull(),
    /** The only address that may use it: a code pasted on a hostile site is worth nothing there. */
    baseUrl: text("base_url").notNull(),
    createdById: text("created_by_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
  },
  (table) => [check("connection_code_app_check", inList(table.app, CONNECTED_APPS))],
);

/** 017: a paired app (Ocean Connect); columns as in the shared library's description. Both secrets go when it closes. */
export const appConnection = pgTable(
  "app_connection",
  {
    // Chosen by the app that pasted the code, the same on both sides.
    id: uuid("id").primaryKey(),
    app: text("app", { enum: CONNECTED_APPS }).notNull(),
    baseUrl: text("base_url").notNull(),
    state: text("state", { enum: CONNECTION_STATES }).notNull().default("pending"),
    secretOut: text("secret_out"),
    secretIn: text("secret_in"),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    activatedAt: timestamp("activated_at"),
    closedAt: timestamp("closed_at"),
    lastSuccessAt: timestamp("last_success_at"),
    lastError: text("last_error"),
    lastErrorAt: timestamp("last_error_at"),
  },
  (table) => [
    check("app_connection_app_check", inList(table.app, CONNECTED_APPS)),
    check("app_connection_state_check", inList(table.state, CONNECTION_STATES)),
    check("app_connection_secrets_check", sql`${table.state} <> 'closed' or num_nonnulls(${table.secretOut}, ${table.secretIn}) = 0`),
    uniqueIndex("app_connection_active_idx").on(table.app).where(sql`state = 'active'`),
  ],
);

/**
 * 017: a key for `/api/v1`, or for an AI client (`mcp`): only its SHA-256 is stored. The two kinds share nothing (K20). A
 * key whose creator is deactivated does not work.
 */
export const apiKey = pgTable("api_key", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  scopes: text("scopes").array().notNull(),
  hash: text("hash").notNull().unique(),
  last4: text("last4").notNull(),
  createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at"),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt: timestamp("revoked_at"),
}, (table) => [
  check("api_key_scopes_check", sql`('read' = any(${table.scopes}) and ${table.scopes} <@ array['read', 'pii:read', 'write']) or ('mcp' = any(${table.scopes}) and ${table.scopes} <@ array['mcp', 'write'])`),
]);

/**
 * 017: what already arrived, so that it applies once: a request with an Idempotency-Key (`source_id` the API key) and,
 * from wave 3, an event of a connected app. Holds the answer, never personal data; kept 90 days, or until the person, deal
 * or note it is about is deleted (trigger `external_ref_erase`, migration 0025).
 */
export const oceanInbox = pgTable(
  "ocean_inbox",
  {
    sourceId: uuid("source_id").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    requestHash: text("request_hash").notNull(),
    status: integer("status").notNull(),
    result: jsonb("result"),
    receivedAt: timestamp("received_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.sourceId, table.eventId] }), index("ocean_inbox_received_idx").on(table.receivedAt), index("ocean_inbox_result_idx").on(sql`(${table.result}->>'id')`)],
);

/**
 * 017: a person's value as AI clients see it: a random token like [OSOBA_7F3K2Q]. The same value (by its fingerprint)
 * keeps its token; the value is encrypted and only decrypted for a member or for a tool's arguments.
 */
export const piiToken = pgTable(
  "pii_token",
  {
    token: text("token").primaryKey(),
    kind: text("kind").notNull(),
    valueHmac: text("value_hmac").notNull(),
    valueEnc: text("value_enc").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [uniqueIndex("pii_token_value_idx").on(table.kind, table.valueHmac)],
);

/** 017: whose data a token stands for: a person's or company's id, or `member:<id>`. Deleting the record deletes its tokens (trigger `pii_token_erase`). */
export const piiTokenRef = pgTable(
  "pii_token_ref",
  {
    token: text("token")
      .notNull()
      .references(() => piiToken.token, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
  },
  (table) => [primaryKey({ columns: [table.token, table.subject] }), index("pii_token_ref_subject_idx").on(table.subject)],
);

export const PROPOSAL_SOURCES = ["mcp", "connection"] as const;
/** `erase_…`: a connected app deleted what it had sent; a member decides whether it goes here too. */
export const OCEAN_PROPOSAL_KINDS = [...PROPOSAL_KINDS, "erase_person", "erase_recording"] as const;
export const PROPOSAL_STATES = ["pending", "approved", "rejected", "expired"] as const;
export const PROPOSAL_SUBJECTS = ["person", "company", "deal", "note"] as const;
/**
 * 017 (FR-038, FR-039, K24): a change an AI client asks for, waiting for a member. `params` holds the form values with the
 * client's tokens, never what they stand for, and is emptied by the decision. Deleting the subject deletes the row and
 * revoking the key expires it (triggers `ocean_proposal_subject_erase`, `ocean_proposal_key_revoked`).
 */
export const oceanProposal = pgTable(
  "ocean_proposal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    source: text("source", { enum: PROPOSAL_SOURCES }).notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceName: text("source_name").notNull(),
    kind: text("kind", { enum: OCEAN_PROPOSAL_KINDS }).notNull(),
    subjectType: text("subject_type", { enum: PROPOSAL_SUBJECTS }),
    subjectId: uuid("subject_id"),
    subjectVersion: text("subject_version"),
    params: jsonb("params").$type<{ values?: Record<string, string> }>().notNull(),
    state: text("state", { enum: PROPOSAL_STATES }).notNull().default("pending"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    decidedById: text("decided_by_id").references(() => user.id),
    decidedAt: timestamp("decided_at"),
    errorCode: text("error_code"),
  },
  (table) => [
    check("ocean_proposal_source_check", inList(table.source, PROPOSAL_SOURCES)),
    check("ocean_proposal_kind_check", inList(table.kind, OCEAN_PROPOSAL_KINDS)),
    check("ocean_proposal_state_check", inList(table.state, PROPOSAL_STATES)),
    check("ocean_proposal_subject_check", sql`(${table.subjectType} is null) = (${table.subjectId} is null) and ${inList(table.subjectType, PROPOSAL_SUBJECTS)}`),
    index("ocean_proposal_pending_idx").on(table.createdAt).where(sql`${table.state} = 'pending'`),
    index("ocean_proposal_source_idx").on(table.sourceId),
    index("ocean_proposal_subject_idx").on(table.subjectId),
  ],
);

export const LINKED_TYPES = ["person", "deal", "note"] as const;

/**
 * 017: which record of a connected app is which record here. `erased_at`: a marker; the record was deleted here, so
 * sending it again is refused. The trigger `external_ref_erase` (migration 0022) sets it on every delete of a person,
 * deal or note, whatever part of the app deletes.
 */
export const externalRef = pgTable(
  "external_ref",
  {
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id),
    remoteType: text("remote_type").notNull(),
    remoteId: text("remote_id").notNull(),
    localType: text("local_type", { enum: LINKED_TYPES }).notNull(),
    localId: uuid("local_id").notNull(),
    url: text("url"),
    status: jsonb("status"),
    statusAt: timestamp("status_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    erasedAt: timestamp("erased_at"),
  },
  (table) => [
    primaryKey({ columns: [table.connectionId, table.remoteType, table.remoteId] }),
    check("external_ref_local_type_check", inList(table.localType, LINKED_TYPES)),
    check("external_ref_marker_check", sql`${table.erasedAt} is null or num_nonnulls(${table.url}, ${table.status}, ${table.statusAt}) = 0`),
    index("external_ref_local_idx").on(table.localType, table.localId),
  ],
);

export const OUTBOX_STATES = ["pending", "delivered", "rejected", "dead"] as const;
/**
 * 017: events for the connected apps, written by triggers with their cause (migration 0033): a changed linked deal
 * (`ocean_queue_status`) and a deleted linked person or deal (`external_ref_erase`). Ids only: the content is put
 * together when it is sent. The id is the event's, the same on every attempt.
 */
export const oceanOutbox = pgTable(
  "ocean_outbox",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    connectionId: uuid("connection_id")
      .notNull()
      .references(() => appConnection.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    params: jsonb("params").$type<Record<string, unknown>>().notNull().default({}),
    origin: text("origin").notNull().default("hydrophone"),
    actorId: text("actor_id").references(() => user.id),
    occurredAt: timestamp("occurred_at").notNull(),
    notBefore: timestamp("not_before"),
    state: text("state", { enum: OUTBOX_STATES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at").notNull(),
    leaseUntil: timestamp("lease_until"),
    leaseToken: uuid("lease_token"),
    errorCode: text("error_code"),
    result: jsonb("result"),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    check("ocean_outbox_state_check", inList(table.state, OUTBOX_STATES)),
    index("ocean_outbox_due_idx").on(table.nextAttemptAt).where(sql`${table.state} = 'pending'`),
    index("ocean_outbox_subject_idx").on(table.subjectId),
    index("ocean_outbox_connection_idx").on(table.connectionId, table.state),
    // One waiting status of a deal takes in later changes until its first attempt (K10).
    uniqueIndex("ocean_outbox_status_idx").on(table.connectionId, table.subjectId).where(sql`${table.type} = 'record.status' and ${table.state} = 'pending' and ${table.attempts} = 0`),
  ],
);

/** Seconds of audio a member had transcribed per Europe/Warsaw day, as the provider counted them; deleting a note does not give them back. */
export const transcribedTime = pgTable(
  "transcribed_time",
  {
    memberId: text("member_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    seconds: integer("seconds").notNull(),
  },
  (table) => [primaryKey({ columns: [table.memberId, table.day] })],
);

/** 013: VAT list `search` calls per Europe/Warsaw day, claimed before each call (SR-012: MF allows 100 a day per IP). */
export const registryQuota = pgTable(
  "registry_quota",
  {
    day: date("day").primaryKey(),
    vatCalls: integer("vat_calls").notNull().default(0),
  },
  (table) => [check("registry_quota_vat_calls_check", sql`${table.vatCalls} >= 0`)],
);
