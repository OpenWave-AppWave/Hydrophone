# Hydrophone

Internal, open-source, voice-first CRM for a small sales team, installable as a PWA: people, companies, a deal
pipeline, tasks and an activity timeline, kept up to date by speaking. A voice note becomes a transcript, AI proposes
CRM changes and a member confirms them. Part of the Ocean suite (`../AGENTS.md`): the UI follows
`../design-system/DESIGN.md`. Accounts (copied from MailOcean): sign-in, invites, password reset by email, temporary
passwords, deactivation, audit log, system SMTP.

## Stack

TypeScript on Node 24 (image: Node 26), pnpm 12. Next.js 16.5 App Router (standalone output). PostgreSQL 18 via
Drizzle ORM 0.45; background jobs on pg-boss 12 (`src/worker`, same image). better-auth 1.7.32 (core only), next-intl 4
(pl/en, no URL prefixes), Tailwind 4 + shadcn/ui (Radix), next-themes. Vitest 5, Playwright 1.66 + axe. Hand-written
service worker (`public/sw.js`). One Docker image; production on Coolify.

## Commands

| Purpose | Command |
|---|---|
| Install | `pnpm install --frozen-lockfile` |
| Local stack (db, web, worker, relay, GreenMail, fake AI) | `docker compose up --build -d --wait` (web on 3003, Postgres on 5435, GreenMail IMAPS on 3995, fake AI on 3006, live voice relay on 3008; needs `COMPOSE_FILE=compose.yaml:compose.dev.yaml` in `.env`) |
| Dev on the host | `docker compose up -d db && pnpm db:migrate`, then `pnpm dev` (port 3003) and `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` (worker, cli, migrate and relay bundles in `dist/`; the relay runs as `node relay.mjs`) |
| Lint / types | `pnpm lint`, `pnpm typecheck` |
| Unit tests | `pnpm test` |
| Data-layer tests | `pnpm test:db` (needs the compose db; makes its own database `hydrophone_test`) |
| Smoke / e2e | `pnpm test:smoke`, `pnpm test:e2e` (need the local stack; `BASE_URL` for another target) |
| New migration | edit `src/db/schema.ts`, then `pnpm db:generate`; custom SQL: `pnpm db:generate --custom --name <name>`; one that drops a table or column needs a yes and its name in `MAY_DROP` (`src/db/journal.test.ts`) |
| Create a member | `docker compose exec web node cli.mjs create-member --email <email> --name <name>` |

## Layout

- `src/app`: routes. `(app)/` is the signed-in area (home agenda, `tasks`, `deals`, `people`, `companies`, `settings` (custom fields, pipelines), `integrations`, `team`, `account`); `sign-in`,
  `forgot-password`, `reset-password/[token]`, `invite/[token]`, `new-password`, `offline` are public or semi-public.
  `manifest.ts` is the web app manifest. Server Actions live next to their page in `actions.ts`.
- `src/lib`: shared server code. Accounts: `auth.ts`, `session.ts`, `team.ts`, `passwords.ts`, `tokens.ts`,
  `rate-limit.ts`, `api-auth.ts`; system mail: `system-mail.ts`, `system-mail-html.ts`, `mail-connection.ts`,
  `net-guard.ts`; secrets: `secrets.ts`.
- `src/lib/custom-fields.ts`: custom field definitions (`custom_field`) and values (`custom` jsonb on person, company,
  deal, task, keyed by field id): runtime schema from the active fields, save merge that keeps archived values,
  archive/restore/purge. Forms render `components/custom-fields.tsx`, detail pages `components/custom-values.tsx`.
- `src/lib/pipelines.ts`: deal pipelines and their stages (`pipeline`, `pipeline_stage`; kind open/won/lost decides
  closing): reads for the board, forms and extraction, and Settings → Pipelines changes (stage deletion and pipeline
  archiving move the deals with history; stages that history names are archived, never deleted). `deals.ts` share-locks
  the target stage on every deal write.
