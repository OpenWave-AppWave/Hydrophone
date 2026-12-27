# Hydrophone

English | [Polski](README.pl.md)

[![CI](https://github.com/OpenWave-AppWave/Hydrophone/actions/workflows/ci.yml/badge.svg)](https://github.com/OpenWave-AppWave/Hydrophone/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/github/license/OpenWave-AppWave/Hydrophone)](LICENSE)

Hydrophone is an open-source, self-hosted, voice-first CRM for a small sales team. It installs on a phone as a web
app (PWA). After a call or a meeting you say what happened: Hydrophone transcribes it, proposes the changes to
people, companies, deals and tasks, and writes them once you confirm. A voice assistant answers questions about your
CRM out loud, opens the right page and makes changes after you say "yes".

It is part of the Ocean suite of apps and uses the shared Ocean design system (Sea Glass).

## What it does

**CRM**
- People, companies, deals and tasks, each with an activity timeline of notes, voice notes and changes.
- A lead without a company: create it on the spot, with the name and website filled in. It goes to the person and their
  open deals, and a company you already have is offered first.
- A company shows the logo from its website. Hydrophone reads it from the site and keeps it; you can upload another one
  or remove it.
- Deal pipelines on a board or a list, with several pipelines and your own stages. Won and lost stages close the
  deal; deleting a stage or archiving a pipeline moves its deals and keeps their history.
- Custom fields for people, companies, deals and tasks: text, number, money, date, single and multi select, web
  address, email, phone and checkbox. A field can be marked for AI to fill from voice notes.
- Saved views of every list: filters, columns and sorting, personal or shared with the team, and a default view.
- A home agenda for today and the week. Tasks have due dates and times, an owner and a related record.

**Reminders**
- Task reminders as push notifications on your phone and computer, at the due time or earlier, with quiet hours
  from 21:00 to 7:00. Task titles stay off the lock screen unless you turn them on.
- A morning summary at 7:00 by email or push on days with tasks due or overdue.

**Voice notes**
- Record from any page. Recordings made without a connection wait on the device and upload when it returns.
- The transcript becomes proposed changes: new people and companies, deal amounts and stages, tasks, notes and
  custom field values. You check each one, correct it and confirm. Nothing is saved before that, and a confirmed
  change can be undone.
- Live mode: the transcript and the proposals appear while you are still speaking.
- Audio is deleted after 30 days by default. Transcripts stay.
- Daily limits per person keep the bill bounded: 10 hours of transcription, 500 MB each of voice notes and of recorded
  conversations, and 100 repeated AI reads, company research runs and model tests. They come back at midnight.

**Sales insights**
- Record a conversation or upload a recording. Before the first recording, the app reminds you what to tell the
  other side. Speakers are labelled.
- An analysis of every deal and person from its notes and conversations: a summary, qualification (budget,
  authority, need, timeline, decision process and more) and next steps you can turn into tasks. Every point names
  its source, and you can play the recording from that moment.

**Company research**
- Enter a NIP: Hydrophone fills in the name, address, VAT status, REGON and main activity (PKD) from public
  registers (the VAT white list, KRS and optionally GUS REGON).
- With the website given, AI describes what the company does. This web search is off by default, and its result
  waits for your confirmation.

**Voice assistant**
- Tap **Assistant** and talk. It answers out loud and keeps listening until you thank it, tap or stay silent for
  20 seconds. You can interrupt it with a tap.
- It answers questions ("what do I have today", "how many deals are in negotiation", "tell me about Acme"), opens
  pages and filtered lists, and reads the morning brief or a brief before a meeting.
- Changes are read back and shown on a card. They are written only after "yes" or a tap on Confirm, recorded in the
  history as made by the assistant and can be undone for 30 seconds. It cannot delete anything.
- `⌘K` / `Ctrl+K` opens the same assistant for typing.
- Two modes in Integrations: **Standard** (speech to text, a language model with CRM tools, then speech sentence by
  sentence; first words after about 2–4 s) and **Fast** (one speech-to-speech model, answers in about a second, with
  a per-conversation cost cap). Fast mode falls back to Standard on any failure.
- Conversation transcripts are not stored. Only usage counters and the change history remain.

**Other Ocean apps**
- Connect with your team's MailOcean and ADTsunami: a one-time code made in one app, pasted in the other. Either side can
  test and end the connection.
- A lead sent from there becomes a person, a deal and a timeline entry at once, with the email or the form answers.
  People are matched by email; what you already know about them is never overwritten.
- Call recordings of a lead, sent from ADTsunami with their transcript and summary, play on the person's and the deal's
  timeline: files up to 1 GB, fetched in the background and never past the last free gigabyte on the disk. AI analysis
  reads such a conversation only after a member allows it.
- The app a lead came from learns by itself how its deal is doing: stage, won or lost, amount.
- When a person or a recording is deleted in one app, the other one is told. Someone deleted there waits in **To confirm**, where a
  member decides whether to delete them here too.

**API and AI assistants**
- REST API for your other tools: people, companies, deals, tasks, notes and timelines. Each key has a name, an end
  date and only the access you give it. The history names the key that made a change. Nothing can be deleted this way.
- MCP server for Claude and other AI assistants: they read the CRM with people's names and contact details replaced by
  tokens, which any member can decode in the app. They can propose changes; nothing is saved until a member confirms
  it in **To confirm**.

**Team and app**
- Sign-in with email and password, invites, password reset by email, temporary passwords, deactivation and an audit
  log. The interface is in Polish and English, with light and dark themes.
- Installs on Android, iOS and desktop. The app never stores CRM data in the browser cache.

## How it works

```mermaid
flowchart LR
    browser["Browser / PWA"] --> web["web<br/>Next.js"]
    browser -- "WebSocket /live" --> relay["relay<br/>live voice"]
    web --> db[("PostgreSQL")]
    worker["worker<br/>pg-boss jobs"] --> db
    relay -- "signed calls" --> web
    web --> apis["OpenRouter<br/>ElevenLabs<br/>VAT list, KRS, GUS"]
    worker --> apis
    relay --> apis
    worker --> notify["Email (SMTP)<br/>Web Push"]
```

- One Docker image runs three services: `web` (the app and its API), `worker` (transcription, AI proposals, insights,
  research, reminders, audio cleanup) and `relay` (live voice and the Fast assistant mode over WebSockets on `/live`).
- PostgreSQL is the only database. Audio files live on the `recordings` volume, shared by web and worker. The web
  container applies database migrations when it starts.
- Speech and AI go through OpenRouter and ElevenLabs, with your own keys and models set in Integrations. Requests to
  OpenRouter go to zero-data-retention endpoints. Anything that would leave them (web research, a live model outside
  that list) stays off until you turn it on, and the app says so where it applies.
- AI never writes to the CRM on its own. Every proposed change waits for a member's confirmation.
- API keys and the SMTP password are stored encrypted with `ENCRYPTION_KEYS`. They never reach the browser or the
  logs.

Stack: TypeScript, Next.js 16 (App Router), React 19, PostgreSQL 18 with Drizzle ORM, pg-boss, better-auth,
next-intl, Tailwind CSS 4 with shadcn/ui, a hand-written service worker. Tests use Vitest and Playwright with axe.

## Requirements

- Docker with Docker Compose v2. This is enough to run Hydrophone.
- For development on the host: Node.js 24 or newer (the image uses Node 26) and pnpm 12 (`corepack enable`).
- For voice and AI: an [OpenRouter](https://openrouter.ai) key, an [ElevenLabs](https://elevenlabs.io) key, or both.
- Optional: a GUS REGON API key for richer company data.
- Microphones and push notifications need https, so test them on a deployment (or on `localhost`).

## Run locally

The local stack runs Hydrophone with Postgres, a test mail server (GreenMail) and a fake AI server that stands in
for OpenRouter, ElevenLabs and the company registers. It is the stack the tests use. You can click through the whole
app without any real account.

1. Clone the repository and create the env file:

   ```sh
   git clone https://github.com/OpenWave-AppWave/Hydrophone.git
   cd Hydrophone
   cp .env.example .env
   ```

2. Fill in `.env`:

   ```sh
   openssl rand -hex 24                # POSTGRES_PASSWORD, then put it in DATABASE_URL in place of <POSTGRES_PASSWORD>
   openssl rand -base64 32             # BETTER_AUTH_SECRET
   echo "k1:$(openssl rand -base64 32)"   # ENCRYPTION_KEYS
   ```

   Then uncomment `COMPOSE_FILE=compose.yaml:compose.dev.yaml`.

3. Start the stack and create the first member:

   ```sh
   docker compose up --build -d --wait
   docker compose exec web node cli.mjs create-member --email you@example.org --name "Your Name"
   ```

   You are asked for the password twice. It is never passed as an argument.

4. Open http://localhost:3003 and sign in.

| Service | Address |
|---|---|
| Hydrophone | http://localhost:3003 |
| PostgreSQL | `localhost:5435` |
| GreenMail (IMAPS) | `localhost:3995` |
| Fake AI and registers | http://localhost:3006 |
| Live voice relay | `ws://localhost:3008/live` |

There is no public sign-up. Further members are invited from **Team**. To send invites and password reset links by
email, set up **Integrations → System mail (SMTP)**.

Every password reset link goes through that server, so saving it asks for your Hydrophone password, and the team gets a
mail about each change through the previous server. When the person who saved or confirmed the server loses access or
changes their password, system mail stops until an active member confirms the server in Integrations. If nobody can sign
in, create a member with `create-member` (see below), sign in as that member, and confirm or replace the server.

> [!IMPORTANT]
> With `compose.dev.yaml`, every call to OpenRouter, ElevenLabs and the registers goes to the fake server. Real keys
> do not work in this stack. Never use `compose.dev.yaml` on a server.

### Development with real keys

Run the database in Docker and the app on your machine, with the same `.env`. The app then talks to the real
providers:

```sh
docker compose up -d db
pnpm install --frozen-lockfile
pnpm db:migrate
pnpm dev                 # http://localhost:3003
pnpm dev:worker          # in a second terminal: transcription, AI, reminders
pnpm cli create-member --email you@example.org --name "Your Name"
```

## Setting up voice and AI

1. In **Integrations → Speech and AI**, save an OpenRouter key, an ElevenLabs key, or both. Each key is checked with
   a read-only request before it is saved. An ElevenLabs workspace in the EU can use the EU data residency endpoint.
2. Under **Who does what**, pick the provider and model for each job: understanding (the language model),
   transcription and the voice. **Test** sends one small real request with the saved key.
3. Set the assistant's daily limit per person and its mode (Standard or Fast). Fast needs an OpenRouter key and
   about 2 USD of credit for each conversation running at the same time.
4. Optionally save a GUS REGON key and turn on web research for company descriptions.
5. Each member turns on notifications on their own devices on the **Account** page.

## API

Create a key in **Integrations → API and MCP**; it is shown once. Every request carries it:

```sh
curl -H "Authorization: Bearer ocn_hydrophone_…" "https://crm.example.com/api/v1/deals?state=open"
```

- `GET /api/v1/openapi.json` describes every route (no key needed).
- A key without access to personal data gets answers without names, deal titles, contact details, custom fields and note text.
  Company names and task titles are always sent.
- Amounts are whole numbers in the currency's smallest unit (`amountMinor`), dates are ISO in UTC, lists continue with
  `nextCursor`.
- A long text in a timeline is cut (`textTruncated`): ask with `limit=1` to get it whole.
- `POST` needs an `Idempotency-Key` header: the same request sent again applies once, and answers `409`
  `erased_here` when what it created was deleted since. `PATCH` needs the `version` you read; `409` means the record
  changed meanwhile.
- To follow changes, ask a list with `updatedSince` set to a minute before your previous round began, and skip an `id`
  and `version` you already have. Deleted records are not listed, and a link to one
  disappears without a new `version`.
- A key can make 120 requests a minute. Deactivating a member, resetting their password by email or giving them a
  temporary one revokes their keys.

## AI assistants (MCP)

Give your assistant the address `https://<your address>/api/mcp`. Claude, Claude Code and ChatGPT open Hydrophone, where
you sign in and allow the connection. In Claude Code:

```sh
claude mcp add --transport http hydrophone https://crm.example.com/api/mcp
```

Then run `/mcp` in Claude Code and choose to sign in. Your address must be public and use https.

- You are asked every time an assistant connects. Proposing changes is off until you tick it.
- **Integrations → Connected assistants** lists them all; any member can disconnect any of them, at once. Resetting a
  member's password or deactivating them disconnects theirs.
- Other assistants use a key: create one **for an AI assistant** in **Integrations → API and MCP** and send it as
  `Authorization: Bearer ocn_hydrophone_…`.
- An assistant that may propose changes can propose a person, company, deal, task or note, or a change of a record. The
  proposal waits in **To confirm**, where a member corrects, confirms or dismisses it. The history names both. After 14
  days without an answer, or when the assistant is disconnected or its key is revoked, it expires.
- The assistant reads people, companies, deals, tasks, timelines, stored analyses and a brief before a meeting. It
  gets no custom fields, form answers or audio, and a transcript sent by another app only once a member allowed AI to read
  it.
- Names, emails, phone numbers, addresses and company numbers arrive as tokens such as `[OSOBA_7F3K2Q]`. The same value
  always has the same token. A member decodes them in **Decode tokens** on the same page; deleting a person deletes
  their tokens.
- Hiding is not complete in free text: a name of somebody the text is not linked to, or of a deleted
  person, can get through.
- Neither the sign-in nor this key opens the REST API, and an API key does not open MCP. Never give an API key to an assistant: it would
  see real data.

## Commands

| Purpose | Command |
|---|---|
| Install dependencies | `pnpm install --frozen-lockfile` |
| Dev server / worker | `pnpm dev`, `pnpm dev:worker` |
| Build | `pnpm build && pnpm build:server` |
| Lint / types | `pnpm lint`, `pnpm typecheck` |
| Unit tests | `pnpm test` |
| Database tests (local stack running) | `pnpm test:db` |
| Smoke / end-to-end tests (local stack running) | `pnpm test:smoke`, `pnpm test:e2e` |
| New migration after editing `src/db/schema.ts` | `pnpm db:generate` |
| Create a member | `docker compose exec web node cli.mjs create-member --email <email> --name <name>` |
| Send due email reminders now | `docker compose exec web node cli.mjs send-task-reminders` |
| Send due push reminders now | `docker compose exec web node cli.mjs send-push-reminders` |

End-to-end tests run against the local stack. Set `BASE_URL` to test another address. Conventions and the code
layout for contributors are in [AGENTS.md](AGENTS.md).

## Deploy

On a server, `compose.yaml` alone is the production stack: `web`, `worker` and `relay` from one image, with health
checks and the `recordings` volume. It needs an existing PostgreSQL 18 database and the environment variables below.

1. Create a PostgreSQL database and turn on regular backups. Back up the `recordings` volume too if you keep audio.
2. Set `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and `ENCRYPTION_KEYS`.
3. Deploy `compose.yaml`. Put a reverse proxy with https in front of it:
   - your domain to `web` (port 3000 in the container),
   - `https://<your-domain>/live` to `relay` (port 3008), without stripping the `/live` prefix.
4. Create the first member in the web container: `node cli.mjs create-member --email <email> --name <name>`.
5. Check `https://<your-domain>/api/health`. It returns `{"ok":true,"db":"up"}`.

**Restoring a backup:** start `worker` only after the database is restored. Before you start it, check how long recordings
are kept in **Integrations → Recordings**: an older backup may hold a shorter time, and the worker would delete the
recordings past it.

The worker checks every night for recording files without a note. If it logs `recordings-cleanup: N recordings without a
note: none deleted, check the database`, there were too many of them to be leftovers and it deleted nothing: the usual
cause is a database older than the `recordings` volume. First make sure the database is the current one, because these
files have no other copy. Only then delete by hand the files without a note: a file's name without its extension is the
note's id.

The reference deployment runs on [Coolify](https://coolify.io):
- the Docker Compose build pack with `/compose.yaml`,
- a Coolify-managed Postgres with daily backups,
- the `web` service on `https://<domain>` and the `relay` service on `https://<domain>/live` with Strip Prefixes off,
- the variables set in the app's environment, and the first member created from the web container's Terminal.

## Environment variables

| Name | Meaning |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string for web, worker and relay. |
| `BETTER_AUTH_SECRET` | Session signing secret, at least 32 random characters (web only). |
| `BETTER_AUTH_URL` | Public URL of the app. Invite and reset links, cookie security, the relay's Origin check and its default address derive from it. |
| `ENCRYPTION_KEYS` | Keys for stored secrets, as `<id>:<base64 of 32 bytes>`, comma-separated, newest first. To rotate, add a new key in front, keep the old ones and restart web and relay. |
| `LIVE_RELAY_URL` | Optional: the relay address browsers connect to. Default `wss://<BETTER_AUTH_URL host>/live`. |
| `ASSISTANT_INTERNAL_URL` | Optional, relay only: web's address on the internal network. Default `http://web:3000`. Never the public URL. |
| `POSTGRES_PASSWORD` | Local stack only: password of the bundled Postgres (hex or alphanumerics; it is embedded in `DATABASE_URL`). |
| `COMPOSE_FILE` | Local stack only: `compose.yaml:compose.dev.yaml`. Leave it out on a server. |

`compose.dev.yaml` also sets test-only variables (`AI_TEST_HOST`, `ELEVENLABS_REALTIME_URL`, `VAT_API_URL`,
`KRS_API_URL`, `GUS_API_URL`, `INSECURE_MAIL_TEST_HOSTS` and others). They point the app at the fake server and are
never set in production.

## Responsible use

Recording a conversation needs the other side to know about it, and under GDPR the voice notes and transcripts about
people are personal data. Hydrophone reminds you what to tell the other side before you record a conversation,
deletes audio after 30 days by default and deletes a person's notes and recordings together with the person. You
remain responsible for telling the people you record and for the lawful basis of what you keep.

## Project status

Hydrophone is under active development by the OpenWave-AppWave team. Versions follow Semantic Versioning; before 1.0.0 a
minor version may change behaviour. Releases are listed on the [Releases](https://github.com/OpenWave-AppWave/Hydrophone/releases) page and, from the first
release on, in `CHANGELOG.md`.

Releases are made by [release-please](https://github.com/googleapis/release-please) from the Conventional
Commit titles of merged pull requests. A release pull request collects the changes since the last version; merging it
tags the new version and writes `CHANGELOG.md`.

## Contributing

Hydrophone is open source, not open contribution: you may use, modify and fork it under the MIT license, but it is
developed by the OpenWave-AppWave team only, and pull requests from outside the team are closed without review. Report
bugs and suggest features with the [issue forms](https://github.com/OpenWave-AppWave/Hydrophone/issues/new/choose), and ask questions in
[Discussions](https://github.com/OpenWave-AppWave/Hydrophone/discussions). Details: [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Report vulnerabilities privately through [private vulnerability reporting](https://github.com/OpenWave-AppWave/Hydrophone/security/advisories/new), never in a
public issue or discussion. We confirm receipt within 5 working days. Details: [SECURITY.md](.github/SECURITY.md).

## License

[MIT](LICENSE)
