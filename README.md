# pi-stacked-context

`pi-stacked-context` is a Pi extension that discovers standard Agent Skills directories and user-declared harness adapters, and adds directory-scoped instructions and additive rule packs.
It discovers skill roots on disk and hands the physical directories to Pi, which owns parsing, deduplication, name resolution, and invocation.

**Milestone status.** All four 1.x functional milestones are implemented, reviewed, released, and recorded: configured skill discovery with layered configuration, directory instructions, additive rule packs, and the operations and diagnostics surface.
The npm registry's `latest` tag serves `2.1.0`.
The Agent Skills source-model amendment released its breaking source model in `2.0.0` and diagnostics/compact status in `2.1.0`.
The nested adapter editor is a local draft awaiting the operator's `pi -e` trial; it is not pushed or published yet, so `latest` keeps `2.1.0`.

## Install

Pi installs the extension with any Pi package source:

```bash
pi install npm:pi-stacked-context
```

Start Pi in the project you want to enrich.
Startup runs a fresh discovery pass automatically.
After changing settings or directories, run Pi's native `/reload` so skills, instructions, and rules are discovered again.

## What skills discovery does

- Discovers the standard Agent Skills directories and explicitly declared harness adapters instead of copying, converting, or synchronizing skills.
- Returns native physical paths as Pi `skillPaths` through the `resources_discover` event.
- Keeps standard Agent Skills candidates and adapter candidates as separate provenance identities while deduplicating them by physical path.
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

## Additive rule packs

Rules under `.agents/rules` and `.claude/rules` are additive Markdown guidance that may apply at different depths.
The extension discovers them from the workspace root through a target directory and exposes each scope's complete pack through a stable reference.

- `.agents/rules/**/*.md` and `.claude/rules/**/*.md` are discovered recursively for every directory from the workspace root through the target directory, including ancestors above the session cwd.
- Files are sorted by normalized workspace-relative path; the order is deterministic and is not priority.
- Files with `paths:` conditional frontmatter are detected from text and skipped, because their scope semantics belong to another harness.
- `SYSTEM.md`, `APPEND_SYSTEM.md`, `AGENTS.md`, `AGENTS.override.md`, and `CLAUDE.md` are never rule sources.
- The scope is the normalized workspace-relative target directory (`A/B/C`), and its reference is `scope_` plus a hash prefix of that scope.
- The reference depends only on the scope, so content refresh cannot change it.
- A scope is activated at session start for the cwd and after a successful `read`, `write`, `edit`, or `ls` target inside cwd.
- Shell commands never activate rule packs.
- Files sharing a parent directory share one scope, one bundle, and one pointer; a sibling directory produces its own scope.
- Activation emits one body-free custom pointer per scope and leaves that scope's bundle unchanged until compaction or reload reconciles it.

Pointer format:

```markdown
# Scoped additive rule pack available

Scope: A/B/C
Scope-Ref: scope_7f3a91c2...

Call stacked_context_rules with this Scope-Ref before relying on this
rule pack. A pruner summary is not a substitute for the complete bundle.
```

### Loading and recovery

`stacked_context_rules` accepts exactly one selector:

| Selector | Behavior |
| --- | --- |
| `scopeRef` | Return the complete current bundle for an active reference |
| `directory` | Return the complete current bundle for an active workspace-relative scope label |
| `listActive` | List active references, scopes, and content hashes without bodies |

The result lists the scope, reference, content hash, and every applicable source with its path and content.
The body is a normal tool result, so `pi-context-prune` may summarize or remove it while the pointer and the assistant tool-call arguments remain.
Repeating the same call returns the complete current bundle once and never triggers automatic reinsertion.
Pruned bodies are recoverable, not guaranteed visible on every request.

### Refresh and lifecycle

- Ordinary source edits never refresh an active bundle, so a cached bundle remains stable during a session.
- Compaction and the native `/reload` command re-read active scopes, remove deleted sources, add new sources, recompute the content hash, and keep every scope reference stable.
- Pointer reconciliation after compaction only re-emits pointers whose messages the rebuilt context dropped.
- Resume, fork, and tree navigation restore only the selected branch's bundles and pointers.
- Rule state is persisted separately from instruction state through branch-local session entries.

### Rule budgets

