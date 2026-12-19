# Requirements Quality Checklist: Speech-to-speech assistant mode (realtime engine)

**Purpose**: Check that spec.md (with plan.md and tasks.md) is complete, unambiguous, testable and consistent before
implementation.
**Created**: 2026-12-19
**Feature**: `specs/015-realtime-voice/spec.md`

Markers: `[x]` means the reviewer (Spec015Realtime, 2026-12-19) found the criterion satisfied in the documents.
Findings and fixes are noted inline.

## Content quality

- [x] CHK001 The user stories describe value and behaviour, not implementation. The protocol and module detail is in
  plan.md; the spec names only the contract names 014 fixes.
- [x] CHK002 Each user story has a priority, a "why", an independent test and Given/When/Then scenarios (US1–US5).
- [x] CHK003 Every owner decision that applies is traced:
  - decision 1 (both engines, Azure ZDR pin, Integrations switch): FR-001–FR-005;
  - decision 2 (continuous conversation, half-duplex): FR-016, FR-017, US5;
  - decision 3 (read-back card, "tak", tap for bulk changes; 014 has no delete tool): FR-009, FR-014, SR-004;
  - decision 4 (two buttons): unchanged from 014 (the Input section);
  - decision 5 (tool scope): FR-011;
  - decision 6 (TTS voice measurement): not applicable to realtime; its own voice choice is in T001.
- [x] CHK004 The scope boundaries are stated:
  - typed conversations stay cascaded;
  - no model or voice picker;
  - no full duplex;
  - no non-ZDR opt-in;
  - no history compaction;
  - plan "Skipped on purpose".

## Requirement completeness

