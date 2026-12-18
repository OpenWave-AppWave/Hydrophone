# Research: Custom pipelines and stages (2026-12-18)

Reuses the research brief `agent://ResearchCustomData` (pipelines part) and adds what this spec needed. Sources read
the same day; recheck before relying on exact wording.

## How comparable CRMs model pipelines

- **Pipedrive**: a deal lives in exactly one pipeline and one stage; deals move to another pipeline and stage from the
  board ("Move to"), in bulk, or from the deal page. Won and lost are deal statuses, not stages.
  Source: https://support.pipedrive.com/en/article/how-can-i-move-a-deal-to-another-pipeline
- **Pipedrive** stage deletion: "Deleting a stage will also delete the deals in that stage. Move your deals to another
  stage before deleting." Before deleting a pipeline, deals must be moved to another pipeline.
  Source: https://support.pipedrive.com/en/article/how-can-i-customize-my-pipeline-stages
  → We do better than this footgun: the delete dialog requires a target and moves deals in the same transaction
  (owner decision), and nothing that history mentions is ever hard-deleted.
- **HubSpot**: pipelines and stages are API objects; a stage with records in it cannot be deleted until they are moved,
  and closed stages are marked by metadata (`isClosed`, probability) rather than by name.
  Source: https://developers.hubspot.com/docs/api-reference/latest/crm/pipelines/guide
  → Our `kind open|won|lost` is the same idea: closing logic keys on kind, so renaming "Wygrana" changes nothing.

## Database

- **Composite foreign key keeps a stage inside its pipeline**: `foreign key (stage_id, pipeline_id) references
  pipeline_stage (id, pipeline_id)` needs a unique constraint on the referenced pair; with both columns `not null` the
  default `MATCH SIMPLE` null-skipping never applies.
  Source: https://www.postgresql.org/docs/current/ddl-constraints.html#DDL-CONSTRAINTS-FK
- `on delete restrict` on stage references makes hard deletion of a referenced stage fail, which backs the
  "archive if referenced" rule. Same source.
- Row locks: `select … for update` on the pipeline/stage row and `for share` in moves serialize deletion against moves.
  Source: https://www.postgresql.org/docs/current/explicit-locking.html#LOCKING-ROWS
- Drizzle supports composite foreign keys via `foreignKey({ columns: [...], foreignColumns: [...] })` in the table's
  extra config and `unique().on(a, b)`. Source: https://orm.drizzle.team/docs/indexes-constraints#foreign-key
- drizzle-kit generates DDL only; the data mapping (seed + update) is hand-written into the generated migration file
  between "add nullable columns" and "set not null / drop old columns", as earlier migrations in `drizzle/` keep plain
  SQL. Partial unique index `unique (pipeline_id, lower(name)) where archived_at is null` via `uniqueIndex().on(sql…)
  .where(sql…)`, same pattern as `person_email_idx` (`src/db/schema.ts:115`).

## Where the fixed stages live today (all must move to stage ids)

| Place | Lines | Use |
|---|---|---|
| `src/lib/crm-constants.ts` | 3-5 | `DEAL_STAGES`, `Stage` |
| `src/db/schema.ts` | 121-151, 154-167 | `deal.stage`, `deal_stage_check`, `deal_stage_updated_idx`, history text columns |
| `src/lib/deals.ts` | 12-13, 48-75, 100-107, 121-124, 167-210 | open/closed sets, list/board filters, history, `closing`, `updateDeal`, `moveDeal` |
| `src/lib/crm-input.ts` | 69 | `stage: z.enum(DEAL_STAGES)` |
| `src/app/(app)/deals/*` | actions 25-57, board 15-22 113-135, deal-form 53 96 125-133 148, deal-move 20-123, page 28-34 77-86 161-186, stage-badge 4-6, deals-section 32, new/page 33, [id]/page 43 52 80 | UI and actions |
| `src/components/timeline.tsx` | 22, 59, 129-139 | history and voice-change labels via `deals.stages.*` |
| `src/components/proposals/proposal-row.tsx` | 8, 80, 196-203 | stage select / label |
| `src/lib/extraction/` | schema 17 43-44 63-64; context 19 84-86 121 138 187; normalise 94 102; prompt 18 45; apply 228-229 323-328 | LLM enum, open-deal filter, default stage, undo history |
| `messages/{pl,en}.json` | `deals.stages` | labels (pl: Lead, Kwalifikacja, Oferta, Negocjacje, Wygrana, Przegrana) |
| tests | `src/lib/deals.db.test.ts`, `tasks.db.test.ts` 83 116, `extraction/*.test.ts`; e2e `deals.spec.ts` 5 89-150 160 178, `tasks.spec.ts` 16, `a11y.spec.ts` 41 50 53, `voice-to-crm.spec.ts` 83, `fake-ai/server.mjs` 46 | fixtures with stage slugs |

Stored stage slugs also exist in JSON: `voice_change.before/after` where `field = 'stage'` and
`voice_proposal.payload -> values/before -> stage`. Both are migrated (FR-012) so timelines and pending proposals keep
working.

## Decisions taken from the brief

- Tables `pipeline`, `pipeline_stage` and the composite FK as recommended; board index `(pipeline_id, stage_id,
  updated_at desc)`.
- Closing logic `kind in ('won','lost')`.
- Delete-with-move in one transaction writing one `deal_stage_change` per deal; referenced stages archived.
- Seeded names Polish (brief decision 3); deal moves between pipelines through edit with a required stage (decision 5).
- No new packages.

## Pitfalls checked

- `stageAt` on the board (`board.tsx:16-22`) must validate the dropped `data-stage` against the shown pipeline's ids
  (brief: "board drops").
- `inList` (`schema.ts:121`) uses `sql.raw`: fine for constants, never for stage names or ids.
- Strict JSON schema for the LLM: an enum of aliases (`S1…Sn`), not names, so renamed or odd names cannot break the
  schema; capped by SR-005 (≤ 20 × 30).
- e2e runs share one database: `pipelines.spec.ts` must not reorder or archive "Sprzedaż" (other specs rely on its
  board being the default) and must use unique names.
