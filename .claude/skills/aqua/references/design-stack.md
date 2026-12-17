# Design stack

For any project with a user interface (`project.type` is `web`, `mobile` or
`desktop`), these skills are on by default. The user can opt out in the
toolkit stage, but the default is to use them. Check what is installed first,
and read a skill's source before proposing an install.

| Skill | Source | Use it for |
|-------|--------|-----------|
| `impeccable` | pbakaus/impeccable | Shaping, critiquing and polishing interfaces. Captures the design system in DESIGN.md. Run its setup once at init. |
| `ui-ux-pro-max` | nextlevelbuilder/ui-ux-pro-max-skill | Searchable styles, palettes, font pairings, UX guidelines and stack-specific UI guidance. Use when choosing the visual direction. |
| `frontend-design` | anthropics/claude-plugins-official | Distinctive, intentional visual direction, so the result does not look like a template. |
| `web-design-guidelines` | vercel-labs/agent-skills | Review UI code against web interface guidelines. |
| an accessibility review skill | for example `design:accessibility-review` | WCAG 2.1 AA audit before a UI feature is closed. |

If the project belongs to a family of apps with a shared design system (a
`design-system/` folder next to the project), start from it: copy its tokens
and components and follow its rules. Only the app's name, mark and sign-in
copy differ.

## How they fit the workflow

1. **Init.** Pick the visual direction once (`ui-ux-pro-max` to explore,
   `frontend-design` or `impeccable` to commit) and write it down as
   `DESIGN.md` with tokens: colour, type, spacing, radius, motion. Ask the
   user about brand constraints before choosing.
2. **Each UI feature.** Build against `DESIGN.md`. Do not invent new tokens
   in a feature. If the feature needs one, add it to `DESIGN.md` first.
3. **Before closing a UI feature.** Review with `web-design-guidelines` and an
   accessibility pass. Check the real page in a browser at a narrow and a wide
   viewport, in light and dark if both exist. Fix what the review finds.

Ponytail still applies to UI code: no component library, animation package or
state manager is added unless the feature needs it.
