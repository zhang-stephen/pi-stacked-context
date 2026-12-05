# Skills Discovery and Native Pi Adaptation

- Project: `pi-stacked-context`
- Status: Accepted design specification
- Date: 2026-12-05
- Scope: Skills only

## 1. Purpose

Discover skill directories already maintained for other agent harnesses and expose them to Pi through Pi's native resource-discovery mechanism.

The extension discovers directories and returns paths. Pi owns everything after that boundary.

## 2. Core invariant

```text
Extension: locate skill roots -> adapt paths -> return skillPaths
Pi: scan -> parse -> deduplicate -> resolve names -> expose -> load -> use
```

The extension MUST NOT reimplement Pi's skill loader or another harness's skill semantics.

## 3. Goals

- Reuse existing local skills without copying or converting them.
- Discover skills from fixed, well-known harness directories.
- Discover `.agents/skills` and `.claude/skills` in nested project directories.
- Preserve relative resources referenced by `SKILL.md` by passing original paths to Pi.
- Recompute discovery on startup and `/reload`.
- Avoid submitting the same physical directory more than once per discovery pass.
- Provide useful discovery diagnostics.

## 4. Non-goals

- Parsing `SKILL.md` or its frontmatter.
- Implementing skill-name precedence, invocation, filtering, or activation.
- Directory-scoped skill activation. Discovered skills are session-level Pi skills.
- Reproducing harness-specific discovery algorithms or configuration semantics.
- Reading other harnesses' configuration files.
- Converting flat Markdown files or other non-native formats into skills.
- Copying, synchronizing, editing, or deleting source skills.
- Discovering prompts, themes, hooks, MCP servers, or executable actions.
- Network access, ACP integration, or starting another harness.

## 5. Definitions

### Skill root

A directory supplied to Pi as one entry in `resources_discover.skillPaths`.

The extension does not assume that every child of a skill root is valid. Pi decides what constitutes a valid skill below that root.

### Workspace root

The nearest ancestor selected by `discovery.rootPatterns`, defaulting to `.git` and `.repo` markers. If no marker matches, session cwd is the workspace root. See `specs/configuration.md`.

Project discovery starts at this root rather than at cwd. Consequently, skill roots in cwd's ancestors are included, while discovery never crosses the selected repository marker.

### Project skill root

A directory produced by an adapter's workspace-root-anchored `project` pattern.

Default patterns such as `**/.agents` and `**/.claude` match the harness directories at any depth; the adapter then appends `skills` unless the matched basename is already `skills`.

## 6. Directory adapters

Adapters are declarative path/pattern entries, not harness behavior emulators. Their complete schema, built-in values, layering, disabling semantics, and security rules are defined in `specs/configuration.md`.

Each adapter supports:

```ts
{
  global?: string | null;  // one user-level directory
  project?: string | null; // workspace-root-anchored glob
}
```

Both global and trusted project settings may define either field. A missing field inherits, while null or a blank string disables that channel.

The default adapters cover shared agents, Claude, OpenCode, and DSH directories. Custom adapter names add directory discovery only.

For every resolved or matched directory, the adapter uses it directly when its basename is `skills`; otherwise it appends one `skills` child. Thus `.claude` and `.claude/skills` are both accepted without producing `skills/skills`.

Project patterns are anchored at workspace root even when cwd is deeply nested. For example, `.claude` matches only the root harness directory, while `**/.claude` includes the root and every nested module.

Pi already discovers some `.agents/skills` locations itself. The extension does not need to reproduce or filter Pi's native discovery; physical-path deduplication by either layer must not change skill semantics.

## 7. Discovery algorithm

For each `resources_discover` event:

1. Read the event cwd and determine the workspace root using configured root patterns.
2. Expand enabled global adapter paths and resolve them with `node:path`.
3. Match enabled project adapter globs with the selected maintained glob library.
4. Append `skills` only when the resolved or matched basename is not already `skills`.
5. Discard candidates that do not exist or are not readable directories.
6. Resolve each remaining candidate with `realpath` where possible.
7. Deduplicate candidates using Node/native platform path semantics.
8. Sort the resulting paths deterministically.
9. Return native platform paths as `skillPaths`.