The complete bundle for one scope is limited by `rules.maxBundleBytes`, 65536 bytes by default.
The limit measures the canonical source list and content, not the surrounding labels.
An oversized bundle returns `budget_exceeded` with the scope, actual size, limit, and sources, and it never returns a partial body.
Adjust `rules.maxBundleBytes` or the ignore configuration and reload to recover.

Scope labels are soft model guidance.
The extension never detects semantic conflicts, ranks sources, or declares that a deeper scope overrides a broader one.
Rule files are text and are never executed; recursive discovery does not follow directory symlinks and skips sources that resolve outside the workspace.

## Default configuration

With no settings files the extension discovers only the standard Agent Skills conventions:

| Setting | Default | Discovered directories |
| --- | --- | --- |
| `skills.agentSkills.global` | `true` | `~/.agents/skills` |
| `skills.agentSkills.local` | `true` | Every `.agents/skills` below the workspace root |

```json
{
  "version": 1,
  "skills": {
    "enabled": true,
    "agentSkills": { "global": true, "local": true },
    "adapters": {}
  },
  "ui": { "showWarnings": true }
}
```

No Claude Code, OpenCode, DSH, or other harness adapter exists until you declare it.
The extension does not query a harness, reinterpret its configuration, provide fallback directories, or compensate for a harness that behaves differently.

Both standard settings are booleans and accept no custom path or pattern.
A trusted project may disable a channel, but a project can never re-enable a channel the global layer disabled.

## Declaring adapters

`skills.adapters` maps a user-chosen name to `global` and `local` channels:

| Channel | Meaning | Value rules |
| --- | --- | --- |
| `global` | One user-level directory | Native absolute path, `~`, `$NAME`, `${NAME}`, or `${NAME:-default}`; expansion never invokes a shell |
| `local` | Workspace-root glob patterns | Anchored at the workspace root; no home or environment expansion |

Every resolved or matched directory receives exactly one `skills` child unless its basename is already `skills`.
`.dsh` and `.dsh/skills` are therefore both accepted, and `skills/skills` is never produced.

Declare adapters with `/stacked-context settings` or by editing the JSON settings file directly.
The dialog's `Adapters` field opens a nested editor, so the first adapter needs no JSON edit.
These examples are not defaults:

```json
{
  "skills": {
    "adapters": {
      "dsh": { "global": "${DSH_HOME:-~/.dsh}", "local": "**/.dsh" },
      "claude": { "global": "${CLAUDE_CONFIG_DIR:-~/.claude}", "local": "**/.claude" },
      "opencode": { "global": "${OPENCODE_CONFIG_DIR:-~/.config/opencode}", "local": "**/.opencode" },
      "custom": { "global": "D:/shared/agent-config", "local": "**/.custom-skills" }
    }
  }
}
```

A `global` value may name an environment variable with a fallback, a bare `$NAME` or `${NAME}`, a native absolute path, `~`, or a combination such as `${MY_AGENTS:-~/shared/agents}`.
An unset or empty variable uses the supplied default.
No shell is invoked and no harness configuration is read.

A `local` value is a workspace-root glob such as `.claude`, `**/.claude`, or `packages/*/.claude`.
Absolute, drive, UNC, home-shorthand, parent-escaping, negated, and wildcard-only patterns are rejected.

### Null, empty, whitespace, and omitted values

- An omitted channel inherits from the next lower configuration layer.
  Because the default adapter map is empty, an adapter that is not declared anywhere produces no candidates.
- `null` on an adapter object disables both of its channels: `"dsh": null`.
- `null`, `""`, or a whitespace-only string on one channel disables only that channel.
- An explicitly disabled channel overrides an inherited value.
- Adapter names must match `^[A-Za-z0-9][A-Za-z0-9_-]*$` and must not be `agents` or `agentSkills`.
  Names such as `team-alpha` and `team_alpha` work, while empty names and names containing dots, brackets, whitespace, control characters, slashes, or backslashes are rejected with a field-specific error so each name stays one literal settings key.
  `agents` is reserved for the standard `skills.agentSkills` switches, and `agentSkills` names the switch section itself.
- The 1.x `project` channel is no longer accepted; use `local`.
  A `project` field produces a field-specific configuration error.

### Migration from 1.x

