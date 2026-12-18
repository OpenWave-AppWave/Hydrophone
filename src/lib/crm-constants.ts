// Dependency-free, so client components can import them without pulling in the database schema.

/** 008: a stage's kind decides closing (won/lost set the closed date) and its badge; names are team data. */
export const STAGE_KINDS = ["open", "won", "lost"] as const;
export type StageKind = (typeof STAGE_KINDS)[number];
/** An active stage as forms, the board and the proposals panel need it. */
export type StageOption = { id: string; name: string; kind: StageKind; pipelineId: string };
/** Active pipelines, and active stages per pipeline (SR-005: also bound the extraction prompt). */
export const MAX_PIPELINES = 20;
export const MAX_STAGES = 30;
export const CURRENCIES = ["PLN", "EUR", "USD"] as const;
/** One billion in major units (zł, €, $), stored in minor units. */
export const MAX_AMOUNT_MINOR = 100_000_000_000;

/** 007: record types that carry custom fields, and the field types (a field's type never changes). */
export const CUSTOM_ENTITIES = ["person", "company", "deal", "task"] as const;
export type CustomEntity = (typeof CUSTOM_ENTITIES)[number];
export const CUSTOM_TYPES = ["text", "number", "money", "date", "select", "multi_select", "url", "email", "phone", "checkbox"] as const;
export type CustomType = (typeof CUSTOM_TYPES)[number];
/** A select option; its id is what records store, so renames never touch values. */
export type CustomOption = { id: string; label: string; archived: boolean };
/** Active fields per record type, AI-fillable ones among them, options per select field. */
export const MAX_FIELDS = 50;
export const MAX_AI_FIELDS = 15;
export const MAX_OPTIONS = 100;
/** Option labels of a record type's AI-fillable selects, all together: they are the extraction schema's enums. */
export const MAX_AI_OPTIONS = 300;
export const CUSTOM_MAX = { label: 100, hint: 300, text: 2_000 } as const;
/** What forms, detail pages and the proposals panel need of a field definition. */
export type CustomFieldDef = { id: string; label: string; type: CustomType; options: CustomOption[] };