- `src/lib/views`: saved views of the People, Companies, Deals and Tasks lists (009): field catalog (`fields.ts`, the
  built-in whitelist plus active custom fields), configuration checks and URL form (`config.ts`), the compiler
  (`compile.ts`, the only path from a view key to SQL: keys looked up in the catalog, every value bound), stored views
  and defaults (`store.ts`) and per-page resolution (`resolve.ts`). Pages render `components/views/*`.
- `src/lib/push`: Web Push task reminders (010). `crypto.ts`: VAPID (ES256) and aes128gcm payload encryption on
  `node:crypto`, pinned by the RFC 8291 test vector (no `web-push`: MPL-2.0). `send.ts`: endpoint allowlist, devices
  (one per browser and session), the VAPID key (`app_setting` `web_push`, generated on first use), transport and
  lock-screen text. The one-minute timed sweep and the morning summary push live in `task-reminders.ts`; the browser
  side is `components/push-device.ts` and `push-sync.tsx`.
- `src/lib/extraction`: proposed CRM changes from a voice note's transcript (context, prompt, normalise, the `extract`
  job in `run.ts`, confirm/Undo/Dismiss in `apply.ts`); the LLM call is `src/lib/ai/chat.ts`.
- `src/lib/live`: live voice (011): the minutes setting, daily usage and the ZDR gate (`settings.ts`), the mint of an
  ElevenLabs token or a relay ticket (`mint.ts`), the in-memory session state with keyed incremental proposals
  (`sessions.ts`, `keys.ts`, `prompt.ts`, `schema.ts`), intents (`intent.ts`) and the named read-only questions
  (`queries.ts`). Routes under `src/app/api/voice/live`. Browser side: `components/recorder/live.ts` (worklet
  `public/audio-worklet.js`, the two transports) and `live-panel.tsx`.
- `src/lib/insights`: sales conversation insights (012): the analysis of a deal or person (a note of kind `analysis`
  with its output in `insight` and next steps as `create_task` proposals confirmed through `extraction/apply.ts`):
  sources and the one-minute sweep (`sources.ts`), prompt, citation grounding (`ground.ts`), the `insight` job
  (`run.ts`), the page view (`read.ts`) and speaker labels of recorded conversations (`labels.ts`). Recordings upload
  to `src/app/api/recordings` (streamed, notice version required) and are diarized in the `transcribe-conversation`
  queue; the browser side is `components/recorder/conversation-*.tsx`, `notice-dialog.tsx`, `upload-recording.tsx`.
- `src/lib/crm-read.ts`: the CRM read queries for callers that are not pages (search, record facts, lists, timeline,
  stored analysis): plain data with ids. The assistant's read tools add refs and cards on top.
- `src/lib/received.ts`: entries a connected app sent (017; note kinds `email` and `ad_lead`, facts in `note.received`),
  on the person and on the deal they came with. `external_ref` links records to another app's; a trigger turns the link
  of a deleted person, deal or note into a marker. Rendered by `components/received-entry.tsx`.
- `src/lib/ocean`: the shared Ocean Connect library (017), copied byte for byte from ADTsunami, never edited here.
  `src/lib/connect`: API keys (`keys.ts`) and what already arrived (`inbox.ts`). `src/lib/api`: the routes of `/api/v1`
  (`routes.ts`), their shapes and queries (`read.ts`) and writes (`write.ts`, only through the app's own functions, with
  the version compared under the row lock). `routes.test.ts` lists every field a key without `pii:read` sees and every
  function these folders may import.
- Connections with MailOcean and ADTsunami (017): `src/lib/connect/connections.ts` (codes, pairing from either side,
  secrets, disconnecting), `events.ts` (the routes under `/api/v1/connections`, which prove each request themselves) and
  `peer.ts` (how the other apps are reached). `receive.ts`: what `record.send` does, inside `receive` of `inbox.ts`, which
  applies an event once by its id alone (K29). What goes back is written by triggers (migration 0033), whatever part of
  the app changed a deal or deleted a record, and sent by the worker every minute (`outbox.ts`); `erased.ts`: a person
  or recording deleted in the other app waits in "To confirm". `recordings.ts`: a received recording is a note of kind
  `recording`; the worker fetches its file as `<note id>.part`, checks size, SHA-256 and type (`sniffMedia`), and reports
  `recording.status`. Its words reach AI analyses only once `received.aiAllowedAt` is set. `OCEAN_TEST_HOSTS` and `OCEAN_TEST_BASE_URL` belong in `compose.dev.yaml`
  only: with them the server refuses to start on an https address. The other app of the specs is `e2e/fake-ai/ocean.mjs`.
