# Security stack

Which security skills AQUA uses and when. Check what is installed in the
session first, use what is there, and propose installing the rest in the
toolkit stage. Sources below are the original repositories. Read a skill's
source before proposing it, and re-check this list against the web when the
toolkit stage runs, because the ecosystem moves.

## By phase

| Phase | Skill | Source | Purpose |
|-------|-------|--------|---------|
| Spec | `security-requirement-extraction` | community | Turn threats and business context into security requirements and test cases that go into the spec. |
| Design, API shape | `sharp-edges` | trailofbits/skills | Catch footgun APIs, dangerous defaults and misuse-prone config before they are built. |
| Implementation | `security-and-hardening` | community | Secure handling of untrusted input, auth, sessions, storage, third-party calls, dependency risk. |
| Implementation | `security-guidance` plugin | anthropics/claude-plugins-official | Hook that warns at edit time about risky patterns. |
| After implementation | `differential-review` | trailofbits/skills | Security review of the feature diff, blast radius, untested changed code. |
| After implementation | `semgrep` | trailofbits/skills | Static analysis scan, SARIF output. Semgrep's own `semgrep/skills` is an alternative. |
| After implementation | `/security-review` | built into Claude Code | Second, independent pass over the pending changes. |
| New dependency | package manager audit (`npm audit`, `pip-audit`, `cargo audit`, `osv-scanner`) | native | Known vulnerabilities and supply chain check before a package is added. |
| Each full e2e cycle, before release | `owasp-top-10-testing`, `penetration-testing-with-strix` | usestrix | Dynamic testing mapped to OWASP Top 10. |
| Before an external audit | `audit-prep-assistant` | trailofbits/skills | Get the codebase review-ready. |

## Rules

- The gate after a large feature is: `differential-review` on the diff, a
  `semgrep` scan, then `/security-review`. Fix every high or critical finding
  before the feature is closed. Record medium and low findings in the feature
  notes (`specs/<id>/notes.md`, local only) with a decision: fix now, ticket,
  or accept with a reason.
- For a small change, run the gate only when the change touches untrusted
  input, authentication, authorization, secrets, file or network access, or
  dependencies. Otherwise `/security-review` on the diff is enough.
- Dynamic testing (Strix, OWASP runs) only ever targets the project's own
  local or staging environment, never production and never a third party.
  Confirm the target URL with the user before the first run.
- Add secret scanning to the repo at init (`gitleaks` as a pre-commit hook or
  CI job) and enable dependency update alerts on the remote when there is one.
  Give update PRs a cooldown of at least 7 days.
- Dependency update PRs get the same checks as a small change, run locally
  when CI only scans for secrets: lint, typecheck, unit, build. Updates that
  share a lockfile are tested together. A major update of the runtime or the
  base image also needs the image built, the full e2e suite run on it and the
  release notes read (removed tools break builds: Node 25 dropped corepack),
  and its deploy needs the user's go-ahead.
- If a skill named here is missing and the user declines to install it, do
  the same check by hand at lower depth and say that it was done by hand.
