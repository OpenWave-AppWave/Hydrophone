@AGENTS.md

# Claude Code specifics

## Workflow

Features go through AQUA (`.claude/skills/aqua*`, state in `.aqua/state.json`, local only): small change on `main`
with the lean path; large feature on `feature/<id>` with the full Spec Kit flow (`specs/<id>/`), security gate, PR and
human review before merge. Pushing needs the owner's go-ahead for now (`git.autoPush` is off); production deploys
always do. The constitution is `.specify/memory/constitution.md`.

- `/aqua` (or `/aqua next`) runs the next AQUA step; `/aqua <request>` sizes a change and runs the feature loop.
- Ponytail plugin is on (`/ponytail-review` on a diff before closing a feature).
