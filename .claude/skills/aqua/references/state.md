# `.aqua/state.json`

One file per project, at the project root. It holds decisions and progress.
It is local: gitignored from the first commit, because decisions and history
name infrastructure and accepted risks (see "What stays out of the
repository" in `protocol.md`). It never holds secrets, only the names of the
environment variables that carry them.

```json
{
  "version": 1,
  "language": "pl",
  "project": {
    "name": "",
    "goal": "",
    "problem": "",
    "users": "",
    "type": "web | api | cli | mobile | desktop | library | data | other",
    "constraints": []
  },
  "stack": {
    "status": "proposed | final",
    "items": { "language": "", "framework": "", "database": "", "other": [] },
    "rationale": ""
  },
  "deploy": {
    "containerized": true,
    "target": "",
    "environments": ["local", "production"],
    "details": {},
    "secretsFile": ".env",
    "secretNames": [],
    "autoDeploy": false
  },
  "git": { "remote": "", "defaultBranch": "main", "autoPush": false },
  "commands": {
    "install": "", "dev": "", "build": "", "lint": "", "typecheck": "",
    "unit": "", "smoke": "", "e2e": ""
  },
  "toolkit": { "packages": [], "skills": [], "plugins": [], "mcp": [] },
  "agents": [
    { "name": "", "file": ".claude/agents/<name>.md", "role": "", "skills": [] }
  ],
  "tracker": {
    "type": "none | jira | trello",
    "project": "",
    "autoSync": false,
    "map": {}
  },
  "stages": {
    "discover": "pending | done | skipped",
    "deploy": "pending",
    "init": "pending",
    "toolkit": "pending",
    "agents": "pending",
    "finalize": "pending"
  },
  "decisions": [
    { "stage": "", "question": "", "answer": "", "date": "YYYY-MM-DD" }
  ],
  "features": {
    "largeSinceE2E": 0,
    "lastE2E": { "date": "", "result": "" },
    "queue": [
      { "id": "", "title": "", "size": "small | large" }
    ],
    "history": [
      {
        "id": "", "title": "", "size": "", "spec": "specs/<id>",
        "tracker": "", "tests": { "unit": "", "smoke": "", "e2e": "" },
        "date": ""
      }
    ]
  }
}
```

Notes:

- `stages.<name>` may also carry a reason when skipped, as
  `"skipped: library, nothing to deploy"`.
- `commands` is the single source for how to run things. Stage 3 fills it,
  every later stage and every agent reads it.
- `tracker.map` links feature ids and task ids to tracker issue keys so a
  re-run updates issues instead of duplicating them.
- Keep `decisions` append-only. When a decision is revised, add a new entry.
