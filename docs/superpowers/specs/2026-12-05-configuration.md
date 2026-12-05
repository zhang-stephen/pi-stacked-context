---
title: Configuration, Layering, and Shared Discovery
status: in-progress
plan: ../plans/2026-12-05-resource-pipelines.md
---

# Configuration, Layering, and Shared Discovery

- Project: `pi-stacked-context`
- Applies to: `2026-12-05-skills.md`, `2026-12-05-instructions.md`, and `2026-12-05-rules.md`

## 1. Purpose

Define zero-config defaults, layered user/project settings, reusable skill directory adapters, repository-root patterns, shared ignores, resource budgets, and settings UI behavior.

Configuration must not introduce a second path engine, glob engine, trust model, settings framework, or reload mechanism.

## 2. Reuse before implementation

The implementation MUST prefer existing maintained capabilities:

| Concern | Required implementation source |
| --- | --- |
| Filesystem paths | `node:path` |
| Filesystem access and real paths | `node:fs` / `node:fs/promises` |
| Content hashing | `node:crypto` |
| Settings schema, layering, persistence, and dialog | Direct dependency on `pi-extension-settings-tui` |
| Project trust | `ctx.isProjectTrusted()` |
| Project glob matching | Direct dependency on a maintained glob package, preferably `tinyglobby` after compatibility review |
| Resource reload | Pi native `/reload` and `resources_discover` |
| Settings persistence | The settings library's atomic store |

The project must not rely on another extension happening to install a dependency.

Custom implementations are justified only when these APIs cannot express required behavior. In particular, do not hand-write:

- Windows/POSIX path conversion.
- Globstar matching.
- A settings dialog or atomic settings store.
- A parallel project-trust mechanism.
- A `/stacked-context reload` command.

## 3. Configuration files

```text
Global:
~/.pi/agent/stacked-context/settings.json

Project:
<cwd>/.pi/stacked-context/settings.json
```

The project path follows the settings library and Pi's cwd-based trust model. It is not silently relocated to an ancestor repository root.

Loading order:

```text
Built-in defaults
-> global settings
-> trusted project settings
-> effective settings
```

Project settings are read and applied only when:

```ts
ctx.isProjectTrusted() === true
```

If an untrusted project settings file exists, ignore it and report that it was not loaded.

No configuration files are required for normal use.

## 4. Effective configuration shape

```json
{
  "version": 1,

  "discovery": {
    "rootPatterns": [".git", ".repo"],
    "additionalIgnorePaths": []
  },

  "skills": {
    "enabled": true,
    "adapters": {
      "agents": {
        "global": "$HOME/.agents",
        "project": "**/.agents"
      },
      "claude": {
        "global": "$HOME/.claude",
        "project": "**/.claude"
      },
      "opencode": {
        "global": "$HOME/.config/opencode",
        "project": "**/.opencode"
      },
      "dsh": {
        "global": "${DSH_HOME:-~/.dsh}",
        "project": "**/.dsh"
      }
    }
  },

  "instructions": {
    "enabled": true,
    "maxFileBytes": 32768,
    "maxInjectionBytes": 65536,
    "maxVisibleBytes": 65536
  },

  "rules": {
    "enabled": true,
    "maxBundleBytes": 65536
  },

  "ui": {
    "showStatus": true,
    "showWarnings": true
  }
}
```

`version` is the configuration schema version, not the npm package version.

## 5. Layer merge rules

### 5.1 Adapter objects

Adapters merge by adapter name and then by field.

For each field independently:

```text
Field absent: inherit the previous layer
null: disable that field
Empty or whitespace-only string: disable that field
Non-empty string: override the previous layer
```

The same rules apply between defaults and global settings, and between global and trusted project settings.

Example:

```json
// Effective global adapter
{
  "claude": {
    "global": "$HOME/.claude",
    "project": "**/.claude"
  }
}
```

```json
// Trusted project override
{
  "claude": {
    "global": null,
    "project": "packages/**/.claude"
  }
}
```

Effective project adapter:

```json
{
  "claude": {
    "global": null,
    "project": "packages/**/.claude"
  }
}
```

To disable both discovery channels for an adapter, set both fields to null.

### 5.2 Feature switches

`skills.enabled`, `instructions.enabled`, and `rules.enabled` are combined as:

```text
effective = global && project
```

A project can disable a feature for itself but cannot re-enable a feature the user globally disabled.

### 5.3 Budgets

Effective budgets are the smallest configured value:

```text
effective = min(default, global, project)
```

Every budget also has a schema-level upper bound. Attempts to exceed the global budget in project settings are clamped and diagnosed.

### 5.4 Root patterns

`discovery.rootPatterns` is an atomic array override. A trusted project may replace the global list.

