---
name: aqua-discover
description: >
  AQUA stage 1: define the project. Captures the goal, the problem being
  solved and the users, then settles the technology direction: takes the
  user's stack preferences, or researches options and presents recommendations
  for the user to choose from. Use at the start of a new AQUA project or to
  revisit the project definition or stack.
argument-hint: "[project idea]"
---

# AQUA stage 1: discover

First read `../aqua/references/protocol.md` and `../aqua/references/state.md`
(paths relative to this skill's directory). Load `.aqua/state.json` if it
exists. If it does not, create `.aqua/` and the state file at the end of this
stage.

## 1. Goal and problem

Get these from the user, using what they already said and asking only for what
is missing:

- **Goal**: what the project should achieve, in one or two sentences.
- **Problem**: what hurts today, for whom, and how they cope without this.
- **Users**: who uses it and roughly how many.
- **Type**: web app, API, CLI, mobile, desktop, library, data pipeline, other.
- **Constraints**: deadline, budget, team size and skills, compliance, an
  existing system it must fit into, expected load, offline or region needs.
- **First usable version**: the smallest thing that would solve the problem.

Restate it back in a short paragraph and let the user correct it. A fuzzy goal
here costs more than any later mistake, so do not move on while the problem
statement is still vague. Ask a follow-up instead.

## 2. Technology preferences

Ask whether the user has preferences for the stack: language, framework,
database, hosting style, anything they want or want to avoid.

**The user has preferences.** Take them as the baseline. Check them against
the goal and constraints, and speak up only where a choice works against the
goal (for example a requirement the framework cannot meet, or an abandoned
dependency). Fill the gaps they left open with the research below.

**No preferences, or only partial ones.** Research, following the research
rules in the protocol:

1. Derive what the stack must do from the goal: rendering model, data shape,
   real-time or background work, auth, integrations, scale, who maintains it.
2. For each open layer (language and runtime, framework, data store, auth,
   UI layer for web apps, testing tools) find up to 3 current candidates.
3. Compare them on fit for this project, maturity and maintenance, ecosystem,
   hosting cost, how well coding agents handle them, and the main drawback.
4. Present one recommended stack as a whole, with a one-line reason per layer,
   and the alternatives for the layers where the choice is close.
5. Ask the user to choose, one question per layer that is truly open. Do not
   ask about layers where one option clearly wins. State that choice instead.

Prefer boring, well-supported technology unless the goal needs something
else. Fewer moving parts beats a fashionable stack.

## 3. Record

Write to the state file: `project`, `language`, and `stack` with
`status: "proposed"`. The stack becomes final in stage 3, after the deployment
target is known, because hosting can change the answer.

Set `stages.discover` to `done`, summarise the definition and the proposed
stack in a few lines, and continue to `aqua-deploy`.
