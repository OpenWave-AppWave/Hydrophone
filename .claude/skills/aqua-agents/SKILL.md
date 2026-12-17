---
name: aqua-agents
description: >
  AQUA stage 5: create the project's subagents. Designs a small team of
  agents, each with one job, the skills it uses and the tools it may touch,
  and writes them to .claude/agents. Use after aqua-toolkit, or when an AQUA
  project needs an agent added, changed or removed.
---

# AQUA stage 5: agents

First read `../aqua/references/protocol.md` (relative to this skill's
directory), then `.aqua/state.json`. The agents are built from what stage 4
chose, so `toolkit` must be filled in.

## 1. Propose the team

Templates live in `templates/` in this skill's directory. Start from them and
adapt each to the project. Do not copy them unchanged.

| Template | Job | When to include |
|----------|-----|-----------------|
| `researcher.md` | Research how to build a feature well: prior art, packages, skills, pitfalls. Read-only. | always |
| `architect.md` | Turn a spec into a plan that fits the codebase, the smallest design that works. Read-only. | always |
| `implementer.md` | Write the code for a task under Ponytail rules, with tests. | always |
| `security-reviewer.md` | Run the security gate on a diff and report findings by severity. Read-only on code. | always |
| `test-runner.md` | Run unit, smoke and e2e, diagnose failures, report. | always |
| `designer.md` | Build and review UI against DESIGN.md with the design skills. | UI projects |
| `tracker-sync.md` | Keep Jira or Trello in step with specs and tasks. | tracker enabled |

Add a project-specific agent only when the project has a recurring job none
of these covers, such as database migrations, a data pipeline, an ML
evaluation loop, or release and deploy. Keep the team small. Each agent adds
handoff cost, and an agent with a vague job gets used for nothing.

For each proposed agent state: its one job, the skills it uses, its tools,
its model, and what it hands back.

## 2. Questions (minimum 3)

Ask at least 3 questions about the agents, for example:

- which of the proposed agents to create, and whether any project-specific
  one is missing
- how much autonomy the implementer has: may it commit, may it install the
  packages a plan calls for, or does it stop and report
- model per agent: a faster, cheaper model for research and test running, or
  the strongest model everywhere
- who reviews: is the security reviewer's verdict blocking, and does a human
  review before merge
- parallelism: may independent tasks of one feature run as parallel
  implementers in separate worktrees
- for UI projects, whether the designer reviews every UI change or only
  large features

## 3. Write the agents

Write each chosen agent to `.claude/agents/<name>.md` in the project, with
frontmatter `name`, `description`, `tools`, `model`. In the body, replace
every placeholder with project facts:

- the stack and the real commands from `commands` in the state file
- the skills it must use, by exact name, taken from `toolkit.skills`. Name
  only skills that are installed.
- the project's paths: source, tests, specs, `DESIGN.md`
- what it must return, in a fixed shape, so the main session can act on it

Rules for every agent:

- One job. Its description says when to use it and when not to.
- Least privilege: reviewers and researchers get no write or edit tools.
- No agent pushes, deploys, or touches a secret. Those stay with the main
  session and the user.
- Every agent that writes code follows Ponytail and the project constitution.

## 4. Verify and record

Check that each file parses (valid frontmatter, a tool list that exists) and
smoke test one agent with a small real task, for example ask the test runner
to run the unit suite. Agents written during a session may need the session
restarted before they can be called. Say so if that is the case.

Write `agents` to the state file, add the answers to `decisions`, set
`stages.agents` to `done`, commit, and tell the user the setup is complete
and `aqua-feature` is next.
