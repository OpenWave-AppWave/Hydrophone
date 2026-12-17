# Testing cadence

Commands come from `commands` in `.aqua/state.json`. If one is missing, set it
up before relying on it.

## Every feature, small or large

At the end of every feature run, in this order:

1. lint and typecheck, if the project has them
2. the full unit test suite
3. the smoke tests

A feature is not finished while any of these fail. Fix the cause. Do not
delete, skip or weaken a test to get a green run. If a test is wrong, say so
and fix the test in a visible, separate change.

**Smoke tests** are a small, fast set that proves the app starts and its
critical paths respond: boot, health endpoint, one read and one write through
the main flow, login if there is auth. Target under a minute. Stage 3 creates
the first one from the cold start.

## End-to-end

Every large feature adds or updates e2e tests for its user-facing behaviour,
and runs **its own new e2e specs** before it is closed.

The **full e2e suite** is slow, so it runs on a cadence:

- After each large feature, add 1 to `features.largeSinceE2E`.
- Run the full suite and reset the counter to 0 when either is true:
  - the counter has reached 3, or
  - there is no further large feature in `features.queue` (nothing left to
    batch with, so the work must not be left unverified).
- Otherwise defer, and say so in the feature summary: "full e2e deferred,
  2 of 3".
- Small changes do not move the counter.
- The user can force a full run at any time, and a full run is always done
  before a release or a production deploy.

When a deferred full run fails, the failure may belong to any feature since
the last green run. Bisect by feature, fix, re-run the full suite, and note
in `features.history` which feature caused it.

Record results in `features.lastE2E` and in the feature's history entry.

## After a production deploy

Run the smoke tests against the public URL, call the health endpoint, and
check that the platform reports every service healthy. The deploy is not done
until all three are green.

## What to test

Ponytail's rule applies: risky logic ships with a test. Cover branching
business rules, money, permissions, data transformations, parsers and
anything that was a bug. Do not write tests that restate the framework.
