---
name: aqua
description: >
  AQUA (AI-powered Quality & Unified Application Engineering): the entry point
  and router for a staged project workflow. Use when the user says "aqua",
  wants to start a new project from an idea, asks "what's next" in an AQUA
  project, or wants to resume AQUA. Reads .aqua/state.json and runs the next
  stage: discover, deploy, init, toolkit, agents, feature loop, finalize.
argument-hint: "[status | next | <stage> | <project idea>]"
---

# AQUA

AQUA takes a project from an idea to shipped, tested, reviewed features. It is
a set of stage skills that share one state file, `.aqua/state.json`, in the
project being built. This skill only routes. The work lives in the stage skills.

Before anything else, read `references/protocol.md` in this skill's directory.
It defines how AQUA asks questions, researches, handles secrets and reports.
`references/state.md` defines the state file.

## Stages

| # | Skill | What it does | Minimum questions |
|---|-------|--------------|-------------------|
| 1 | `aqua-discover` | Goal, problem, users. Stack preferences, or research and recommendations. | as needed |
| 2 | `aqua-deploy` | Containerize or not, hosting target, access to hosting accounts. Optional by project type. | 3 |
| 3 | `aqua-init` | Final stack decision, scaffold the repo, Spec Kit and Ponytail, cold start. | as needed |
| 4 | `aqua-toolkit` | Research base packages and skills that make this project easier. | 5 |
| 5 | `aqua-agents` | Create the project's subagents, each wired to the chosen skills. | 3 |
| 6 | `aqua-feature` | The feature loop. Small change: lean path. Large change: research, questions, full Spec Kit, security gate, tests. | 3 per large feature |
| 7 | `aqua-finalize` | Write CLAUDE.md, AGENTS.md and project docs from what was actually built. | as needed |
| + | `aqua-tracker` | Optional Jira or Trello sync. Can be switched on at any point. | as needed |

Stages 1 to 5 run once, in order. Stage 6 repeats for every feature. Stage 7
runs after the first features land and again whenever conventions change.

## Routing

1. Look for `.aqua/state.json` in the current project root.
2. **No state file.** If the directory holds an existing codebase, say so and
   ask whether to adopt it (fill the state from what exists, then continue at
   the first stage that is not already satisfied) or start elsewhere. Otherwise
   start `aqua-discover`, passing along any idea given in the arguments.
3. **State file exists.** Pick by argument:
   - `status`: print each stage with its status, the feature queue, the count
     of large features since the last full e2e run, and tracker status.
   - a stage name: run that stage skill, even if it was done before (re-running
     a stage revises its decisions, it does not wipe later stages).
   - `next` or no argument: run the first stage whose status is `pending`. If
     stages 1 to 5 are done, go to `aqua-feature`.
   - anything else: treat it as a feature request and hand it to `aqua-feature`.
4. After a stage finishes, update the state file, give a two or three line
   summary of what was decided, and continue into the next stage in the same
   turn unless that stage needs input the user has not given yet.

Do not skip a stage silently. A stage that does not apply (for example stage 2
for a library) is marked `skipped` with a one-line reason.

## Rules that hold in every stage

- The user decides. Research produces recommendations with reasons, and the
  user picks. Never lock in a technology, package, host or agent on your own.
- Meet the minimum question counts above with real decisions, never filler.
- Ponytail governs all code: the smallest change that fully solves the task.
- Security is part of the work, not a later phase. See
  `references/security-stack.md`.
- Web apps get the design skills in `references/design-stack.md` by default.
- Tests follow `references/testing.md`: unit and smoke after every feature,
  the full e2e suite on a cadence.
- Never write a secret to a tracked file, a commit, a tracker or the chat.