Version 1.x shipped implicit `agents`, `claude`, `opencode`, and `dsh` adapters; version 2.0.0 removes them and never rewrites a settings file.
The old `agents` source is now the standard `skills.agentSkills` switch pair, so it needs no declaration.
To keep any other source, declare it explicitly with `global` or `local` channels, remove every `project` field, then run native `/reload`.

## Workspace roots

Project patterns are evaluated from the nearest workspace marker, not from the current directory depth.

- `discovery.rootPatterns` defaults to `[".git", ".repo"]`.
- A marker may be a file or a directory, so worktrees and submodules work.
- An empty list disables the upward search and keeps discovery at the session cwd.
- Patterns identify a marker basename; absolute paths, separators, `..`, and wildcard-only patterns such as `*`, `**`, or `?*` are rejected.
- Rule discovery uses the same root, so nothing above it is imported.

With root `repo` and cwd `repo/A/B`, a declared `local: ".claude"` matches only `repo/.claude` while `local: "**/.claude"` matches `.claude` at every depth below `repo`.

## Ignores

Project scans always skip `.git`, `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, and `.turbo`.
`discovery.additionalIgnorePaths` appends workspace-relative directory patterns for generated or vendor trees, and it cannot remove a built-in ignore.
Ignore patterns and local adapter globs must contain literal path text and must not start with `!`, so a wildcard-only or negated entry cannot prune the whole scan.
Directory symlinks are never followed during project scans, so recursive cycles cannot hang discovery and project candidates that resolve outside the workspace are skipped.
Rule scans skip the same built-in directory names at any depth and never follow directory symlinks.
Explicit user-level global directories may resolve through symlinks.

## Operations and diagnostics

The extension defines exactly three commands under one `stacked-context` command handler:

| Command | Behavior |
| --- | --- |
| `/stacked-context settings` | Open the native Global/Project settings editor |
| `/stacked-context status` | Print a compact operational summary of workspace, trust, enablement, source counts, and diagnostics |
| `/stacked-context explain <path>` | Explain Agent Skills and adapter channels, instructions, rules, and diagnostics for one path |

Native argument completion covers the three supported subcommands.
Typing `/stacked-context s` offers `settings` and `status`, and accepting `explain` leaves a trailing space so the path can follow.
Completion is registered with `getArgumentCompletions` on the command itself, so no global autocomplete provider is installed.
The extension completes subcommands only; it does not run a second filesystem completion engine, so type the `explain` path yourself.

There is no extension reload command.
`/stacked-context reload` is rejected with guidance to use Pi's native `/reload` command instead.

### Settings editor

Settings editing, provenance display, and persistence are delegated to `pi-extension-settings-tui`.
The Resources tab exposes the two Agent Skills switches, one `Adapters` field, the feature switches, and the budgets.
The dialog also edits root markers, ignore patterns, and the user-level warning setting.

- Global settings are available in every project.
- Project settings are editable only when the project is trusted; an untrusted project shows Project scope as locked and cannot write the project layer.
- The Global/Project switch selects the save target. The rows show effective values, and the provenance dots mark where each value came from.
- The library keeps its atomic replace, `0o600` permissions, symlink refusal, 64 KiB settings cap, and concurrency check.
- The editor's own Reload action reloads its form state from disk. It is not Pi's resource reload.
- After saving, the extension states that native `/reload` is required for full resource rediscovery and reconstruction.
- Saving never starts a watcher, rediscovery pass, or extension reload.

#### Nested adapter editor

The `Adapters` row summarizes the declared count, for example `None declared` or `2 adapters (claude, dsh)`.
Enter opens the editor inside the same dialog; no separate window, custom reload command, or extension flag is added.
Escape dismisses the editor and discards edits that were not applied with `Save adapters`.

- `Add adapter` asks for a name and validates it immediately against `^[A-Za-z0-9][A-Za-z0-9_-]*$`.
  Empty names, names with dots, brackets, whitespace, control characters, slashes, or backslashes, the reserved names `agents` and `agentSkills`, and duplicate names are rejected before an entry exists.
- Selecting an adapter opens its `global directory` and `local pattern` channels with their current values.
  `Edit ...` stores a typed value, and submitting an empty value stores an explicit `null` disable for that channel.
  `Disable ...` stores the same `null` without typing.
- `Remove adapter` confirms first. In Global scope it deletes the entry; in Project scope it removes the project edits so inherited global channels apply again.
- `Save adapters` applies the list to the settings draft; the dialog's Save button then writes only the selected Global or Project scope.
- In Project scope, inherited channels are labelled `(inherited)`, and `Restore inherited ...` drops one project override instead of touching global configuration.
- Adapter entries that the editor cannot edit, such as a name outside the grammar, are left unchanged when the dialog saves.

The nested editor is committed locally for an operator `pi -e` trial and is not pushed or published until the operator accepts the interaction.
The equivalent JSON for adding one adapter and setting both channels is:

```json
{
  "skills": {
    "adapters": {
      "dsh": { "global": "${DSH_HOME:-~/.dsh}", "local": "**/.dsh" }
    }
  }
}
```

A Project edit is stored as the channel diff, so the global directory keeps inheriting:

```json
{
  "skills": { "adapters": { "dsh": { "local": "packages/**/.dsh" } } }
}
```

Disabling one inherited channel in Project scope stores an explicit `null` that overrides it:

```json
{
  "skills": { "adapters": { "dsh": { "global": null } } }
}
```

Resetting one channel back to the inherited value removes that project override, and matching the inherited values removes the project `adapters` key entirely.

### Status

`/stacked-context status` is read-only and reuses the same configuration, skill discovery, instruction state, and rule state as normal operation.
It is a compact operational summary:

- Session cwd, workspace root, and matched root marker.
- Project trust, including that an untrusted project's settings are ignored.
- Resource enablement for skills, instructions, and rules, and whether warning notifications are shown.
- Standard Agent Skills channel state and at most five declared adapter names with a remaining count.
- Discovered skill-root, instruction-source, and active rule scope counts.
- At most nine actionable diagnostics from the current configuration and skill passes and the latest recorded instruction and rule passes.

Status never prints effective configuration JSON, raw layer values, budget values, or a per-adapter `global`/`local` table.
Use `/stacked-context explain <path>` for per-target detail.

### Explain

`/stacked-context explain <path>` resolves a file or directory against the session cwd and reports, without modifying context or reading unrelated session content:

- Canonical target, target kind, session cwd, workspace root, and root marker.
- The standard Agent Skills channels with provenance, the discovered skill roots with their discovery diagnostics, and every declared adapter channel value with provenance, including disabled channels.
- The instruction candidate chain from cwd to the target directory, with native entries marked as excluded.
- Selected instruction sources, scope labels, content hashes, revisions, and whether each snapshot is visible or recoverable.
- The rule scope, stable scope reference, active bundle hash, sources, activation and pointer state, and budget.
- Recovery instructions for pruned rule bodies through `stacked_context_rules` and the stable scope reference.
- Recorded warning and error snapshots for configuration, skills, instructions, and rules.

Explain prints effective channel values and provenance because it owns source detail; neither command rewrites a configured value.

### Diagnostic persistence

Actionable diagnostics are recorded as bounded, branch-local history with stable `resource#sequence` references.
Informational passes are reproduced from live state instead of being persisted.
Diagnostics state uses its own session entry kind, so instruction snapshots and rule bundles are never mixed with reporting history.
Resume and tree navigation restore only the selected branch's recorded diagnostics, and compaction or native `/reload` starts a new diagnostics generation.
If diagnostics recording or rendering fails, instruction injection and rule tool results keep working.