An empty array means no upward root search; cwd becomes the workspace root.

### 5.5 Ignore paths

`discovery.additionalIgnorePaths` values are additive:

```text
effective ignores = built-in ignores + global additions + project additions
```

Additional ignore settings cannot remove built-in safety ignores.

### 5.6 UI settings

UI settings are global-only. Project settings cannot hide warnings or alter the user's status display.

## 6. Skill adapters

### 6.1 Adapter names

An adapter name is an arbitrary stable identifier used for layering, diagnostics, and deduplication.

Names do not invoke harness-specific behavior. Adding an adapter adds directory discovery only.

### 6.2 `global`

A global value identifies one user-level harness directory or skill directory.

Processing:

1. Expand supported home/environment forms without invoking a shell.
2. Resolve with `path.resolve()`.
3. If the resolved basename is `skills`, use it directly.
4. Otherwise append `skills` with `path.join()`.
5. Validate existence and readability.
6. Canonicalize with `realpath` for deduplication.

Examples:

```text
$HOME/.claude                  -> $HOME/.claude/skills
$HOME/.claude/skills           -> $HOME/.claude/skills
${DSH_HOME:-~/.dsh}            -> ${DSH_HOME:-~/.dsh}/skills
C:\Users\me\.claude           -> C:\Users\me\.claude\skills
C:/Users/me/.claude/skills    -> C:/Users/me/.claude/skills
```

Environment expansion is limited to documented forms. No shell command is evaluated.

### 6.3 `project`

A project value is a glob pattern evaluated from workspace root, regardless of the current cwd depth.

It is never resolved relative to `~/.pi/agent` or the global settings file.

Examples with root `repo` and cwd `repo/A/B`:

| Pattern | Meaning |
| --- | --- |
| `.claude` | Match only `repo/.claude`, then use its `skills` child |
| `.claude/skills` | Match only `repo/.claude/skills` directly |
| `**/.claude` | Match `.claude` at every depth, including root |
| `packages/*/.claude` | Match one module level below `packages` |
| `packages/**/.claude` | Match any depth below `packages` |

For every matched directory:

- If its basename is `skills`, return it directly.
- Otherwise return its `skills` child.

The pattern is anchored at workspace root. Changing cwd within the same workspace does not re-anchor it.

### 6.4 Pattern and result safety

Project patterns must:

- Be relative, not absolute filesystem paths or drive/UNC paths.
- Not escape through `..`.
- Not start with a glob negation `!`, which the glob library routes to the ignore list.
- Contain literal path text: a pattern whose text is only wildcards and classes, such as `**` or `?*`, is rejected because it matches every directory.
- Match directories only.
- Include dot-directories needed by the adapter.
- Avoid following directory symlinks during recursive discovery.
- Respect built-in and additional ignores.

Filesystem results remain native platform paths. No blanket slash replacement is performed.

## 7. Node and glob responsibility boundary

`node:path` does not expand glob patterns. Responsibilities are explicitly separated:

```text
Glob library: match project patterns below workspace root
node:path: resolve, join, normalize, compare, and append skills
node:fs: stat, read, and realpath
Pi: consume final skillPaths
```

A typical project match uses options equivalent to:

```ts
{
  cwd: workspaceRoot,
  absolute: true,
  onlyDirectories: true,
  followSymbolicLinks: false,
  dot: true
}
```

After matching, ordinary paths are passed directly to Node APIs. No custom separator conversion or path-segment matcher is introduced.

Workspace containment uses `path.relative()` and `path.isAbsolute()`, not string-prefix checks.

## 8. Root patterns

Default:

```json
{
  "discovery": {
    "rootPatterns": [".git", ".repo"]
  }
}
```

Algorithm:

1. Begin at session cwd.
2. At each ancestor, test whether any root pattern matches an existing file or directory entry.
3. Select the nearest matching directory as workspace root.
4. If no marker matches, use cwd.
5. Never continue above the selected root for workspace discovery.

Root patterns match marker basenames, not arbitrary paths. They may use glob syntax but must not contain path separators, absolute paths, or `..`.

Overly broad patterns such as a lone `*` are rejected with diagnostics.
A pattern is overly broad when removing the `*` and `?` wildcards leaves no letter or digit, which rejects `*`, `**`, `?*`, `[!.]*`, and `{,.*}*` while accepting the default `{.git,.repo}` alternation.

`.git` may be a file or directory, supporting worktrees and submodules. `.repo` receives the same file-or-directory treatment.

Root patterns control skills and additive rules discovery boundaries. Instructions below cwd stop at cwd; instructions above cwd remain Pi-native.

## 9. Ignore behavior

