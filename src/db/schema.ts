import { sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { bigint, check, date, index, integer, jsonb, pgTable, primaryKey, text, time, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema";
import { CURRENCIES, DEAL_STAGES, MAX_AMOUNT_MINOR } from "../lib/crm-constants";

export * from "./auth-schema";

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
  "temporary_password_set",
  "member_deactivated",
  "member_reactivated",
  "password_reset_requested",
  "password_reset",
  "smtp_saved",
  "smtp_removed",
  "password_changed",
  "ai_key_saved",
  "ai_key_removed",
  "ai_settings_saved",
  "recording_retention_saved",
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

export const company = pgTable(
  "company",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    website: text("website"),
    phone: text("phone"),
    city: text("city"),
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [index("company_updated_at_idx").on(table.updatedAt.desc())],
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
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("person_email_idx").on(table.email).where(sql`email is not null`),
    index("person_company_idx").on(table.companyId),
    index("person_updated_at_idx").on(table.updatedAt.desc()),
  ],
);

const inList = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((v) => `'${v}'`).join(", "))})`;

export const deal = pgTable(
  "deal",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    // Minor units (grosze, cents): never floats.
    amountMinor: bigint("amount_minor", { mode: "number" }),
    currency: text("currency").notNull().default("PLN"),
    stage: text("stage", { enum: DEAL_STAGES }).notNull().default("lead"),
    ownerId: text("owner_id").references(() => user.id, { onDelete: "set null" }),
    companyId: uuid("company_id").references(() => company.id, { onDelete: "set null" }),
    personId: uuid("person_id").references(() => person.id, { onDelete: "set null" }),
    expectedClose: date("expected_close"),
    closedAt: timestamp("closed_at"),
    lostReason: text("lost_reason"),
    createdById: text("created_by_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    check("deal_currency_check", inList(table.currency, CURRENCIES)),
    check("deal_stage_check", inList(table.stage, DEAL_STAGES)),
    check("deal_amount_check", sql`${table.amountMinor} between 0 and ${sql.raw(String(MAX_AMOUNT_MINOR))}`),
    index("deal_stage_updated_idx").on(table.stage, table.updatedAt.desc()),
    index("deal_owner_idx").on(table.ownerId),
    index("deal_company_idx").on(table.companyId),
    index("deal_person_idx").on(table.personId),
  ],
);

/** Append-only history of a deal's stage (written with the deal update, gone with the deal). */
export const dealStageChange = pgTable(
  "deal_stage_change",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dealId: uuid("deal_id")
      .notNull()
      .references(() => deal.id, { onDelete: "cascade" }),
    fromStage: text("from_stage", { enum: DEAL_STAGES }),
    toStage: text("to_stage", { enum: DEAL_STAGES }).notNull(),
    actorId: text("actor_id").references(() => user.id),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("deal_stage_change_deal_idx").on(table.dealId, table.createdAt.desc())],
);

export const NOTE_KINDS = ["note", "task_done", "voice"] as const;
export const TRANSCRIPT_STATUSES = ["pending", "waiting_provider", "done", "failed"] as const;
export const EXTRACTION_STATUSES = ["none", "pending", "proposed", "applied", "failed", "dismissed"] as const;

/**
 * A typed note on exactly one person, company or deal. A voice note (`voice`) may have no parent yet (the Voice inbox);
 * its body is the transcript, null until transcribed, and its audio file lives on the recordings volume (recordings.ts).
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
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    check("note_kind_check", inList(table.kind, NOTE_KINDS)),
    check("note_extraction_status_check", inList(table.extractionStatus, EXTRACTION_STATUSES)),
    index("note_task_idx").on(table.taskId),
    check("note_body_check", sql`${table.kind} = 'voice' or ${table.body} is not null`),
    check("note_transcript_status_check", inList(table.transcriptStatus, TRANSCRIPT_STATUSES)),
    check(
      "note_parent_check",
      sql`num_nonnulls(${table.personId}, ${table.companyId}, ${table.dealId}) = 1 or (${table.kind} = 'voice' and num_nonnulls(${table.personId}, ${table.companyId}, ${table.dealId}) = 0)`,
    ),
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
    createdById: text("created_by_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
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
  },
  (table) => [
    check("voice_change_record_type_check", inList(table.recordType, VOICE_RECORD_TYPES)),
    index("voice_change_record_idx").on(table.recordId, table.createdAt.desc()),
    index("voice_change_note_idx").on(table.noteId),
  ],
);

export const REMINDER_STATUSES = ["sending", "sent", "failed"] as const;

/** One morning task email per member and Warsaw day; the row is the claim (task-reminders.ts). */
export const taskReminder = pgTable(
  "task_reminder",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    status: text("status", { enum: REMINDER_STATUSES }).notNull(),
    attempts: integer("attempts").notNull().default(1),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] }), check("task_reminder_status_check", inList(table.status, REMINDER_STATUSES))],
);

export const SETTING_NAMES = ["system_smtp", "openrouter", "elevenlabs", "ai_functions", "recording_retention"] as const;

/**
 * Settings changed from the panel; `system_smtp` holds the system mail server with its password encrypted, `openrouter`
 * and `elevenlabs` the provider keys (encrypted, with their last four characters), `ai_functions` provider and model per
 * function, `recording_retention` how long audio is kept (`{ days: number | null }`, null = forever).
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
