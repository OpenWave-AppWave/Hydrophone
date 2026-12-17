# Implementation Plan: Deal pipeline

**Branch**: `feature/002-deal-pipeline` (on top of 001) | **Spec**: `specs/002-deal-pipeline/spec.md`

## Summary

Two tables (`deal`, `deal_stage_change`), `note.deal_id`, a data module `src/lib/deals.ts`, a money helper, routes
`(app)/deals` (board default, `?view=list`), `deals/new`, `deals/[id]`, `deals/[id]/edit`, a board adapted from
MailOcean's CRM board (`../MailOcean/src/app/(app)/crm/board.tsx`: HTML5 drag, touch drag by grip, stage select,
optimistic move with rollback and Undo), deal sections on person and company pages.

## Data model (migration `0003_deal_pipeline`)

```
deal               id uuid pk, title text not null, amount_minor bigint (mode number), currency text not null default 'PLN'
                   check in ('PLN','EUR','USD'), stage text not null default 'lead' check in DEAL_STAGES,
                   owner_id text fk user (set null), company_id uuid fk company (set null), person_id uuid fk person (set null),
                   expected_close date, closed_at timestamp, lost_reason text,
                   created_by_id, created_at, updated_at; indexes (stage, updated_at desc), (owner_id), (company_id), (person_id)
deal_stage_change  id uuid pk, deal_id uuid fk deal cascade, from_stage text, to_stage text not null, actor_id text fk user,
                   created_at; index (deal_id, created_at desc)
note               + deal_id uuid fk deal cascade; check becomes num_nonnulls(person_id, company_id, deal_id) = 1
```

## Modules

- `src/lib/money.ts`: `parseAmount("24 000,50") → 2400050 | null | "invalid"`, `CURRENCIES`; formatting stays in the
  UI through `useFormatter().number(minor / 100, { style: "currency", currency })` (unit-tested parser only).
- `src/lib/deals.ts`: `DEAL_STAGES`, `OPEN_STAGES`; `listDeals({ q, stage, owner, page })`, `boardDeals({ owner })`
  (open deals + closed in 30 days) with totals per stage and currency computed in SQL (`sum(amount_minor)` group by
  stage, currency); `getDeal(id)` with company, person, owner names; `createDeal`, `updateDeal` (person-company
  consistency check, stage change recorded when stage differs), `moveDeal(id, stage, actorId, lostReason?)` in one
  transaction (`select … for update`, no-op when same stage, closed_at rules); `undoMove` = `moveDeal` back;
  `deleteDeal`; `dealTimeline(id)` = notes + stage changes merged by time; `dealsFor({ personId } | { companyId })`.
- `src/lib/notes.ts`: accept `{ dealId }`.
- Member list for the owner select: active members from `team.ts`'s existing query (reuse, do not duplicate).

## UI

- `deals/page.tsx`: PageHeader (Deals, "Add deal"), view switch (board/list as `SectionTabs`-like link pair), owner
  filter (`LiveFilterForm`, `owner=me|all`, default all), board or table. Board: columns horizontally scrollable on
  phones (snap), each column header with stage name, count and totals per currency (tabular).
- `deal-form.tsx` (client) with company select → person select filtered by company (native selects), amount text
  input with `inputMode="decimal"`, currency select, date input, owner select.
- `deals/[id]/page.tsx`: header with title, stage badge, amount, owner, company and person links; stage select;
  Lost reason prompt (small dialog) when moving to Lost; timeline (reuse 001 `Timeline` extended with stage-change
  items); Edit and Delete (AlertDialog).
- Person/company pages: "Deals" section with a compact table and "Add deal" link (`/deals/new?company=…&person=…`).
- Nav: Deals (`Handshake` icon) in the CRM group, first item.

## Tests

- Unit: `money.test.ts` (Polish and English formats, limits, decimals, garbage).
- DB: `deals.db.test.ts` (move records change once, same-stage no-op, closed_at rules, totals per currency, person
  must match company, deleting company keeps deal, deleting deal removes notes and changes, concurrent moves serialize).
- E2E: `deals.spec.ts` (US1, US2 via select and via mouse drag, Undo, US3 filters); a11y adds `/deals`,
  `/deals?view=list`, a deal page.

## Complexity tracking

The board is the largest client component; it is adapted from MailOcean's proven board instead of a DnD library.