Built-in project scan ignores include:

```text
.git
node_modules
dist
build
out
target
coverage
.next
.turbo
```

`additionalIgnorePaths` adds repository-relative directory patterns for generated or vendor trees.
An additional ignore pattern must contain literal path text and must not start with a glob negation `!`; otherwise it is rejected with a diagnostic instead of pruning the whole scan.

Ignore matching uses the selected glob library and native paths. It does not involve user-written shell commands.

Explicit user-level global candidates are not removed by project ignore patterns. Physical-path deduplication still applies.

## 10. Budgets

Default values:

```json
{
  "instructions": {
    "maxFileBytes": 32768,
    "maxInjectionBytes": 65536,
    "maxVisibleBytes": 65536
  },
  "rules": {
    "maxBundleBytes": 65536
  }
}
```

Every budget is an integer from 1 through 1048576 bytes. Non-integer or below-minimum values are treated as unset with a field diagnostic; values above the ceiling are clamped to 1048576 and diagnosed. Layer merging still selects the smallest valid configured value.

These values configure the hard limits defined in the instructions and rules specifications. They do not enable silent truncation.

Changing a budget does not retroactively rewrite history. Full reconstruction occurs on native `/reload` or compaction according to each resource specification.

## 11. Settings UI and commands

Use `pi-extension-settings-tui` for Global/Project editing and provenance display.

Project editing is disabled when the project is untrusted.

Only these extension commands are defined:

```text
/stacked-context settings
/stacked-context status
/stacked-context explain <path>
```

There is no extension reload command.

### Settings save behavior

The settings library's Reload action reloads settings from disk for its editor state; it is not Pi's resource `/reload`.

After saving:

- Safe in-memory checks may use the new effective configuration for subsequent operations.
- The UI must state that native `/reload` is required for full resource rediscovery and reconstruction.
- No automatic filesystem watcher is introduced.

Users invoke Pi's native command directly:

```text
/reload
```

## 12. Invalid configuration

- Missing file: use inherited values.
- Malformed JSON: retain other valid layers and show a clear diagnostic.
- Unknown fields: ignore with a warning for forward/backward compatibility.
- Invalid field types: treat that field as unset and retain the inherited value.
- Invalid project trust: do not read project settings.
- Invalid or unsafe path patterns: reject the field and diagnose it.
- Unsupported configuration version: do not guess semantics; use safe defaults and report the mismatch.

Settings writes use the library's atomic persistence, permission protections, symlink refusal, size limits, and conflict handling.

## 13. Diagnostics

`status` displays effective values and their provenance:

```text
Default
Global
Project
Disabled by global policy
Clamped by budget policy
Ignored because project is untrusted
```

Adapter diagnostics include:

- Adapter name.
- Raw and effective global/project values.
- Disabled fields.
- Workspace root and matched root pattern.
- Matched harness directories and final skill roots.
- Ignored, missing, unreadable, and duplicate results.

Sensitive environment values are not printed merely because a path references them.

## 14. Acceptance criteria

### Zero configuration

With no settings files, built-in adapters and budgets operate without initialization.

### Identical global/project schema

Both layers accept `global` and `project` adapter fields. Project fields in global settings are evaluated from each workspace root, never from `~/.pi/agent`.

### Field-level override

Absent fields inherit; null and blank fields disable; non-empty fields override.

### Root-anchored project patterns

With root `repo` and cwd `repo/A/B`:

- `.claude/skills` matches only `repo/.claude/skills`.
- `**/.claude` matches root and nested `.claude/skills` directories.

### Optional skills suffix

Values ending in `skills` are used directly; other matched directories receive one `skills` child, never `skills/skills`.

### Native Windows paths

Windows absolute paths, forward slashes, backslashes, drive letters, and UNC paths supported by Node are handled without manual slash conversion. Project matches cannot escape through drive or UNC paths.

### Trust

Untrusted project settings cannot alter global paths, root patterns, adapters, budgets, or UI. Trusted project settings apply according to the merge rules.

### Root patterns

The nearest matching `.git` or `.repo` file/directory selects the root. An empty list keeps discovery at cwd.

### Reload

No extension reload command exists. Native `/reload` triggers complete rediscovery.

## 15. Explicitly rejected designs

- Different adapter schemas for global and project settings.
- Resolving project patterns relative to `~/.pi/agent`.
- Re-anchoring patterns at a nested cwd after workspace root was found.
- Implicitly treating `.claude` as `**/.claude`.
- Appending `skills` when the matched basename is already `skills`.
- Hand-written slash replacement or glob matching.
- Custom project trust or settings persistence.
- An extension-owned reload command.
- Project settings overriding a globally disabled feature or increasing a global budget ceiling.
