<!--
Sync Impact Report
- Version: 1.0.0 (initial ratification)
- Principles: I. Smallest Complete Change, II. Security Is Part of the Work, III. Tested Before Done,
  IV. The Member Confirms What AI Proposes, V. Voice Data Is Personal Data, VI. Design System for UI
- Sections: Technical Constraints, Development Workflow, Governance
- Templates: plan/spec/tasks templates read this file at runtime; no edits required
- Deferred: none
-->
# Hydrophone Constitution

## Core Principles

### I. Smallest Complete Change
Every change solves the whole task with the least new code, following the Ponytail rules in `AGENTS.md`.
Reuse what the codebase, the standard library, the platform or an installed dependency already provides
before writing anything new. No speculative options, abstractions or "for later" code. Never cut
validation at trust boundaries, error handling that prevents data loss, security or accessibility.

### II. Security Is Part of the Work
Hydrophone holds the team's customer relationships and the keys to paid speech and AI providers, so
security is designed in, not added later. Provider API keys and the system SMTP password are encrypted at
rest and never logged or returned to the client. Every external input (form fields, uploaded audio,
transcripts, model output, provider responses) is untrusted and validated; model output is parsed against
a schema before anything reads it. Secrets live only in environment variables, gitignored env files or the
encrypted panel settings, never in commits, specs, logs or the AQUA state file. Large features pass the
security gate (differential review, Semgrep, security review, dependency audit) and close no high or
critical finding unresolved.

### III. Tested Before Done
A feature is done only when lint, typecheck, the unit suite and the smoke tests pass. Branching business
rules, parsers, model-output handling, money values, permissions and anything that was a bug ship with a
test. Large features add e2e specs for their user-facing behaviour; the full e2e suite runs after every
third large feature, when the feature queue empties, and before any production deploy. Tests never call
the live speech or AI providers; they use recorded or faked responses. Tests are never deleted, skipped or
weakened to get a green run.

### IV. The Member Confirms What AI Proposes
Transcription and AI extraction are suggestions. A voice note and its transcript are saved at once, but no
change to people, companies, deals or tasks is written until a member has seen a preview of it and
confirmed it. Confirmed changes are recorded with who confirmed them and the values before and after.
Retries of background jobs never duplicate a write. Providers and models are swappable per function (LLM,
speech-to-text, text-to-speech) behind one interface, and a provider failure leaves the note intact and
retryable, never half-applied.

### V. Voice Data Is Personal Data
Recordings and transcripts describe real customers. Audio is kept only as long as the instance's retention
setting allows (default 30 days, "keep forever" possible) and deleting it removes the file. Audio and text
go only to the providers the team configured. The service worker and the offline queue never keep CRM data
on the device; recordings waiting offline are the only exception and leave the device once uploaded.

### VI. Design System for UI
User interface work follows the Ocean design system (`../design-system/DESIGN.md`), shared with the other
Ocean apps. Features do not invent new tokens or components; a needed one is added to `../design-system/`
first. Voice controls are designed for phones first (touch targets, one-hand use, clear recording state).
UI features are reviewed against web interface guidelines and WCAG 2.1 AA before they close.

## Technical Constraints

- TypeScript throughout. Next.js (App Router) for UI and HTTP; slow or retryable work (transcription,
  extraction, reminders) runs in the pg-boss worker (`src/worker`, same Docker image).
- PostgreSQL is the only datastore, through Drizzle ORM; recordings live on a Docker volume.
- The account system (members, invites, password reset, system mail) changes only through
  `src/lib/team.ts` and `src/lib/system-mail.ts`.
- Commands for install, dev, build, lint, typecheck, unit, smoke and e2e are defined in
  `.aqua/state.json` and `package.json`; nothing else is the source of truth for how to run things.
- Dependencies: direct runtime dependencies use permissive licences only (MIT, MIT-0, Apache-2.0, BSD,
  0BSD, ISC); dev-only tools and transitive dependencies of the framework may use other open licences and
  are listed when first added. pnpm installs only versions published at least 24 hours ago; every new
  dependency passes `pnpm audit` before it is added, and an accepted advisory is recorded with its reason.

## Development Workflow

- Small changes (bug fixes, contained tweaks) follow the lean path: smallest change, security check on
  the diff, lint, unit and smoke tests.
- Large changes (new capability, data model or API change, anything touching auth, credentials, provider
  calls, recordings or personal data) go through research, user questions, the full Spec Kit flow
  (specify, clarify, checklist, plan, tasks, analyze), implementation, the security gate, review and tests.
- Actions outside the machine (pushing, deploying, creating remote resources) require the maintainer's
  go-ahead unless a standing permission is recorded in `.aqua/state.json`.

## Governance

This constitution supersedes other practices in this repository. Amendments are made through
`/speckit-constitution`, recorded with a version bump (MAJOR for removed or redefined principles, MINOR
for added principles or sections, PATCH for wording) and reflected in dependent templates. Every plan and
review checks compliance with these principles; any deviation is justified in the plan's complexity
tracking.

**Version**: 1.0.0 | **Ratified**: 2026-12-17 | **Last Amended**: 2026-12-17