- `src/lib/api/mcp.ts`: the MCP server at `/api/mcp` for AI clients (017). Every field the REST API marks `piiField` must
  be wrapped in `pii()`, `text()` or `company()`; a text is masked for the people around the record it was written about
  (`people.ts`), never the screen that shows it. Tokens and their deletion: `src/lib/connect/tokens.ts` and the trigger
  `pii_token_erase`. `mcp.db.test.ts` calls every tool and looks for personal values; a new tool must be added there.
- What a password check allows is written under a lock on the member's row and only if the password and the session are
  still the ones that were checked (`confirmSignIn`, `stillTheirs` in `team.ts`). Lock order everywhere: member, grants,
  keys, proposals by id; a record before its proposals.
- `src/lib/oauth.ts` (better-auth's OAuth library: three known clients, the list of open `/api/auth` routes, everything else
  is 404) and `oauth-grants.ts` (whose token it is, ending a sign-in, daily cleanup): assistants that sign in, only for
  `/api/mcp`. Kept the same as in ADTsunami: shared changes go there first. `better-auth`, `@better-auth/mcp` and
  `@better-auth/cimd` always have the same exact version; `src/db/oauth-schema.ts` follows their schema. A new browser
  call to `/api/auth` goes into `SIGN_IN_ROUTES`. `OAUTH_TEST_URL` belongs in `compose.dev.yaml` only.
- `src/lib/api/mcp-propose.ts` and `src/lib/connect/proposals.ts`: what AI clients propose (`ocean_proposal`), confirmed on
  `/confirm` through `applyOne` (`extraction/apply.ts`). A propose tool never sees what a token stands for and no refusal
  may depend on it (K24); problems with values are shown to the member only.
- `src/lib/assistant`: the voice assistant (014), shared with 015: the tool allow-list (`tools.ts`, `define.ts`,
  `reads.ts`, `briefs.ts`, `nav.ts`, `changes.ts`, refs in `refs.ts`), the pending change and its confirmation
  (`confirm.ts`, the only writer), the in-memory conversation store (`conversations.ts`; shortcut: single web container,
  like 011), the turn events (`events.ts`), matchers (`match.ts`), the cascaded loop (`loop.ts`). 015 calls `callTool`,
  never `runTool`. Routes under `src/app/api/assistant`; browser side `components/assistant/*`, `voice-dock.tsx`,
  `mic-lock.ts`.
- The realtime engine (015, "Fast" in Integrations, `engine` in the `assistant` setting): a voice conversation whose
  gate passes (`realtime-gate.ts`: key, model listed, Azure endpoint ZDR-listed, Scribe relay gate, minutes) runs on
  OpenRouter Realtime `openai/gpt-realtime-2.1` pinned to Azure, next to Scribe on the same 24 kHz audio. Constants,
  rules, read-back match and the op schemas in `realtime.ts` (pure, the relay imports it). The relay reaches 014's
  store and tools only through the signed internal route `POST /api/assistant/[id]/relay` (`relay-ops.ts`; HMAC with a
  key derived from the first `ENCRYPTION_KEYS` entry, `relay-auth.ts`; public in `src/proxy.ts`, refused through the
  proxy). Any failure falls back to the cascaded engine in the same conversation; typed conversations are always
  cascaded.
