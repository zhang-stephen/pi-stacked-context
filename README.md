# pi-stacked-context

`pi-stacked-context` is a Pi extension that reuses skills you already keep for other agent harnesses.
It discovers skill roots on disk and hands the physical directories to Pi, which owns parsing, deduplication, name resolution, and invocation.

**Milestone status.** Configured skill discovery and its shared configuration layer are implemented in `master`.
Directory instructions, additive rule packs, the settings dialog, and the operational commands are not released yet; see the support matrix below.
The npm registry currently serves the `0.0.0-stage` placeholder that reserved the package name, so the next release-please release is the first installable version of this behavior.

## Install

Pi installs the extension with any Pi package source:

```bash
pi install npm:pi-stacked-context
```

Start Pi in the project you want to enrich.
Startup and the native `/reload` command both run a fresh discovery pass, so no extra command is needed after changing settings or directories.

## What skills discovery does

- Discovers existing harness directories instead of copying, converting, or synchronizing skills.
- Returns native physical paths as Pi `skillPaths` through the `resources_discover` event.
- Never reads `SKILL.md`, skill frontmatter, hooks, or bundled scripts.
- Deduplicates candidates by physical path, so one directory is never submitted twice.
- Sorts results deterministically for reproducible output; that order is not skill-name precedence.

Pi performs the rest of the work: recursive discovery below each root, frontmatter validation, duplicate-name handling, prompt listing, and skill loading.

## Zero configuration

With no settings files the extension uses four built-in adapters.

| Adapter | Global directory | Project pattern |
| --- | --- | --- |
| `agents` | `$HOME/.agents` | `**/.agents` |
| `claude` | `$HOME/.claude` | `**/.claude` |
| `opencode` | `$HOME/.config/opencode` | `**/.opencode` |
| `dsh` | `${DSH_HOME:-~/.dsh}` | `**/.dsh` |

Every resolved or matched directory receives exactly one `skills` child unless its basename is already `skills`.
`.claude` and `.claude/skills` are therefore both accepted, and `skills/skills` is never produced.
Global values accept `$NAME`, `${NAME}`, `${NAME:-default}`, and `~` expansion without invoking a shell.
Project patterns are workspace-root globs and are never resolved relative to `~/.pi/agent`.

## Workspace roots

Project patterns are evaluated from the nearest workspace marker, not from the current directory depth.

- `discovery.rootPatterns` defaults to `[".git", ".repo"]`.
- A marker may be a file or a directory, so worktrees and submodules work.
- An empty list disables the upward search and keeps discovery at the session cwd.
- Patterns identify a marker basename; absolute paths, separators, `..`, and wildcard-only patterns such as `*`, `**`, or `?*` are rejected.

With root `repo` and cwd `repo/A/B`, `.claude` matches only `repo/.claude` while `**/.claude` matches `.claude` at every depth below `repo`.

## Ignores

Project scans always skip `.git`, `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, and `.turbo`.
`discovery.additionalIgnorePaths` appends workspace-relative directory patterns for generated or vendor trees, and it cannot remove a built-in ignore.
Ignore and adapter patterns must contain literal path text and must not start with `!`, so a wildcard-only or negated entry cannot prune the whole scan.
Directory symlinks are never followed during project scans, so recursive cycles cannot hang discovery and project candidates that resolve outside the workspace are skipped.
Explicit user-level global directories may resolve through symlinks.

## Configuration

```text
Global:  ~/.pi/agent/stacked-context/settings.json
Project: <cwd>/.pi/stacked-context/settings.json
```

Examples:

```json
{
  "version": 1,
  "discovery": {
    "rootPatterns": [".git", ".repo"],
    "additionalIgnorePaths": ["vendor/generated"]
  },
  "skills": {
    "enabled": true,
    "adapters": {
      "claude": { "global": null, "project": "packages/**/.claude" },
      "company": { "global": "$HOME/.company", "project": "**/.company" }
    }
  },
  "instructions": { "enabled": true, "maxFileBytes": 32768 },
  "rules": { "enabled": true, "maxBundleBytes": 65536 },
  "ui": { "showStatus": true, "showWarnings": true }
}
```

Merging rules:

- Adapter fields are independent: an absent field inherits, `null` or a blank string disables that channel, and a non-empty string overrides.
- Feature switches use `global && project`, so a project can disable a feature but never re-enable a globally disabled one.
- Budgets select the smallest configured value; every budget is an integer from 1 through 1048576 bytes.
- `discovery.rootPatterns` replaces the list atomically, while `discovery.additionalIgnorePaths` appends.
- `ui` settings are global-only.
- An unsupported `version`, an unknown field, or an invalid field type is reported per field without discarding unrelated valid settings.
- Persistence is delegated to `pi-extension-settings-tui`, which owns atomic writes, size limits, and symlink refusal.

## Project trust

Project settings are read only when Pi reports the project as trusted through `ctx.isProjectTrusted()`.
An untrusted project keeps the global configuration, and the extension records that the project layer was not loaded.
Project settings cannot raise a global budget, re-enable a disabled feature, or change user-level `ui` settings.

## Reload

Native `/reload` reconstructs configuration and candidates from disk.
There is no extension reload command and no filesystem watcher; every discovery pass recomputes its result, so added directories appear and removed directories disappear after reload.

## Diagnostics

Each discovery pass collects diagnostics for settings problems, adapter values, workspace root and ignore policy, unreadable scan directories, missing or unreadable candidates, glob evaluation failures, duplicates, and candidates outside the workspace.
Sensitive environment values are never printed; a missing variable is reported by name only.
A read-only `/stacked-context status` command that renders these diagnostics is not released yet.

## Support matrix

| Area | Status |
| --- | --- |
| Configured skill discovery (`resources_discover` / `skillPaths`) | Released in this milestone |
| Shared configuration: adapters, root patterns, ignores, budgets, trust | Released in this milestone |
| Directory instructions (`AGENTS.md` / `CLAUDE.md` injection) | Not yet released |
| Additive rule packs (`.agents/rules`, `.claude/rules`) | Not yet released |
| `/stacked-context settings`, `/stacked-context status`, `/stacked-context explain` | Not yet released |
| Settings dialog and provenance display | Not yet released |
| Repository text policy check (`npm run check:text`) | Available for contributors |

## Development

Requires Node.js 22.19 or newer.

```bash
npm ci
npm run check
```

`npm run check` runs the text policy check, Biome formatting and linting, TypeScript typechecking, and the Vitest suite.

See `CONTRIBUTING.md` and `AGENTS.md` for engineering and release rules.
Accepted behavior is documented under [`docs/superpowers/specs/`](./docs/superpowers/specs/), and execution status is indexed by [`docs/superpowers/STATUS.md`](./docs/superpowers/STATUS.md).

## Release process

Versions, tags, changelogs, and GitHub releases are owned by release-please.
Functional milestones are released serially.
Each milestone updates this README, waits for CI, and merges only its corresponding release PR with `gh pr merge <release-pr> --rebase --delete-branch`.
GitHub Actions verifies the tagged package and publishes through npm Trusted Publishing using the official npm registry.
The next milestone starts only after publication is verified.

The one-time `0.0.0-stage` registry-only placeholder was manually published to reserve the npm name.
It contains only a stub `package.json` and README, has no tag, and leaves the release-please manifest at `0.0.0`.
