# pi-stacked-context

`pi-stacked-context` is a Pi extension that reuses skills you already keep for other agent harnesses.
It discovers skill roots on disk and hands the physical directories to Pi, which owns parsing, deduplication, name resolution, and invocation.

**Milestone status.** Configured skill discovery, its shared configuration layer, and directory instructions are implemented in `master`.
Additive rule packs, the settings dialog, and the operational commands are not released yet; see the support matrix below.
The npm registry currently serves `pi-stacked-context@1.0.0` with skill discovery, so directory instructions arrive in the next release-please release.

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

## Directory instructions

Pi already loads global instructions and the workspace-root to cwd chain, and it owns the system prompt.
The extension extends that model below the session cwd by appending to the read result that needed the instructions.

- A successful `read` of a file inside the session cwd activates the instructions between cwd and the read file's directory.
- Each directory selects at most one file, trying `AGENTS.override.md`, then `AGENTS.md`, then `CLAUDE.md`; that fallback order is deterministic file selection, not semantic priority.
- Applicable sources are appended to the same tool result in outer-to-inner order with a `Scope:` label and a `Content-SHA256:` line, so no extra turn, custom message, or system-prompt change is needed.
- Scope labels are soft context derived from the source directory; no source is described as overriding another and model adherence is not guaranteed.
- The cwd directory and every ancestor remain Pi-native, and reads outside cwd never activate extension instructions.
- Reads in sibling branches produce separate additions for each chain, and the read file itself is never treated as an instruction directory.
- A source is appended only while its content is not already model-visible, so a second read in the same directory reuses the cached snapshot instead of repeating it.
- A visible block counts only for the content hash the branch currently knows, so a stale or other-generation block never hides the snapshot a read still needs.
- A candidate that exists but cannot be inspected or read stays selected instead of falling back, and its atomic addition is rejected with an unreadable diagnostic.
- Pruning a read result also removes its instruction text; a later relevant read appends the cached snapshot again instead of re-reading the source.
- Ordinary source edits do not refresh a cached snapshot.
  Compaction and native `/reload` clear cached snapshots and visible bookkeeping, and the next read captures current content.
- Reading an instruction file directly never appends that same file to its own result; the direct read is treated as that source's visible representation.
- Resumed, forked, and re-navigated sessions restore only the selected branch's cached snapshots and visible bookkeeping, and actual visibility is reconciled from the transcript before the next provider request.

Instruction content is text and is never executed.
Discovery walks parents of an already read file, so there is no recursive scan, no symlink traversal, and no filesystem watcher or network access.

### Instruction budgets

| Budget | Default | Applies to |
| --- | ---: | --- |
| `instructions.maxFileBytes` | 32768 | One instruction source |
| `instructions.maxInjectionBytes` | 65536 | One read result addition |
| `instructions.maxVisibleBytes` | 65536 | All model-visible extension additions |

The complete chain for one read result is accepted or rejected as one unit, so a partial ancestor chain is never injected.
Oversized content produces a diagnostic that names the source, the exceeded limit, and the actual byte count, and it is never silently truncated.
Pruned additions stop counting toward the visible limit while their cached snapshots remain available for a later re-addition.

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
  "instructions": { "enabled": true, "maxFileBytes": 32768, "maxInjectionBytes": 65536, "maxVisibleBytes": 65536 },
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
It also clears cached instruction snapshots and their visible bookkeeping, and persists a reset generation, so the next read captures current source content and a resume that follows reload cannot restore replaced snapshots.
There is no extension reload command and no filesystem watcher; every discovery pass recomputes its result, so added directories appear and removed directories disappear after reload.

## Diagnostics

Each discovery pass collects diagnostics for settings problems, adapter values, workspace root and ignore policy, unreadable scan directories, missing or unreadable candidates, glob evaluation failures, duplicates, and candidates outside the workspace.
Sensitive environment values are never printed; a missing variable is reported by name only.
Instruction handling adds diagnostics for the native versus extension-managed range, the selected candidate per directory, content hashes and the compact/reload generation, re-additions caused by lost visibility, and rejected atomic additions with budget usage.
Warnings and errors raised while handling a read are also shown to the user when `ui.showWarnings` is enabled.
A read-only `/stacked-context status` command that renders these diagnostics is not released yet.

## Support matrix

| Area | Status |
| --- | --- |
| Configured skill discovery (`resources_discover` / `skillPaths`) | Released in the `1.0.0` milestone |
| Shared configuration: adapters, root patterns, ignores, budgets, trust | Released in the `1.0.0` milestone |
| Directory instructions (`AGENTS.md` / `CLAUDE.md` injection) | Implemented in `master`, next release |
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