Sorting is for reproducibility only and MUST NOT be documented as skill-name precedence.

No skill files are read by this algorithm.

## 8. Recursive project scan boundaries

The project scan MUST:

- Use the shared glob implementation and ignore configuration from `specs/configuration.md` rather than a custom matcher.
- Stay inside the workspace root.
- Skip `.git` and common dependency/build directories, including `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, and `.turbo`.
- Support configurable additional ignored directory names or workspace-relative paths.
- Avoid recursively following directory symlinks, preventing cycles and unintended traversal outside the workspace.
- Treat unreadable directories as skipped discoveries and record diagnostics.
- Avoid failing the entire discovery pass because one candidate is invalid.

User-level candidates may themselves resolve through symlinks because they are explicit allowlisted roots rather than recursively traversed project entries.

## 9. Native Pi handoff

The extension returns discovered paths through:

```ts
pi.on("resources_discover", async (event) => {
  return {
    skillPaths: discoverSkillRoots(event.cwd),
  };
});
```

After handoff:

- Pi performs recursive discovery below each supplied root.
- Pi parses and validates `SKILL.md`.
- Pi controls duplicate names and explicit-path precedence.
- Pi exposes names, descriptions, and paths in the system prompt.
- Pi loads skill bodies and bundled resources when needed.

A skill discovered below `A/B` is not automatically specific to files below `A/B`.

## 10. Reload behavior

Startup and `/reload` perform a fresh discovery pass.

The extension must not retain a previous pass's path list when computing a new one. Consequently:

- New directories can be added.
- Removed directories disappear from the returned list.
- Renamed directories are treated as removal plus addition.
- Temporary read failures are reported and do not invent deletions in extension-owned state.

Any resulting changes to Pi's native skill index may invalidate prompt caches. No incremental skill-index mutation is attempted during an agent run.

## 11. Diagnostics

Diagnostics must be able to report:

- Adapter name and candidate path.
- Whether a candidate was found, missing, ignored, unreadable, or duplicated.
- Canonical path returned to Pi.
- Scan root and ignored project directories.
- Discovery duration and candidate counts.

Diagnostics describe discovery only. They must not imply that the extension knows which skill Pi will select for a task.

## 12. Security and trust

- Discovery is local and read-only.
- The extension does not execute skill files, hooks, frontmatter commands, or bundled scripts.
- The extension does not fetch remote resources.
- Project scanning does not escape through recursive symlinks.
- Pi's native resource trust and rendering behavior remains authoritative after handoff.

## 13. Acceptance criteria

### Fixed directories

- Existing user-level candidates are returned exactly once.
- Missing candidates do not produce errors.
- Environment-based home overrides are expanded correctly.

### Nested projects

Given:

```text
repo/.claude/skills
repo/A/.agents/skills
repo/A/B/C/.claude/skills
```

a scan with cwd `repo/A/B` returns all three existing project roots, including the two above cwd, subject to ignore configuration.

With cwd `repo/A/B` beneath a `.repo` marker at `repo`, discovery likewise starts at `repo` rather than `repo/A/B`.

### Native ownership

- The extension never parses `SKILL.md`.
- Returned paths remain original physical skill roots.
- A nested skill has session-wide availability through Pi, not file-scoped activation.

### Robustness

- Symlink cycles do not hang discovery.
- Ignored dependency directories are not traversed.
- One unreadable candidate does not suppress unrelated candidates.
- Two names resolving to the same physical root are returned once.

### Reload

- Adding a candidate and calling `/reload` adds it to the next result.
- Removing a candidate and calling `/reload` omits it from the next result.

## 14. Explicitly rejected designs

- Reimplementing each harness's skill discovery and priority rules.
- Parsing skill metadata to build an extension-owned skill registry.
- Copying external skills into `.pi/skills`.
- Automatically invoking skills based on the file being edited.
- Injecting or restoring skill bodies after context pruning. Pi's native skill index remains the entry point for reading a skill again.