- [x] CHK005 The caller-transcript problem is resolved with a decision and its alternatives (research.md "Caller
  transcript"; spec Clarifications).
- [x] CHK006 The relay ↔ tool-layer access decision is made and justified, and tool logic is not duplicated
  (research.md "Tool layer access"; FR-021; SR-002).
- [x] CHK007 Dropping calls of cancelled responses is specified, including `incomplete` and `failed`, and a newer turn
  during a tool call (FR-012, FR-013, SR-003).
- [x] CHK008 Voice confirmation is identical to 014: Scribe text, 014's matcher, 014's window. The realtime-specific
  risk (a paraphrased read-back) has a deterministic guard (FR-014, `REALTIME_VOICE_CONFIRM`).
- [x] CHK009 The barge-in policy is stated with reasons (half-duplex, tap only; FR-016, FR-017; research.md
  "Barge-in").
- [x] CHK010 Costs are covered:
  - re-billed history is estimated;
  - per-response and per-conversation caps exist;
  - the spend hold for two sessions is explained;
  - concurrency and the connect rate are bounded (FR-022–FR-024, research.md "Costs", "Capacity").
- [x] CHK011 The OpenRouter limits (30 min session, 5 min idle, $0.50 hold, 20 concurrent, 20 connects/min) are each
  mapped to a behaviour (research.md "OpenRouter Realtime facts", FR-022, FR-024).
- [x] CHK012 The alpha-API risk has an automatic fallback for every failure class, and a breaker (FR-018–FR-020; the
  research.md trigger table).
- [x] CHK013 Edge cases cover:
  - echo;
  - an empty Scribe turn;
  - mixed "tak";
  - the tool cap;
  - invalid calls;
  - an interrupted read-back;
  - downstream overflow;
  - a missing `played`;
  - background, relay restart and web restart;
  - Scribe failure;
  - two tabs;
  - low balance;
  - Polish quality.
- [x] CHK014 Error and empty states have user-visible copy keys (`assistant.fallback.*`,
  `integrations.assistant.engine.*`). The disabled reasons are enumerated (`no_key`, `not_listed`, `not_zdr`,
  `live_off`, `relay_gate`).
- [x] CHK015 Accessibility requirements are concrete:
  - native radios with a legend;
  - `aria-describedby` for the disabled reason;
  - one polite announcement for a switch;
  - captions and reduced motion as in 014;
  - axe at 390/1440 in both themes (FR-025, FR-026, SC-006, T018).
- [x] CHK016 The responsive layout covers all six widths, 320/390/768/1024/1440/1920 (FR-026, T018).
- [x] CHK017 Polish and English copy is required for every new string (FR-027).

## Requirement clarity and measurability

- [x] CHK018 Numeric limits are explicit:
  - 1 500 ms Scribe wait;
  - 5 s `session.updated`, 8 s ready;
  - 5 s / 60 s response timers;
  - $0.75 cap;
  - 1 600 output tokens;
  - 8 conversations, 16 connects/min;
  - 4 MiB queue;
  - ±60 s signature window;
  - 32 KiB body;
  - 8 KiB arguments;
  - 16 KiB outputs;
  - 3 failures / 15 min → 30 min breaker.
- [x] CHK019 The success criteria are measurable and name their measurement task: SC-001 and SC-004 in T019; SC-005 in
  T001; SC-002, SC-003, SC-006 in e2e; SC-007 in unit tests.
- [x] CHK020 "Same UI as 014" is made precise: the only differences are the "Fast mode" badge and the switch notice
  (FR-025).
- [x] CHK021 The read-back match rule is defined precisely: normalisation, and ≤ 1 word differing per 10 (research.md
  "Turn handling").

## Security requirements

- [x] CHK022 The assets, trust boundaries and abuse cases are listed. Each SR names its ACs, and each AC maps to an SR
  or is an accepted residual (AC-9, AC-19).
- [x] CHK023 The new internal endpoint has authentication, replay protection, binding, size limits and logging rules
  (SR-001).
- [x] CHK024 The model cannot write or confirm. A browser cannot open the voice window without the match check, because
  014's `/heard` refuses realtime conversations (SR-004).
- [x] CHK025 The upstream is fixed and pinned to a ZDR endpoint without fallback, and the forbidden fields are named
  (SR-005, SR-009).
- [x] CHK026 There is no CSP widening (SR-010).

## Consistency (speckit-analyze pass, 2026-12-19)

- [x] CHK027 The 014 names match the shared contract and 014's answers: `TOOL_DEFINITIONS`, `callTool`, `beginTurn`,
  `recordTurn`, `readBack`, `confirmPending`, `cancelPending`, `undoAssistantChange`, `markHeard`, `requireTap`,
  `matchConfirmation` ("yes"/"no"/"undo"/null), `matchGoodbye`,
  `AssistantEvent`/`assistantEvent`, `/heard`, `assistant_conversation`, `live_session.purpose`, the `assistant`
  setting, `assistant-playback`, and the e2e project `assistant`. T003 rechecks them against the merged code.
- [x] CHK028 FR numbering is continuous (FR-001…FR-027), and every cross-reference points at the right FR. Fixed during
  the review: the fallback FR was referenced as FR-016 before renumbering, and the timing FR was misnumbered "FR-016a".
- [x] CHK029 Every FR and SR appears in plan.md, and every user-facing behaviour has a test task (tasks.md "Coverage
  map").
- [x] CHK030 Spec ↔ plan conflicts were resolved:
  - Per-response `tool_choice` is not a documented per-response option on OpenRouter for this model; only
    `instructions`, `tools` and `output_modalities` are. Fixed: the spec and plan use `tools: []` per response.
  - Caption events: the spec said the relay builds 014 `say` events, the plan said web does. Fixed: web builds them in
    the `reply` op, and the relay never builds an `AssistantEvent` (FR-007).
  - The web-restart edge case said the relay "ends" the session, while the plan falls back. Fixed: fallback
    `internal_error`, then 014's conversation-lost behaviour.
  - Goodbye: the browser waits for the goodbye response's playback before 014's `/end` (plan Flow step 4).
- [x] CHK031 Task references in research.md point at the right tasks: the latency log in T010/T019, the schema fix
  before T009.
- [x] CHK032 Every task has exact files. The tasks start after 014 is merged, and T001 is the only live probe (gated on
  `.env.probe`, budget $3).

## Notes

- Residual risks, accepted and documented:
  - AC-9: the model claims a save that did not happen. Visible on the card.
  - AC-19: a bystander says "tak". The same as 014.
  - Realtime access, Polish quality and cached-audio pricing are unverified until T001.
- Open for later (not v1): full duplex after device echo measurements; Microsoft `realtime-flash-1` as a cheaper model;
  a team daily realtime budget if T019 shows the need.
