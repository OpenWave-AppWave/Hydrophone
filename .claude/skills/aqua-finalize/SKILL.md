---
name: aqua-finalize
description: >
  AQUA stage 7: write the project's durable instructions and docs from what
  was actually decided and built: CLAUDE.md, AGENTS.md, README and the
  workflow notes. Use at the end of an AQUA setup or feature batch, and
  whenever conventions, commands, agents or architecture changed.
---

# AQUA stage 7: finalize

First read `../aqua/references/protocol.md` (relative to this skill's
directory), then `.aqua/state.json`. Then read the repo itself: the code, the
constitution in `.specify/memory/constitution.md`, the specs, `DESIGN.md`,
the agents in `.claude/agents/`. Write from what is there, not from what was
planned. Verify every command by running it before you write it down.

If a file below already exists, update it in place and keep what the user
wrote by hand.

## CLAUDE.md

Short and specific. It is loaded every session, so every line must change how
an agent works in this repo. Aim for under 100 lines.

- what the project is and who it is for, in two or three sentences
- the stack with versions
- commands: install, dev, build, lint, typecheck, unit, smoke, e2e, exactly
  as in `commands`
- the layout: where source, tests, specs and migrations live
- the workflow: features go through `aqua-feature`. Small change, lean path.
  Large feature, full Spec Kit. Ponytail always on. Security gate before
  close. Unit and smoke after every feature, full e2e every third large
  feature or when the queue ends.
- conventions that were actually adopted and are not obvious from the code
- which agents exist and when to use each
- which skills to use for what in this project
- hard rules: where secrets live, what must never be committed, what needs
  the user's go-ahead (push, deploy, tracker writes, new dependencies if the
  user said so)
- known gotchas found during the build

Leave out anything a linter enforces, anything the code states plainly, and
generic advice.

## AGENTS.md

The same facts for agents other than Claude Code, in the cross-tool
`AGENTS.md` convention: project overview, setup and commands, code style,
testing instructions, security considerations, the workflow. Keep one source
of truth: write the shared content in `AGENTS.md` and have `CLAUDE.md` import
it with `@AGENTS.md`, followed by the Claude-specific parts (agents, skills,
slash commands). Ask the user once if they would rather keep two separate
files.

## README.md

For humans: what it does and for whom, its main features, how to run it
locally (with and without Docker as applicable), how to test, how to deploy,
the environment variables by name with a one-line meaning each, and the
licence. Write it in English. When `state.language` is not English, add
`README.<language>.md` with the same content in that language and link the
two from the top of each.

## docs/aqua.md

Local and gitignored, like the state file. A record of the decisions: the
goal and problem, the final stack with the reason for each layer, the
deployment setup, the toolkit and why each item is there, the agent team, the
tracker mapping, and the feature history with spec links. Generated from
`decisions` and `features.history` in the state file.

## Check

1. Run every command written into the docs and confirm it works.
2. Confirm no secret, token, private URL or infrastructure detail (server
   address, resource id, dev machine) appears in the committed files.
3. Confirm the files agree with each other and with the state file.
4. Set `stages.finalize` to `done` and commit.

Tell the user what was written and what they should read through themselves:
the hard rules and the go-ahead list in CLAUDE.md.
