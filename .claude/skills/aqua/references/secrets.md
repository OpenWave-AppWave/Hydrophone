# Secrets and account access

AQUA asks for access to hosting and service accounts so it can do the setup
work for the user. That access is handled like production credentials.

## Order of preference

1. **CLI login the user runs themselves.** `vercel login`, `flyctl auth login`,
   `gh auth login`, `wrangler login`, `railway login`, `doctl auth init`,
   `aws configure sso`, `gcloud auth login`. The token never passes through the
   conversation. In Claude Code the user can type `! <command>` to run it in
   this session. Offer this first.
2. **A gitignored env file the user fills in.** Create the file with the
   variable names and empty values, tell the user which file to open, and wait.
3. **Pasted into the chat.** Accept it if the user chooses to, write it straight
   to the gitignored env file, and from then on refer to it only by variable
   name. Tell the user once that a pasted key stays in the conversation
   transcript, so a scoped, revocable token is the right kind to paste.

## Rules

- Before writing any secret to disk, confirm the target file is ignored:
  `git check-ignore -q <file>` must succeed. If the project has no git repo
  yet, write `.gitignore` first.
- Never print a secret back, never put one in a commit, a spec, the state
  file, a tracker issue, a log line or a command shown in the chat. Pass
  secrets to commands through the environment, not as arguments.
- Ask for the narrowest token that does the job: project or resource scoped,
  with an expiry when the provider offers one. Say which scopes you need and
  why.
- Ask only for services this project will use, as decided in the deploy
  stage. List them in one request with the variable name for each, and let
  the user skip any of them. A skipped service means you prepare the config
  and hand the user the remaining manual steps.
- Record variable names in `deploy.secretNames` and mirror them, without
  values, in a committed `.env.example`.
- Verify access with a read-only call (`whoami`, list projects) before relying
  on it. Report which accounts are connected, by service name only.
- Anything that creates billable resources, changes DNS or deploys to
  production needs the user's go-ahead at the time, unless
  `deploy.autoDeploy` is true.
