# AQUA protocol

Shared rules for every AQUA stage skill.

## Language

Talk to the user in the language they write in. Store that language in
`state.language`. Code, commit messages, file names and generated project docs
are in English unless the user asks otherwise.

## Questions

Each stage has a minimum number of questions (see the stage skill). The minimum
exists so the user stays in control of decisions that shape the project.

- Ask with the AskUserQuestion tool when it is available: up to 4 questions per
  call, 2 to 4 concrete options each, your recommendation first and marked as
  recommended. Use more than one call when a stage needs more than 4 questions.
  If the tool is unavailable or the user dismisses it, ask the same questions
  as a numbered list in plain text and wait.
- Every question must be a decision whose answer changes what you build.
  Do not ask what you can read from the repo, the state file or an earlier
  answer. If you cannot find enough real decisions to reach the minimum, go
  one level deeper into the topic (limits, failure handling, cost, data,
  who operates it) until you can. Never pad with trivia.
- Research first, ask second. A question should show the options you found and
  the trade-off between them in one line each.
- Each question must stand on its own: name the thing you are asking about, do
  not rely on text the user may not see next to the dialog.
- Record every answer in `.aqua/state.json` under the stage that asked it.
- After the answers, state the decisions back in a few lines and proceed. Do
  not ask for a second confirmation of the same thing.

## Research

When a stage calls for research:

1. Check what is already installed or decided (state file, lockfiles, the
   skills and plugins available in this session).
2. Search the web for current information. Versions, maintenance status and
   recommendations age fast, so do not rely on memory for them. Prefer official
   docs, the project's own repository and release notes over roundup articles.
3. For each candidate (framework, package, skill, host) collect: what it is
   for, maintenance signal (last release, open issues), license, cost, known
   security advisories, and the main reason against it.
4. Present at most 3 candidates per decision, with one recommendation and why.
5. Independent research threads may run as parallel subagents. Give each a
   narrow question and ask for sources.

Third-party skills and plugins run with the agent's permissions. Before
recommending one for install, read its source (SKILL.md, hooks, scripts) and
name the repository it comes from. Do not install from mirrors or forks when
an original exists. The user approves every install.

## State

Read `.aqua/state.json` at the start of a stage and write it at the end. The
schema is in `state.md`. The file is gitignored and never contains secrets.

## What stays out of the repository

Assume every repository may become public. These stay local and are
gitignored from the first commit:

- `.aqua/` (state, decisions, history) and `docs/aqua.md`
- per-feature security notes: `specs/<id>/notes.md` and
  `specs/<id>/checklists/security.md` (accepted risks, attack paths)
- anything naming infrastructure: server addresses, hosting resource ids,
  provider accounts, details of the dev machine

Committed files (README, AGENTS.md, CLAUDE.md, specs, tests) may name the
public URL and the kind of host, nothing more. If such data is already on a
public remote, tell the user: removing it takes a history rewrite and a fresh
remote, which needs their go-ahead.

## Secrets

Read `secrets.md` before asking for or touching any credential.

## Reporting

- At the end of a stage: what was decided, what was created, what was skipped,
  what is next. A few lines.
- Report failures as failures. If the cold start, a test run or a scan fails,
  show the relevant output and stop to fix it. Never mark a stage `done` on a
  failed check.
- Actions that reach outside the machine (creating a remote repo, pushing,
  deploying, creating tracker issues, spending money on a host) need the
  user's go-ahead. A standing permission recorded in the state file
  (`git.autoPush`, `tracker.autoSync`, `deploy.autoDeploy`) counts as that
  go-ahead for the action it names and nothing wider.
