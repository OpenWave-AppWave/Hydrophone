---
name: aqua-init
description: >
  AQUA stage 3: finalise the technology stack, initialise the repository and
  prove it works with a cold start. Scaffolds the project, sets up Spec Kit,
  Ponytail, tests, containers and CI according to the earlier decisions. Use
  after aqua-deploy, or to adopt an existing codebase into AQUA.
---

# AQUA stage 3: init and cold start

First read `../aqua/references/protocol.md`, `../aqua/references/testing.md`
and `../aqua/references/security-stack.md` (relative to this skill's
directory), then `.aqua/state.json`.

## 1. Final stack decision

Show the proposed stack from stage 1 next to the deployment decisions from
stage 2. Re-check each layer against the deployment target and look up the
current stable versions. Call out anything that should change and why, then
ask the user to confirm or change the final stack: versions, package manager,
repo layout (single app or monorepo), and anything still open. Set
`stack.status` to `final`.

## 2. Initialise the repository

Work in the project directory. If it already contains files, list them and
ask before touching anything.

1. `git init` with the default branch from the state file. Write `.gitignore`
   first, including every env file and the local-only paths from
   `protocol.md`, before any other file exists.
2. Scaffold with the framework's own official generator at the version chosen.
   Do not hand-write what a generator produces. Keep the scaffold minimal:
   no optional extras the project has not asked for.
3. Add the baseline that every project gets:
   - formatter and linter, type checking where the language has it
   - a unit test runner with one real passing test
   - an e2e runner for web apps and APIs (for example Playwright), with the
     smoke test described below
   - `.env.example` with every variable name from `deploy.secretNames`
   - secret scanning (`gitleaks` pre-commit hook or CI job)
   - a README stub with how to install, run and test
4. Apply the stage 2 decisions: `Dockerfile` (multi-stage, non-root, pinned
   base image), `.dockerignore`, `compose.yaml` with the backing services, a
   health check for every long-running service (a worker without HTTP touches
   a heartbeat file on each job and is checked for its age), and the CI
   pipeline or platform config for the chosen target. If Docker was declined,
   write the config for the chosen path instead.
   Keep the root short: tool configs go next to what they serve when the tool
   accepts a config path (tests, migrations), and build and test output goes
   to ignored folders.
5. **Spec Kit.** If the `specify` CLI is missing, install it with
   `uv tool install specify-cli --from git+https://github.com/github/spec-kit.git`
   (ask first). Then run
   `specify init --here --force --non-interactive --integration claude`.
   This adds the `speckit-*` skills and the `.specify/` directory. Then run
   `speckit-constitution` and write the project constitution from the goal,
   the constraints, and AQUA's standing rules: smallest complete change,
   security gate, test cadence, design system for UI.
6. **Ponytail.** Check whether the `ponytail` skill is available in this
   session. If not, ask the user to install it from the original source,
   `DietrichGebert/ponytail` (`/plugin marketplace add DietrichGebert/ponytail`
   then `/plugin install ponytail@ponytail`), or copy its `AGENTS.md` into the
   project as the fallback. Do not continue to the feature loop without one
   of the two.
7. For UI projects, set up the design system as described in
   `../aqua/references/design-stack.md` once the toolkit stage has confirmed
   the design skills. Leave a `DESIGN.md` placeholder until then.
8. Fill `commands` in the state file with the exact commands for install,
   dev, build, lint, typecheck, unit, smoke and e2e.

## 3. Cold start

Prove the project works from nothing, the way a new machine would see it:

1. Clean install from the lockfile.
2. Lint, typecheck, build.
3. Start the app the way it will run: `docker compose up --build` if
   containerized, otherwise the dev or start command. Wait for the health
   check or the first successful response.
4. Hit it for real: open the page or call the endpoint and check the
   response, including one round trip to the database if there is one.
5. Run the unit tests, then write the first **smoke test** from what was just
   checked by hand, and run it.
6. Stop everything and confirm it shuts down cleanly.

Show the result of each step. If any step fails, fix the cause and run the
cold start again from step 1. The stage is not done until one uninterrupted
pass succeeds.

## 4. First commit and remote

Commit the scaffold. Ask whether to create a remote and push (provider,
visibility, name). Record the answer in `git`, including whether AQUA may push
on its own later (`git.autoPush`). If the user connected a host in stage 2 and
allowed it, do a first deployment of the empty app and verify the live URL,
so that deployment problems surface before there are features.

Set `stages.init` to `done`, summarise what exists and how to run it, and
continue to `aqua-toolkit`.
