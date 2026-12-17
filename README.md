# Hydrophone

Voice-first CRM for a small sales team, installable as a PWA. Part of the Ocean suite (MailOcean, ADTsunami).
Say what happened after a call or meeting: Hydrophone transcribes it, proposes changes to people, companies, deals
and tasks, and writes them once you confirm.

Status: early. Accounts (sign-in, invites, password reset, team), the app shell and the PWA basics are in place.

## Run locally

Requirements: Docker, Node 24, pnpm 12.

```sh
cp .env.example .env   # fill POSTGRES_PASSWORD, DATABASE_URL, BETTER_AUTH_SECRET, ENCRYPTION_KEYS; uncomment COMPOSE_FILE
pnpm install --frozen-lockfile
docker compose up --build -d --wait
docker compose exec web node cli.mjs create-member --email you@example.com --name "Your Name"
```

Open http://localhost:3003 and sign in. More commands are in `AGENTS.md`.

## Test

```sh
pnpm lint && pnpm typecheck && pnpm test   # static checks and unit tests
pnpm test:db                               # data layer, needs the compose database
pnpm test:smoke && pnpm test:e2e           # Playwright against the local stack
```

## License

MIT
