# Requirements Quality Checklist: Inline editing of CRM fields

**Purpose**: Check that spec.md (with plan.md and tasks.md) is complete, unambiguous, testable and consistent before
implementation.
**Created**: 2026-12-20
**Feature**: `specs/016-inline-edit/spec.md`

Markers: `[x]` means the reviewer (Spec016Inline, 2026-12-20) found the criterion satisfied in the documents. Findings
and fixes are noted inline.

## Content quality

- [x] CHK001 The user stories describe value and behaviour, not implementation. Module, action and component names are
  in plan.md. The spec names only existing contracts it changes (`voice_change.source`, `CHANGE_SOURCES`) and the
  existing controls it keeps (008's stage control).
- [x] CHK002 Each user story has a priority, a "why", an independent test and Given/When/Then scenarios (US1–US6).
- [x] CHK003 Every owner decision is traced to an FR:
  - decision 1 (record pages and list cells): FR-001, FR-002, US1, US4;
  - decision 2 (save at once, Enter/blur/Escape, toast Undo 8 s, optimistic, rollback with the error under the field):
    FR-008–FR-012, FR-016;
  - decision 3 (never overwrite, show the current value, save again): FR-013–FR-015, SR-006, US2;
  - decision 4 (history who/field/before → after, new source, CHECK migration): FR-017–FR-020, US3;
  - decision 5 (empty custom fields as "Add…"): FR-025, US5;
  - decision 6 (Edit button and pages stay): FR-004, SR-012;
  - decision 7 (registry facts, NIP, derived values, pipeline not inline; no roles): FR-001, FR-003, FR-005, SR-002,
    T027.
- [x] CHK004 The scope boundaries are stated:
  - lists outside `ViewTable` (A13);
  - Edit page history and conflicts (A19);
  - stage edits stay 008's (FR-024, A9);
  - no popovers, live push, auto-retry or bulk edit (plan "Skipped on purpose").

## Requirement completeness

- [x] CHK005 Every inline field unit is listed per record type, with what is excluded (FR-001), and the list columns are
  mapped (FR-002, plan catalog).
- [x] CHK006 Every editor kind has a commit rule:
  - Enter, Shift+Enter in multi-line editors;
  - blur of the group;
  - select change only for single-input units;
  - checkbox toggle;
  - multi-select on group blur (FR-007, FR-008).
- [x] CHK007 Error states are enumerated with their codes and where they show (FR-012). `not_found` is a toast.
  `email_taken` and `record_invalid` carry links.
- [x] CHK008 The conflict behaviour is complete: detection, the message, the loaded value update, save again, Escape,
  per-unit scope, the equal-value case and every source of the other change (FR-013–FR-015, US2).
- [x] CHK009 Undo is complete:
  - the window (8 s offered, 15 s accepted);
  - validation and the conflict rule;
  - history removal;
  - single use;
  - refusal messages (FR-016, plan "Action contracts").
- [x] CHK010 Edge cases cover:
  - a deleted record, legacy invalid values, `email_taken`, the deal contact versus company, deactivated
    owners/assignees, `time_without_date`, task links, lost reason;
  - archived options and fields;
  - description sources;
  - fast sequential saves, the rate limit, network loss;
  - Undo after filtering, after navigation, and of values no longer valid;
  - closed tabs, two tabs, long values, multi-line text.
- [x] CHK011 Empty states: "Add…" for empty fields (FR-025), and the task History empty state (FR-020).
- [x] CHK012 Accessibility requirements are concrete:
  - names "Edit {field}" / "Add {field}";
  - labelled inputs, `aria-busy`, `aria-invalid`, `aria-describedby`, `role="alert"`;
  - focus return, the click-elsewhere rule, the filtered-row fallback, the IME guard;
  - 44 px targets;
  - axe in four combinations (FR-027–FR-030).
- [x] CHK013 Responsive covers the six widths of DESIGN.md §5 with an editor open (FR-029, T031).
- [x] CHK014 Polish and English copy is required (FR-031). The plan lists every new key in both languages.

## Requirement clarity and measurability

- [x] CHK015 Numeric limits are explicit:
  - 8 s Undo in the toast, 15 s on the server;
  - 60 saves per minute;
  - 8 000 characters per string, 64 per field name;
  - the 60 000-byte custom document;
  - 44 px and 24 px targets;
  - 12 rem cell editors;
  - 300 ms and 1 s p95.
- [x] CHK016 The success criteria are measurable and name their measurement: SC-001 and SC-006 in T032; SC-002 in T019;
  SC-003 and SC-004 in T009/T010/T005; SC-005 in T030/T031.
- [x] CHK017 "Same value" and "loaded value" are defined: the canonical form strings (A4, Terms), with equality on
  parsed values (FR-013, plan SE-3).
- [x] CHK018 "Tap must not both navigate and edit" is resolved deterministically. A link value never opens an editor,
  and a separate edit button does (FR-006, FR-021, US4-2).
- [x] CHK019 No `[NEEDS CLARIFICATION]` remains. The owner is away, so ten open points are decided and listed in
  Clarifications with assumptions A1–A20.

## Consistency (speckit-analyze pass, 2026-12-20)

- [x] CHK020 FR numbering is continuous (FR-001…FR-032), and so are SR-001…SR-012, AC-1…AC-15 and SC-001…SC-006.
  Every cross-reference was checked.
- [x] CHK021 Every FR and SR appears in plan.md, and every user-facing behaviour has a test task (tasks.md "Coverage
  map"). Gaps found and fixed:
  - FR-005 (no roles) had no test → T019 uses two members;
  - FR-031 and FR-032 had no mapping → T017/T031/T018 and T001/T035.
- [x] CHK022 Spec ↔ plan ↔ tasks conflicts were found and fixed:
  - The error code for a bad website was `invalid_url` in FR-012, but the schema's code is `invalid_website`
    (`crm-input.ts:32`). Fixed.
  - FR-008 said a currency select saves on change, while T028 saves on the group's Enter. Fixed: selects save on change
    only when they are the unit's only input.
  - US2's narrative named the colleague in the conflict message, against A18 (no name). Fixed.
  - SR-004 referenced an "FR-001 edge case" for description sources. Fixed to Edge Cases and A7.
  - The deal lock order said "release and retry", which a transaction cannot do. Fixed: roll back and rerun once
    (plan Flow, research.md, SE-4).
  - The task numbers in spec SC-001/SC-005/SC-006 and research.md pointed at the wrong tasks. Fixed: T032 and T030/T031.
  - The plan named a `useErrorText` helper that Hydrophone does not have. Fixed: `errors.<code>` as the Edit forms do.
  - `tasks.edit` duplicated the existing `tasks.editTitle`. Fixed: reuse.
- [x] CHK023 The timeline grouping key (`noteId:createdAt`) would merge two members' inline saves in the same
  transaction instant. Fixed: the key includes the source and the actor (plan, T020).
- [x] CHK024 Clean cutovers are named:
  - `taskRow`/`formOf` → `currentValues` task branch (T003);
  - `customDetails` → `InlineDetails` (T012);
  - `voice.changes.linkChanged` → named before → after lines (plan "Messages").
- [x] CHK025 Every referenced code location was re-read for this spec: the actions, writers, `currentValues`,
  `changes.ts`, `custom-fields.ts`, `schema.ts:437-470`, `timeline.tsx`, `view-table.tsx`, `deal-move.tsx`,
  `pipelines.ts:86,264`, and the `refresh()` precedent in `tasks/actions.ts`.

## Notes

- Residual risks, accepted and documented:
  - AC-8: a client faking `loaded` equal to the stored value, which is the same as the allowed "save again";
  - AC-15: id probing, since every member sees every record;
  - Edit page saves stay last-write-wins and history-free (A19, research.md risk 1);
  - the assistant's deal lock order is unchanged (research.md).
- Open for later (not v1): history and field conflicts for the Edit page; inline editing in task rows outside
  `ViewTable` and on board cards.