- `src/relay`: the live voice relay (path b), its own process and compose service `relay`: browser WebSockets on
  `/live` (ticket in the first frame, exact Origin check, frame and rate limits) to OpenRouter Realtime with the stored
  key. `protocol.ts` (live protocol v1) is shared with the browser. 015: `assistant.ts` (the realtime engine of a
  session: second upstream, turns, held function calls, half-duplex, fallback, the in-process breaker and capacity
  counters), `realtime.ts` (URL, `session.update`, upstream event schemas, the cancelled-call rule, prices) and
  `web.ts` (the signed client of web's internal route at `ASSISTANT_INTERNAL_URL`, default `http://web:3000`).
- `src/lib/lead-company.ts`: a company made or linked at a person or deal without one (018): what the form starts with,
  companies it may be already, and `linkCompany`, which locks deals before the person and writes through `setCompany`
  (`inline-edit.ts`). Pages render `components/create-company.tsx`. `src/lib/domains.ts`: free mail and shared sites.
- `src/lib/logo`: company logos (018), table `company_logo`. `store.ts`: which are due (one query, asked by the worker every
  minute and when a website is saved), what is shown (`logoHash`) and a member's own; `fetch.ts`: the bounded reader of a
  company's website, in the worker only; `page.ts` and `image.ts`: what a page names and what bytes are. Shown by
  `components/company-logo.tsx` from `/api/companies/[id]/logo`, only ever in an `<img>`.
- `src/lib/registry`: company facts from public registers by NIP (013): `clients.ts` (fixed hosts, VAT list and KRS),
  `gus.ts` (GUS REGON BIR SOAP, optional key), `lookup.ts` (the chain, merge precedence, the VAT list's daily cap in
  `registry_quota`, the sealed token the company form saves with). Facts are written straight into `company` columns.
- `src/lib/research`: the web part of company research (013): settings (GUS key, web research switch), prompts, the
  `company-research` job (`run.ts`: web search on the company's domain, then a tool-less summary) and
  start/confirm/dismiss of the proposal (`apply.ts`, table `company_research`).
- `src/lib/inline-edit.ts`: inline editing (016): `UNITS`, the catalog of field units per record type, is the only path
  from a field name to columns (plus active custom fields as `cf:<id>`); `saveField` locks the row, compares the unit
  with the loaded value (per-field conflict), parses with the Edit form's schema, writes through the `update*` functions
  and records `voice_change` rows with source `inline`; `undoField` opens the sealed single-use token. Actions in
  `src/app/(app)/inline/actions.ts`; canonical form strings from `formValues` (`extraction/context.ts`). Browser side:
  `components/inline-field.tsx` (app-agnostic, save/Undo through props), `crm-field.tsx` (binds the actions and record
  pickers), `inline-details.tsx` (record pages' details and `inlineKit` for list cells), history lines in
  `change-entries.tsx` (values by `lib/field-text.ts`).
- `src/worker`: the pg-boss worker (heartbeat for the container healthcheck).
- `src/components`: app components; `src/components/ui`: shadcn components adapted to DESIGN.md (copied from
  `../design-system/components`).
- `public/sw.js`: the service worker; `public/icon-*.png`: install icons.
- `messages/{pl,en}.json`: every UI string; both files keep the same keys.
- Tests: `src/**/*.test.ts` (unit), `src/**/*.db.test.ts` (Postgres), `e2e/*.spec.ts` (Playwright, helpers in
  `e2e/fixtures.ts`, `e2e/mail.ts`).

## Conventions

- Every Server Action and signed-in page starts with `requireMember()` from `src/lib/session.ts`; the proxy
  (`src/proxy.ts`) is only an optimistic cookie check. New public routes go into its `PUBLIC_PATHS`. Route handlers
  use `memberForRequest` / `memberForRead` (`src/lib/api-auth.ts`).
- Validate action input with zod at the boundary. Actions return `{ ok: true, ... } | { ok: false, error: <code> }`
  (or a state with `error`); codes are translated via `errors.<code>` in the messages files.
- Member, invite and password changes go only through `src/lib/team.ts`: one transaction per change, session
  revocation and an `account_event` row inside it. `account_event` is append-only (DB trigger); a new event type needs
  a migration of its CHECK constraint. A new password or a deactivation ends every session, open invite and pairing code
  of the member (also the session that asked: the action calls `signInAgain`); integrations they saved stay and are named
  in `integrations_to_check`.
- A temporary password works for 72 hours (`TEMPORARY_HOURS`) and ends when whoever set it loses access or changes their
  password. Setting one and reactivating a member take the actor's own password (`withOwnPassword` in the team actions).
- Everything in `team.ts` and `system-mail.ts` that ends or gives access, or changes the mail server, takes `lockAccess`
  first in its transaction (shared for new invites and reset links): these steps reach other members' rows.
- The relay has no cookie: its route asks `stillSignedIn` for the conversation's `sessionId` on every call.
- What lets somebody in or out, or outlives a session (an invite, a deactivation, an API key, a connected app, the mail
  server, a provider key) takes the member's own password: `withOwnPassword` (`src/lib/own-password.ts`), whose `allowed`
  is asked again in the transaction. Removing one does not.
- A write that comes after a wait takes `allowed` and gets `sameSession(user, session)`; its test is
  `signed-out.db.test.ts`.
- An action that waits on the network before it saves a secret passes `SignedIn` (member and session) and asks
  `stillSignedIn` again inside the transaction that saves.
- Sign-in goes through better-auth's HTTP endpoint (`authClient.signIn.email`): server-side `auth.api` calls skip the
  rate limiter. Other better-auth endpoints are disabled (`disabledPaths`) or answered 404 by `signInGuard`
  (`src/lib/sign-in-guard.ts`), which counts failed sign-ins per address (10 per visitor, 30 per IPv6 /48, 300 in total,
  15 min); a browser that signed in before has a cookie (`known-device.ts`) and 10 tries of its own. There is no public
  sign-up: the first member comes from the CLI, the rest by invite.
- `rate-limit.ts`, `known-device.ts`, `sign-in-guard.ts`, `own-password.ts`, `ocean/pii.ts`, `limit-requests.cjs` and `each-alone.ts` are the same as in ADTsunami. A rate-limit
  key a stranger can choose goes into `PUBLIC_KINDS`; text a stranger typed is the last part of a key.
- Paid calls a member can start over and over count through `mayStartPaid` (`src/lib/paid.ts`); transcription time is
  counted in `transcribed_time` from the provider's answer; uploads reserve their place with `reserveRoom`
  (`src/lib/upload-room.ts`). A new worker job goes through `safely` (`src/worker/safely.ts`): pg-boss stores errors whole.
- Loops over members or items in the worker run through `eachAlone`: one that fails is logged by code, the rest go on.
- Password reset by email goes only through `team.ts` (`requestPasswordReset`, `resetPassword`); the public action
  does the lookup and the mail in `after()` so answers do not reveal members. System mail goes only through
  `sendSystemMail`. The server is used only while an active member answers for it: `distrustMailServerOf` (`team.ts`)
  stops it when that member loses access or changes their password, `confirmSmtp` starts it again; saving and confirming
  take the member's own password (`provePassword`). Public actions rate-limit by `clientIp` (rightmost X-Forwarded-For, IPv6 per /64).
- New passwords always pass `validateNewPassword` (12–128 chars, breach check that fails open).
- Links that leave the app (invites, reset links) are built from `BETTER_AUTH_URL`, never from the Host header.
- Stored secrets (system SMTP password; speech and AI provider keys) go through `encryptSecret`/`decryptSecret` with an
  AAD naming row and field (`app_setting:system_smtp:password`). Read queries never select secret columns.
- Every outbound connection to a user-supplied host goes through `resolvePublicHost` (`net-guard.ts`).
- Server Actions that wait on the network are listed in `LONG_ACTIONS` (`src/app/api/run/registry.ts`) and called from
  the browser with `runLong("<name>", …)`: Next.js runs Server Actions one at a time per tab.
- A CRM change is made by an `Actor` (`src/lib/origin.ts`): a member's id, or an origin (API key, connected app, AI
  client) with the confirming member if there is one. History shows the origin; a key's creator is never the author.
- Single-field saves go through `saveFieldAction` (`src/app/(app)/inline/actions.ts`); a new inline-editable field is
  an entry in `UNITS` (`src/lib/inline-edit.ts`), never a new action. The task page is a read view; its form is
  `/tasks/[id]/edit`.
- A query that picks notes for a language model uses `AI_NOTE_KINDS` (`src/db/schema.ts`), never "all but some kinds":
  received entries are written by strangers and never reach a model.
- AI-proposed CRM changes are never written without the member confirming a preview; the note and transcript are saved
  at once.
- Registry hosts (MF VAT list, KRS, GUS) are fixed constants; test overrides (`VAT_API_URL`, `KRS_API_URL`,
  `GUS_API_URL`) only all together and only on the `AI_TEST_HOST` compose service. Member input reaches them only as a
  checksum-valid NIP, a KRS or a REGON number.
- Web research (OpenRouter's `openrouter:web_search`) leaves zero data retention (the search goes to Exa): it is off
  by default, switched in Integrations, sends only the website domain (and a KRS-registered company's name), and every
  result it produces says so and waits for a member's confirm.
- The service worker never caches member data: pages, `/api` and auth always go to the network; only `/offline` and
  content-hashed `/_next/static` files are cached. Bump `VERSION` in `public/sw.js` when its caching changes.
- A second press after a success must do no harm. Lists whose rows leave when their button is pressed stand in
  `SteadyList` (`src/components/steady-list.tsx`, as in MailOcean). What cannot be undone asks first. Buttons that take each
  other's place, and the red button of `ConfirmEnd`, ask `isSecondPress` (`src/lib/second-press.ts`). An answered
  proposal keeps its place without buttons (`ConfirmList`). The server refuses a paid job while the same one waits or
  runs (`requestAnalysis`). A guard may only hold back a second press on the same spot (or Enter twice), never a
  recording's Stop for any other reason: when a test presses elsewhere and nothing happens, the guard is wrong.
- UI: tokens and glass utilities (`glass-panel`, `glass-dense`, `glass-float`) from `src/app/globals.css`, which
  mirrors `../design-system/css/globals.css`. Dense data sits on `glass-dense`. No hard-coded strings. Top-level pages
  use `PageHeader` and `EmptyState`; action feedback goes through toasts or `FormMessage`. Touch targets ≥44 px below
  `md` (voice controls are used on phones).

## Git workflow

- Never push to `main`. Every change goes through a pull request from a branch started at an up-to-date `main`.
- Branch name: `<type>/<short-description>`, lowercase with hyphens. Types: feat, fix, docs, test, ci, build, chore,
  refactor, perf.
- PR title follows Conventional Commits: `<type>(<scope>): <description>` with the same types, scope optional;
  `pr-title.yml` checks it. Pull requests are squash-merged, so the title becomes the commit message on `main`; commit
  messages inside a branch are not checked.
- Mark a breaking change with `!` in the PR title: `feat(voice)!: ...`. A change is breaking when an operator must act on
  upgrade: a new required environment variable, a renamed variable, a manual migration.
- One logical change per PR. Update `README.md`, `README.pl.md` and `.env.example` in the same PR.
- Never edit `CHANGELOG.md` or the `version` in `package.json` by hand: release automation owns them.
- Never commit secrets, real customer data, or files listed in `.gitignore`.

## Testing

- After every change: `pnpm lint && pnpm typecheck && pnpm test`, plus `pnpm test:db` when `src/lib/team.ts`,
  `src/lib/system-mail.ts` or the schema changes, plus smoke.
- E2E seeds members through the CLI (`createMember` in `e2e/fixtures.ts`). Each browser context gets its own
  `X-Forwarded-For`, because locally there is no proxy and the sign-in limit (3 per 10 s) would otherwise be shared.
- Mail e2e runs against GreenMail from `compose.dev.yaml` (login `jan` / `greenmail-pass-123`, host `greenmail`,
  SMTPS 3465; IMAPS on host port 3995, account = recipient address, password = address).
  `INSECURE_MAIL_TEST_HOSTS=greenmail` lets only that host skip address, port and certificate checks.
- Next.js renders an empty `role="alert"` route announcer: scope alert queries to the form (`formAlert` helper).

## Security

- Secrets only in gitignored `.env` (app) and `.env.deploy` (Coolify API); names in `.env.example`. Never commit,
  print or log them. `.env.deploy` values contain `|`: read them with `sed`, never `source` the file.
- Drizzle error messages embed every query parameter: wrap data calls that bind personal data in `withoutQueryValues`
  (`src/lib/db.ts`), and never log raw database errors.
- New dependencies: `pnpm audit` first, direct runtime deps MIT/MIT-0/Apache/BSD/0BSD/ISC only, versions older than
  24 h (enforced by `minimumReleaseAge`). Build scripts must be allowed explicitly in `pnpm-workspace.yaml`.
- `.aqua/`, `.claude/`, `.specify/`, `specs/`, `CLAUDE.md`, `docs/aqua.md` and security notes stay local (gitignored):
  the repository is public.

## Gotchas

- Local ports are 3003 (web), 5435 (Postgres), 3995 (GreenMail IMAPS), 3006 (fake AI) and 3008 (live voice relay; 3007
  is the owner's demo), so the stack runs next to MailOcean and ADTsunami. A second Hydrophone stack (another worktree)
  sets `COMPOSE_PROJECT_NAME`, publishes other ports through a gitignored `compose.local.yaml` (added to `COMPOSE_FILE`)
  and runs e2e with `BASE_URL`, `FAKE_AI_URL` and `IMAPS_PORT`.
- Live voice test hooks (compose.dev.yaml): `ELEVENLABS_REALTIME_URL` (the fake ElevenLabs realtime socket, accepted
  only with `AI_TEST_HOST` and a loopback host) and `LIVE_RELAY_URL` (the relay as the browser reaches it, default
  `wss://<BETTER_AUTH_URL host>/live`). Both also widen `connect-src` exactly (`src/proxy.ts`). The fake's realtime
  scripts are chosen with `POST http://localhost:3006/__live`.
- Realtime assistant (015): the relay calls web at `ASSISTANT_INTERNAL_URL` (compose.yaml defaults it to
  `http://web:3000`); never point it at the public URL (requests through the proxy are refused, the conversation falls
  back with `internal_error`). The breaker (3 counted failures in 15 min → 30 min standard) and the 8-conversation
  cap live in the relay process and reset on restart; compose.dev.yaml shortens the breaker to 20 s
  (`REALTIME_BREAKER_OPEN_MS`) for e2e. Rotating the first `ENCRYPTION_KEYS` key needs web and relay restarted
  together. The fake model plays `rtScript` turns from `/__live` (e2e/fake-ai/server.mjs).
- Live session state (keys, aliases, the final transcript before upload) lives in the web process's memory, like
  `rate-limit.ts`: correct for the single web container; a restart only sends notes through the 005/006 path.
- `ENCRYPTION_KEYS` must be set (compose fails fast without it); losing the key makes stored secrets unreadable.
- Server Components cannot refresh cookies; `AccountMenu` calls `authClient.getSession()` once per load so the 7-day
  session renews.
- The service worker registers in production builds only; test it on the compose stack, not `pnpm dev`. Microphone
  and install need HTTPS (or `localhost`).
- GreenMail disables authentication when `-Dgreenmail.auth.disabled` is present at all, even `=false`.
- The dev machine is shared with MailOcean and ADTsunami, whose Playwright, vitest and compose stacks run at the same
  time: never kill processes by name or pattern (`pkill`, `killall`, `pgrep | xargs kill`), stop only PIDs you started
  or this project's compose stack, never `docker system prune` or restart Docker. Prune images only with
  `docker image prune -f --filter label=com.docker.compose.project=hydrophone`.

---

# Ponytail, lazy senior dev mode

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

## Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

## The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: `shortcut: <the limit>, <when to upgrade>`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

<!-- Ponytail rules: https://github.com/DietrichGebert/ponytail (MIT), AGENTS.md at 14f133a -->

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