### Diagnostic notifications

Warnings and errors are recorded as described above, but a notification is emitted only when a pass becomes a new actionable snapshot in the current diagnostics generation.

- Repeated tool results with unchanged diagnostics stay silent.
- All new warnings and errors for one resource in one processing event produce at most one summary notification, never one notification per item.
- The summary names the counted level, the diagnostic codes, and `/stacked-context status` for detail.
- Informational passes never notify.
- `ui.showWarnings` controls these notifications only.
  It never suppresses tool-result errors, recorded diagnostics, status, or explain output.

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
    "agentSkills": { "global": true, "local": true },
    "adapters": {
      "claude": { "global": null, "local": "packages/**/.claude" },
      "company": { "global": "$HOME/.company", "local": "**/.company" }
    }
  },
  "instructions": { "enabled": true, "maxFileBytes": 32768, "maxInjectionBytes": 65536, "maxVisibleBytes": 65536 },
  "rules": { "enabled": true, "maxBundleBytes": 65536 },
  "ui": { "showWarnings": true }
}
```

Merging rules:

- Adapter fields are independent: an absent field inherits, `null` or a blank string disables that channel, and a non-empty string overrides.
- `skills.agentSkills.global` and `skills.agentSkills.local` are booleans with feature-switch consent: a project can disable a channel but never re-enable a globally disabled one.
- Feature switches use `global && project`, so a project can disable a feature but never re-enable a globally disabled one.
- Budgets select the smallest configured value; every budget is an integer from 1 through 1048576 bytes.
- `discovery.rootPatterns` replaces the list atomically, while `discovery.additionalIgnorePaths` appends.
- `ui.showWarnings` is global-only.
- An unsupported `version`, an unknown field, or an invalid field type is reported per field without discarding unrelated valid settings.
- Persistence is delegated to `pi-extension-settings-tui`, which owns atomic writes, size limits, and symlink refusal.

## Project trust

Project settings are read only when Pi reports the project as trusted through `ctx.isProjectTrusted()`.
An untrusted project keeps the global configuration, and the extension records that the project layer was not loaded.
Project settings cannot raise a global budget, re-enable a disabled feature, or change user-level `ui` settings.

## Reload

Native `/reload` reconstructs configuration and candidates from disk.
It also clears cached instruction snapshots and their visible bookkeeping, and persists a reset generation, so the next read captures current source content and a resume that follows reload cannot restore replaced snapshots.
Active rule scopes are re-read with stable references, and their pointers are reconciled against the rebuilt transcript.
Diagnostics history also starts a new generation without resetting unrelated session state.
There is no extension reload command and no filesystem watcher; every discovery pass recomputes its result, so added directories appear and removed directories disappear after reload.
The extension does not reload itself after a settings save.
Pi's `ctx.reload()` replaces every extension, skill, prompt, theme, and context file, and Pi exposes no scoped reload.
Skills can only change through native `resources_discover`, so refreshing instructions and rules alone would leave skills inconsistent; the save notice therefore keeps pointing at native `/reload`.

## Diagnostics

Each discovery pass collects diagnostics for settings problems, adapter values, workspace root and ignore policy, unreadable scan directories, missing or unreadable candidates, glob evaluation failures, duplicates, and candidates outside the workspace.
Sensitive environment values are never printed; a missing variable is reported by name only.
Instruction handling adds diagnostics for the native versus extension-managed range, the selected candidate per directory, content hashes and the compact/reload generation, re-additions caused by lost visibility, and rejected atomic additions with budget usage.
Rule handling adds diagnostics for the workspace root and scope, the scope reference and content hash, every selected source, skipped conditional files, unreadable rule directories or outside-workspace sources, and budget failures.

A normally absent `AGENTS.override.md`, `AGENTS.md`, or `CLAUDE.md`, and a normally absent `.agents/rules` or `.claude/rules` directory, are non-events.
They produce no diagnostic, no persisted history entry, and no notification, and removal after an earlier pass is equally silent.
A stat, read, or permission failure on an existing source stays fail-closed and reports an actionable diagnostic instead of falling back or skipping silently.

Actionable warnings and errors therefore come from real problems such as an unreadable or rejected settings file, an invalid field or adapter value, an unset environment variable in a global adapter, an unsafe local glob, an unreadable scan directory, a candidate outside the workspace, an unreadable instruction source, an exceeded instruction or rule budget, and a rejected atomic instruction addition.
Warnings and errors raised while handling a tool result are summarized to the user when `ui.showWarnings` is enabled.
`/stacked-context status` and `/stacked-context explain <path>` render the same structured diagnostics read-only, including recorded warning and error snapshots from the current branch.

## Support matrix

| Area | Status |
| --- | --- |
| Configured skill discovery (`resources_discover` / `skillPaths`) | Released in the `1.0.0` milestone |
| Shared configuration: adapters, root patterns, ignores, budgets, trust | Released in the `1.0.0` milestone |
| Agent Skills sources and declared-only adapters | Released in the `2.0.0` milestone |
| Directory instructions (`AGENTS.md` / `CLAUDE.md` injection) | Released in the `1.1.0` milestone |
| Additive rule packs (`.agents/rules`, `.claude/rules`) | Released in the `1.2.0` milestone |
| `/stacked-context settings`, `/stacked-context status`, `/stacked-context explain <path>` | Released in the `1.3.0` milestone |
| Subcommand argument completion for `/stacked-context` | Local draft awaiting operator `pi -e` acceptance; not published |
| Settings dialog and provenance display | Released in the `1.3.0` milestone |
| Diagnostics persistence and cross-resource hardening | Released in the `1.3.0` milestone |
| Compact status, notification grouping, and silent normal absence | Released in the `2.1.0` milestone |
| Nested adapter editor and channel editing in the settings dialog | Local draft awaiting operator `pi -e` acceptance; not published |
| Repository text policy check (`npm run check:text`) | Available for contributors |

## Compatibility

| Component | Verified baseline | Notes |
| --- | --- | --- |
| Pi extension API | `@earendil-works/pi-coding-agent` `^1.8.0` development baseline | Published peer range stays `*` because Pi supplies the host package |
| `pi-extension-settings-tui` | `0.9.1` | Owns the settings dialog and hardened persistence |
| `pi-context-prune` | `3.2.0` with `pruneOn: "agent-message"` | Compatibility fixtures execute the installed package's prune filter and branch capture |
| `pi-subdir-context` | `1.1.7` | Native cwd boundary verified from the published package source |

`pi-context-prune` is a development-only fixture; it is not a runtime dependency.
`pi-subdir-context@1.1.7` declares a Pi peer range below this extension's `1.8.0` baseline, so its boundary is verified from source instead of installing it next to the required Pi version.
No extension depends on another extension being installed.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Project settings have no effect | Pi reports the project as untrusted; trust the project or move the setting to the global file |
| A feature stays disabled | `global && project` merging; a project cannot re-enable a globally disabled feature |
| A budget change does nothing | Effective budgets select the smallest configured value; run native `/reload` after editing |
| Settings edits do not change resources | Run Pi's native `/reload`; the editor's Reload action only reloads its form |
| Settings file rejected | The library refuses symlinked paths, files above 64 KiB, and conflicting concurrent edits |
| `explain` reports no candidates | The target is outside the session cwd, or no instruction file exists in the extension-managed range |
| A rule body is summarized away | Call `stacked_context_rules` again with the unchanged Scope-Ref |
| Skill roots are missing | Check `/stacked-context status` for missing variables, unreadable directories, outside-workspace candidates, or an adapter that was never declared |
| A `project` adapter field is rejected | Replace it with `local`; version 2.0.0 has no compatibility reader |
| A custom adapter is not discovered | Open `/stacked-context settings`, select `Adapters`, and add the name with at least one channel, or declare it in `settings.json` |
| A diagnostic stops notifying | Only a newly changed actionable snapshot notifies; run `/stacked-context status` for the recorded summary |
| A missing `AGENTS.md` reports nothing | Normal absence is a non-event by design; trust a project or create the file when you expect instructions |

## Known unexecuted checks

- Symlink tests report a platform skip when the operating system cannot create symlinks for the test user; they are never counted as passes.
- Windows drive, UNC, and case-folding behavior is covered by pure string and unit tests on every platform, so no Windows GitHub Actions runner is used.
- `pi-subdir-context@1.1.7` is inspected from its published source rather than executed because of its older Pi peer range.

## Security boundaries

- Project settings are never read for an untrusted project.
- Project patterns, root markers, and ignore patterns reject absolute, drive, UNC, parent-escape, wildcard-only, and negated forms.
- Discovery uses `path.relative()` containment, never string prefixes, and never follows directory symlinks into a recursive cycle.
- Skill files, instruction files, and rule files are never executed; frontmatter is not evaluated.
- Rule files that resolve outside the workspace are skipped, and project settings cannot raise global budgets or override the user-level warning setting.
- Adapter declarations affect skill discovery only; they never change `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, or rule-pack discovery.

## Development

Requires Node.js 22.19 or newer.
Push CI runs `npm run check` on Ubuntu with Node 22, 24, and 26; it stays limited to pushes on `master` and declares no Windows runner.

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
