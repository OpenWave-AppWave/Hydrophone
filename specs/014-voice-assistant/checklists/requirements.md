# Requirements Quality Checklist: Voice assistant (cascaded engine)

**Purpose**: Validate that spec.md is complete, clear, consistent and testable before implementation, and that
plan.md and tasks.md trace back to it (speckit-checklist and speckit-analyze passes of 2026-12-19).
**Created**: 2026-12-19
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md) · [tasks.md](../tasks.md) · [research.md](../research.md)

**Review Ownership**: reviewed by the spec author against the owner decisions of 2026-12-19, the constitution 1.0.0 and
the shared 014/015 contract. `[x]` = the criterion is met by the requirements as written.

## Content quality

- [x] CHK001 The spec states what and why per user story; implementation detail is confined to FRs that the owner
  fixed (engines, half-duplex, confirmation) or that the contract with 015 needs (module and function names).
- [x] CHK002 Every owner decision (1–6) maps to requirements: 1 → FR-011, FR-015, A-15; 2 → FR-004–FR-008; 3 →
  FR-018–FR-023; 4 → FR-001, edge case "Record and Assistant at once"; 5 → US1, US2, US4, US5, FR-015, FR-027–FR-029;
  6 → A-6, T001.
- [x] CHK003 User stories are prioritised (P1: US1, US2; P2: US3–US6), each with an independent test and Given/When/Then
  scenarios.
- [x] CHK004 Polish and English copy exist for every user-visible string the spec quotes (FR-040 namespaces); quoted
  Polish strings are examples, final copy comes from `messages/*.json`.

## Requirement completeness

- [x] CHK005 The conversation lifecycle is complete: open (FR-002), listen (FR-005), half-duplex (FR-006), interrupt
  (FR-007), every end condition (FR-008), post-end state (FR-008).
- [x] CHK006 Each tool has kind, arguments with limits, data and card (FR-015 table); the absence of delete, create
  record, outbound and generic query tools is explicit.
- [x] CHK007 Write rules are complete: propose-only (FR-017), one pending change, expiry and replacement (FR-018),
  template read-back (FR-019), exact phrases and window (FR-020), atomic confirm with stale check and tap-only cases
  (FR-021), Undo (FR-022), history (FR-023).
- [x] CHK008 Speech out is specified end to end: sentence splitting, server-held text, prefetch, playback path, iOS
  session and unlock, format per model, failure to text-only (FR-024–FR-026).
- [x] CHK009 Failure states are enumerated with one defined behaviour each (FR-035 table) and covered by edge cases
  (restart, offline, background, stale record, deleted record).
- [x] CHK010 Limits and budgets are numeric: per turn (FR-011), per conversation, per member and day, rate limits
  (FR-032); accounting fields (FR-033).
- [x] CHK011 Privacy states what is stored, where and for how long, including what is not stored (FR-041, FR-009, A-2).
- [x] CHK012 Accessibility requirements cover landmarks, focus, announcements, reduced motion, keyboard and the earcon
  (FR-036–FR-039); responsive behaviour names the six widths (FR-040).
- [x] CHK013 Integrations changes are specified, including the voice validator fix and the Test format fix (FR-025,
  FR-030, US6 acceptance 1–2).

## Requirement clarity

- [x] CHK014 Vague terms are quantified: "about 10 s" → 10 s from `/heard` with 2 s server slack; "silence" → 20 s in
  `listening` without partial text; "fast" → SC-001 medians; "short answers" → 3 sentences / 600 / 900 characters.
- [x] CHK015 The confirmation and goodbye matchers are fully enumerated per locale, with normalisation and fillers
  (FR-020), so two implementers would build the same function.
- [x] CHK016 End-of-turn thresholds are numbers with a stated tuning task (FR-005: 0.8, 0.3, 600 ms, 1.2 s; T001, T029).
- [x] CHK017 "Several records at once" is defined (a change touching more than one record; v1: `propose_complete_tasks`
  with more than one task).

## Requirement consistency

- [x] CHK018 Shared names agree across spec, plan and tasks and with 015 (`tools.ts`, `callTool`, `confirmPending`,
  `readBack`, `matchConfirmation`, `matchGoodbye`, `events.ts`, `assistant_conversation`, `app_setting assistant`,
  `assistant.*`, `e2e/voice-assistant.spec.ts`).
- [x] CHK019 Tool count is 19 everywhere (spec FR-015 table, plan tests, research probe).
- [x] CHK020 The heard window, Undo window (30 s), pending expiry (2 min) and turn caps have one value each across
  documents.
- [x] CHK021 011 behaviour is unchanged for notes: Record button, commit cap 5, note sessions; the assistant only adds
  `purpose` and an optional `turn` (SR-014, plan "Relay and 011 changes").
- [x] CHK022 Constitution IV is met by the visible and spoken card; the model's prose never stands in for the preview
  (FR-019, AC-9).

## Acceptance criteria and measurability

- [x] CHK023 Success criteria are measurable and name how they are measured (SC-001, SC-004 from counters, SC-005/SC-008
  scripted questions, SC-002/SC-003 in e2e, SC-006 axe and widths).
- [x] CHK024 Every user-facing behaviour has a test task: US1 T019, US2 T020, US3 T025, US4 T026, US5 T027, US6 T028,
  a11y/responsive T030; every pure rule a unit test (plan "Test plan").
- [x] CHK025 Tests never call live providers; the only live calls are T001 and T029, gated on `.env.probe` and capped.

## Security requirements and abuse cases

- [x] CHK026 Assets, threat sources and abuse cases are listed; each abuse case maps to at least one SR (AC-1…AC-23).
- [x] CHK027 OWASP LLM01, LLM02/05, LLM06 and LLM10 each have a requirement (SR-004, SR-005/SR-010, SR-006, SR-008).
- [x] CHK028 Residual risks are stated where accepted (AC-6 misleading spoken sentence, AC-13 bystander "tak", AC-17
  people in the room).
- [x] CHK029 New API surfaces were reviewed for sharp edges (plan "Sharp edges reviewed").

## Scenario and edge-case coverage

- [x] CHK030 Primary, alternate and failure flows exist for each story; recovery after restart and offline is defined.
- [x] CHK031 Concurrency is covered: two tabs, a typed turn during a voice turn, a voice "tak" racing a tap (atomic
  take), a record edited between read-back and confirmation.
- [x] CHK032 Language edge cases are covered: Polish inflection in search, mixed-language speech, currencies.

## Dependencies and assumptions

- [x] CHK033 Every decision taken without the owner is recorded with its reason under Assumptions (A-1…A-15).
- [x] CHK034 External facts carry their source and verification status in research.md, and every unmeasured fact that
  a default depends on is in T001.
- [x] CHK035 Dependencies on 011 (live paths, minutes), 009 (views), 008 (pipelines), 012 (insights) and 013 (research)
  are named with the functions reused.

## Notes

- Analyze pass (2026-12-19) found and fixed: tool count (20 → 19) in plan and research; the text-only voice window
  (FR-026) missing from the plan's client flow; task references (phone check T033, design system T002).
- Open for implementation, not for the spec: the TTS default (A-6) and the assistant model default (A-5) are fixed by
  T001 with the owner; SC-001 may trigger the streaming fallback described in research.md §1.
