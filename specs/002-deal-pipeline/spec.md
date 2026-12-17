# Feature Specification: Deal pipeline

**Feature Branch**: `feature/002-deal-pipeline` (stacked on `feature/001-crm-core`)
**Created**: 2026-12-17
**Status**: Draft (provisional answers, owner to confirm)
**Input**: AQUA queue item 002: "Deal pipeline: stages, amount and currency, owner, links to company and people, board and list, stage changes with a keyboard alternative"

## User Scenarios & Testing

### User Story 1 - Track what we are trying to sell (Priority: P1)

A member creates a deal ("Wdrożenie CRM dla Acme", 24 000 PLN, company Acme, contact Łukasz Nowak, owner: me,
expected close 31 January), sees it on the board in its stage and opens its page.

**Why this priority**: Deals are what the sales team is measured on; the voice flow (006) will move them.

**Independent Test**: Create a deal from the Deals page and from a company page; it shows on the board, on the
company page and on the person page.

**Acceptance Scenarios**:

1. **Given** no deals, **When** a member opens Deals, **Then** an empty state offers "Add deal".
2. **Given** the deal form, **When** the member enters a title only, **Then** the deal is created in the first stage, owned by them, with no amount.
3. **Given** an amount "24 000,50" in PLN, **When** saved, **Then** the deal shows "24 000,50 zł" in Polish and "PLN 24,000.50" in English.
4. **Given** a company page, **When** the member clicks "Add deal", **Then** the form opens with the company filled in.

### User Story 2 - Move deals through the pipeline (Priority: P1)

On the board (one column per stage, with count and total per currency) a member drags a deal to the next stage, or
uses the stage select on the card with the keyboard. Moving to Won or Lost closes the deal; Lost asks for an
optional reason.

**Independent Test**: Move a deal from Lead to Proposal by drag and by select; the board, the deal page timeline and
the totals update; Undo in the toast moves it back.

**Acceptance Scenarios**:

1. **Given** a deal in Lead, **When** the member moves it to Proposal, **Then** it shows there at once, a toast offers Undo for 8 s, and the deal's timeline records "Lead → Proposal" with who and when.
2. **Given** the server refuses a move (deal deleted meanwhile), **Then** the card returns and an error toast explains.
3. **Given** a deal moved to Won, **Then** it gets a closed date and leaves the open columns' totals; the board shows Won and Lost as the last two columns with deals closed in the last 30 days.
4. **Given** a keyboard-only member, **When** they tab to a card's stage select and pick a stage, **Then** the move behaves like a drag.

### User Story 3 - See my deals and the numbers (Priority: P2)

A list view shows deals in a table with filters (owner: me/anyone, stage, search by title or company), live and in
the URL. The board can be filtered by owner too.

**Acceptance Scenarios**:

1. **Given** deals of two owners, **When** the member picks "Mine", **Then** board and list show only theirs.
2. **Given** the list, **When** the member searches "acme", **Then** deals whose title or company matches show.

### Edge Cases

- Amount: 0 or empty allowed; negative or above 1 000 000 000 refused; at most 2 decimals; both "24 000,50" and "24000.50" accepted.
- Currency: PLN (default), EUR, USD; totals are never summed across currencies (one line per currency).
- The person picked must belong to the picked company when both are given; otherwise the form says so.
- Deleting a company or person keeps its deals (link cleared); deleting a deal (confirm naming it) deletes its notes and stage history.
- The owner is deactivated: the deal keeps the owner's name; the owner select lists active members only.
- Moving a deal to the stage it is already in does nothing and records nothing.

## Requirements

- **FR-001**: Members MUST be able to create, view, edit and delete deals: title (required), amount and currency, stage, owner (default: creator), company, contact person, expected close date.
- **FR-002**: Stages are fixed in this version: Lead, Qualified, Proposal, Negotiation, Won, Lost (in this order).
- **FR-003**: Changing the stage MUST record a stage change (from, to, member, time); Won/Lost set the closed date, moving back to an open stage clears it; Lost accepts an optional reason (max 500 characters).
- **FR-004**: The board MUST support mouse drag, touch drag and a per-card stage select, with optimistic update, rollback on failure and Undo.
- **FR-005**: The list and board MUST filter by owner and (list) by stage and search text, live and in the URL.
- **FR-006**: Deal pages MUST show details, the stage history and notes on one timeline (newest first); notes on deals reuse 001's notes.
- **FR-007**: Person and company pages MUST list their deals (title, stage, amount) with "Add deal" prefilled.
- **FR-008**: Navigation gains Deals in the CRM group; all strings in pl and en; Ocean design rules as in 001.

### Security Requirements

- **SR-001..006** as in 001 (requireMember, zod, escaped search, withoutQueryValues, text-only rendering, UUIDs).
- **SR-007**: Amounts are integers in minor units end to end; parsing is unit-tested; no floating-point sums.
- **SR-008**: Stage changes are written in the same transaction as the deal update; the stage-change table is append-only for the app (no update/delete paths except the deal's own deletion).

### Key Entities

- **Deal**: title, amount (minor units) and currency, stage, owner, company, contact person, expected close date, closed date, lost reason, created by/at, updated at.
- **Stage change**: deal, from stage, to stage, member, time.
- **Note** (from 001): may now belong to a deal.

## Success Criteria

- **SC-001**: Moving a deal shows in under 100 ms (optimistic) and is saved in under 500 ms.
- **SC-002**: The board stays usable with 300 open deals (no layout jank, columns scroll on their own).
- **SC-003**: Every new page passes axe in both themes at 390 px and 1440 px.

## Assumptions (provisional, owner asleep; confirm or change)

- One pipeline with fixed stages; custom stages and probabilities later.
- One contact person per deal (more people later if needed); no products or line items.
- Won/Lost columns show the last 30 days only; older closed deals are in the list view.
- Currency list PLN/EUR/USD; no conversion.
