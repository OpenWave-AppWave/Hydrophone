---
name: aqua-toolkit
description: >
  AQUA stage 4: research the base packages, agent skills, plugins and MCP
  servers that will make building this specific project easier, then let the
  user choose. Covers security skills and, for UI projects, design skills.
  Use after aqua-init, or when an AQUA project needs its toolkit revisited.
---

# AQUA stage 4: toolkit

First read `../aqua/references/protocol.md`,
`../aqua/references/security-stack.md` and, for UI projects,
`../aqua/references/design-stack.md` (relative to this skill's directory),
then `.aqua/state.json`.

The goal is a short, justified toolkit. Every item must earn its place for
this project. A long list is a failure of this stage.

## 1. Research

Run these as parallel research threads where possible.

**Packages.** From the goal and the first usable version, list the
capabilities the project needs beyond the framework: validation, data access
and migrations, auth, forms, state, background jobs, payments, email, file
storage, logging, error tracking, i18n, dates, and whatever is specific to the
domain. For each capability check first whether the framework or the standard
library already covers it. Only then find up to 3 candidate packages and
compare: fit, maintenance (last release, issue backlog), license, bundle or
install size, known advisories, and how it would be replaced later.

**Skills, plugins and MCP servers.** Find what helps an agent build this
stack:

1. List what is already installed in the session and matches the stack.
2. Search for more: the `find-skills` skill (`npx skills find <query>`) if
   available, the Claude Code plugin marketplaces, the framework vendor's own
   skills or MCP server, and a web search for the stack name plus "agent
   skill".
3. Always cover: the security stack, the design stack for UI projects, a
   documentation source for the chosen framework (vendor MCP or a docs skill),
   a browser or e2e driver for web apps, and the database's tooling.
4. Read the source of each third-party candidate before proposing it. Note
   the original repository and anything it runs: hooks, scripts, network
   calls. Drop anything you could not inspect.

## 2. Present

One compact table per group (packages, skills and plugins, MCP servers):
name, what it is for in this project, source, the reason against. Mark the
recommendation in each row group. Separate "install now" from "add when the
feature that needs it arrives". Most packages belong in the second group.

## 3. Questions (minimum 5)

Ask at least 5 questions about the toolkit. Ask about what is open for this
project, for example:

- which package to use where two candidates are close (one question per
  close call that matters)
- build it on the standard library or take a dependency, for a capability
  where both are reasonable
- which of the proposed third-party skills and plugins to install, and at
  which scope (project, so the team shares them, or user)
- security depth: which parts of the security stack run on every feature and
  which only before release, and whether dynamic testing with Strix is wanted
- design direction for UI projects: which design skills to use and whether
  there are brand constraints (colours, fonts, an existing design system)
- which MCP servers to connect (docs, database, browser, tracker)
- dependency policy: version pinning, automated update PRs, licences that
  are not allowed
- how much the user wants installed up front versus on demand

## 4. Install and verify

Install only what the user chose.

- Packages: add them with the project's package manager, run the audit
  command, then lint, typecheck, unit and smoke to confirm nothing broke.
- Skills and plugins: install from the original source at the chosen scope.
  Slash commands such as `/plugin install` are typed by the user, so hand
  them the exact lines. Afterwards confirm each one is visible in the session.
- MCP servers: write the project `.mcp.json` entry with secrets referenced by
  environment variable name.
- For UI projects, now run the design system setup from the design stack
  reference and write `DESIGN.md`.

Write `toolkit` to the state file, including items deferred until a feature
needs them, add the answers to `decisions`, set `stages.toolkit` to `done`,
commit, and continue to `aqua-agents`.
