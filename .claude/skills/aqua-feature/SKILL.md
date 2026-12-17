---
name: aqua-feature
description: >
  AQUA stage 6: build a feature or a change in an AQUA project. Sizes the
  work first. A small change takes a lean path under Ponytail. A large feature
  gets research, at least 3 questions, the full GitHub Spec Kit flow, a
  security gate and tests, with optional Jira or Trello sync. Use for any
  feature request, bug fix or change in a project that has .aqua/state.json,
  and to work through a queue of features.
argument-hint: "<feature description> | queue <feature; feature; ...> | next"
---

# AQUA stage 6: feature loop

First read, relative to this skill's directory:
`../aqua/references/protocol.md`, `../aqua/references/testing.md`,
`../aqua/references/security-stack.md`, and for UI work
`../aqua/references/design-stack.md`. Then load `.aqua/state.json`.

If stages 1 to 5 are not done, say which are missing and hand back to `aqua`.

Three things carry every feature: **Spec Kit** for the shape of the work,
**Ponytail** for how little code it takes, and the **security stack** for
whether it is safe to ship.

## 0. Intake and queue

- One request: work on it.
- Several requests, or `queue ...`: size each one, write them to
  `features.queue` in order, show the queue, and work through it from the
  top. The queue is what allows the full e2e suite to be batched.
- `next`: take the first item in the queue.

## 1. Size it

Classify before doing anything else, and tell the user the result with the
reason in one line. They can overrule it.

**Large** if any of these is true:

- a new user-facing capability or a new flow
- a change to the data model, a migration, or a public API contract
- anything in authentication, authorization, payments or personal data
- a new external integration or a new runtime dependency of substance
- it spans several modules or layers, or more than about a day of work
- the right approach is not obvious

**Small** otherwise: a bug fix, a copy or style change, a config change, a
contained refactor, a small addition inside an existing pattern.

When in doubt between the two, ask one question that would settle it. If it
is still unclear, treat it as large.

## 2. Small change: lean path

No Spec Kit, no research phase, no minimum question count.

1. Turn on Ponytail (invoke the `ponytail` skill). Read the code the change
   touches and every place it must reach.
2. Make the smallest change that fully solves it. Add or adjust a test when
   the change touches logic that can break.
3. Security: if the change touches untrusted input, auth, secrets, file or
   network access, or dependencies, run the gate from section 3.7. Otherwise
   run `/security-review` on the diff.
4. UI change: check it in the browser against `DESIGN.md`.
5. Run lint, typecheck, unit and smoke. All must pass.
6. Commit with a message that says what changed and why. Add a line to
   `features.history`. If a tracker is on and the change came from an issue,
   update that issue. Do not create new issues for small changes.

If the change grows past the "small" criteria while you work, stop, say so,
and restart it as large.

## 3. Large feature: full path

### 3.1 Research

Research how to do this well before proposing anything. Use the researcher
agent, or parallel research threads, for:

- how this kind of feature is built properly: established patterns, the
  framework's own recommended way, known pitfalls and failure modes
- what already exists in the codebase to reuse
- **packages** that could help: check the standard library and the installed
  toolkit first (`toolkit.packages`, including the ones deferred until
  needed), then candidates, compared as in the protocol
- **skills** that could help: installed ones first, then a search with
  `find-skills` for this specific kind of work
- security implications: what an attacker would try against this feature
- for UI: reference patterns and the parts of `DESIGN.md` that apply

Give the user a short brief: the recommended approach, the alternatives worth
knowing, the packages and skills you propose to use, and the risks.

### 3.2 Questions (minimum 3)

Ask at least 3 questions about this feature, grounded in the research:

- scope: what is in the first version and what is explicitly out
- behaviour at the edges: limits, empty and error states, concurrency,
  permissions, what happens to existing data
- approach, where the research found two reasonable ones
- each new package or skill you propose: take it, or build without it
- acceptance: how the user will judge that it works
- rollout: feature flag, migration order, backward compatibility

### 3.3 Tracker: open

If `tracker.type` is not `none`, follow `aqua-tracker` to create the feature's
parent issue now and move it to in progress.

### 3.4 Specify

Run the full Spec Kit flow. Do not skip the gates on a large feature.

1. `speckit-specify` with the feature description and the answers from 3.2.
   Describe what and why, not how.
2. Run `security-requirement-extraction` on the feature and add the resulting
   security requirements and abuse cases to the spec.
3. `speckit-clarify` to close remaining ambiguity. Its questions go to the
   user.
4. `speckit-checklist` to validate the requirements.
5. `speckit-plan` with the stack and the chosen packages. Ponytail applies to
   the plan: every new dependency, abstraction, service or table in the plan
   needs a reason tied to a requirement. Remove what has none. Run
   `sharp-edges` over new API or config surface.
6. `speckit-tasks`. Each user-facing behaviour gets a test task. E2E coverage
   for the feature is part of the task list.
7. `speckit-analyze` before any code is written. Resolve what it finds in the
   spec, plan or tasks, not later in code.

Show the user the plan summary and the task list before implementing.

### 3.5 Tracker: tasks

If a tracker is on, sync the tasks from `tasks.md` as child issues through
`aqua-tracker`.

### 3.6 Implement

Run `speckit-implement` with Ponytail on. Delegate to the project agents
where they exist: implementer for tasks, designer for UI, in parallel only
for tasks marked independent. Tests are written with the code, not after.
Install a package only when the task that needs it is reached, and run the
audit command when you do. Commit in logical steps on the feature branch.
Keep tracker issues moving as tasks complete.

### 3.7 Security gate

On the feature's full diff:

1. `differential-review`
2. a `semgrep` scan
3. `/security-review`
4. the dependency audit if any package was added

Use the security reviewer agent if the project has one. Fix every high and
critical finding and re-run the check that found it. Record lower findings in
the feature notes (`specs/<id>/notes.md`, local only) with a decision for
each.

### 3.8 Review for excess

Run `ponytail-review` on the diff. Remove code, options and abstractions the
spec does not require. For UI, run the design review and accessibility pass
from the design stack reference.

### 3.9 Tests

Follow `testing.md` exactly:

1. lint, typecheck, full unit suite, smoke tests. Every time.
2. the feature's own new e2e specs.
3. add 1 to `features.largeSinceE2E`. Run the **full e2e suite** if the
   counter has reached 3 or no further large feature is queued, then reset
   the counter. Otherwise defer and say "full e2e deferred, N of 3".

Nothing is closed on a red run.

### 3.10 Close

1. Check the result against the spec's acceptance criteria and say which are
   met. Run `speckit-converge` if the code and the spec drifted apart.
2. Final commit. Push or open a pull request only if `git.autoPush` allows it
   or the user says so.
3. Update the state file: remove the item from the queue, add the history
   entry with spec path, tracker key and test results.
4. Tracker: move the issues to done or review and add the summary comment.
5. If the feature introduced a convention, a command or a new part of the
   architecture, update CLAUDE.md and AGENTS.md through `aqua-finalize`.
6. Summarise for the user: what was built, test results, security findings
   and their status, what was deferred, what is next in the queue.

Then continue with the next queued item.
