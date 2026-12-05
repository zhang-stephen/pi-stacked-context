---
title: Directory Instructions via Tool-Result Context
status: in-progress
plan: ../plans/2026-12-05-resource-pipelines.md
---

# Directory Instructions via Tool-Result Context

- Project: `pi-stacked-context`
- Scope: `AGENTS.md`, `AGENTS.override.md`, and `CLAUDE.md`
- Reference implementation: `pi-subdir-context@1.1.7`

## 1. Purpose

Extend Pi's native directory-instruction behavior to deeply nested directories by appending newly applicable instruction content to the file-read tool result that caused discovery.

This follows the proven injection channel used by `pi-subdir-context`, while adding visibility-aware deduplication, prune recovery, refresh boundaries, and explicit budgets.

## 2. Scope boundary

This specification covers only:

```text
AGENTS.override.md
AGENTS.md
CLAUDE.md
```

It does not cover:

- `.agents/rules` or `.claude/rules`; see `docs/superpowers/specs/2026-12-05-rules.md`.
- Skills; see `docs/superpowers/specs/2026-12-05-skills.md`.
- `SYSTEM.md` or `APPEND_SYSTEM.md`.
- Arbitrary Markdown files.

## 3. Reference behavior

`pi-subdir-context@1.1.7` performs the following:

1. Observe a successful `read` tool result.
2. Walk from the file's parent directory toward the search root.
3. Select `AGENTS.override.md`, then `AGENTS.md`, then `CLAUDE.md` per directory.
4. Append full source content to the triggering read result.
5. Deduplicate source paths for the rest of the session.

This specification adopts steps 1-4. Session-only deduplication is replaced with model-visibility-aware deduplication so pruned instructions can be introduced again by a later read.

## 4. Core model

```text
Native Pi: global instructions and workspace-root -> cwd context chain
Extension: cwd-descendant instructions discovered by successful reads
Injection: additional text content on the triggering read tool result
Deduplication: source is skipped only while already model-visible
Pruning: instruction text leaves context together with its read tool result
Recovery: a later relevant read appends the cached snapshot again
Refresh: compaction or explicit reload, not ordinary source edits
System prompt: unchanged
```

Instruction files are not additive rule packs and are not returned by `stacked_context_rules`.

## 5. Goals

- Preserve native Pi instructions without duplication.
- Present nested instructions directly beside the file content whose scope required them.
- Keep the system prompt and earlier history stable.
- Allow `pi-context-prune` to reclaim instruction content naturally.
- Re-inject a cached instruction snapshot on a later read only when it is no longer model-visible.
- Support multiple directory branches without semantic priority handling.
- Bound visible extension-added instruction bytes and forbid silent truncation.

## 6. Non-goals

- Semantic conflict detection, scoring, or resolution.
- Declaring deeper instructions to override broader instructions.
- Modifying `systemPromptOptions.contextFiles`.
- Sending full instructions as custom user-role messages.
- A separate instruction-loading tool or scope-hash API.
- Triggering discovery from write/edit before a file has been read.
- Automatic refresh after ordinary source edits.
- Filesystem watchers or eager workspace-wide instruction scans.
- Parsing bash commands to infer paths.
- Guaranteed model compliance with scopes or natural-language instructions.

## 7. Definitions

### Workspace root

The nearest ancestor selected by `discovery.rootPatterns`, defaulting to `.git` and `.repo` markers. If no marker matches, session cwd is the workspace root. Root selection and configuration are defined in `docs/superpowers/specs/2026-12-05-configuration.md`.

### Target directory

The parent directory of a successfully read file.

The target must be session cwd or one of its descendants. Reads outside cwd do not activate extension-managed instructions.

### Native instruction range

Global instructions and the workspace-root-to-cwd chain already loaded by Pi.

Native entries are excluded from extension additions.

### Extension instruction range

Directories strictly below cwd on the path from cwd to the target directory, inclusive of the target directory.

For cwd `repo/A/B` and target `repo/A/B/C/D/F.py`:

```text
Native: repo -> repo/A -> repo/A/B
Extension: repo/A/B/C -> repo/A/B/C/D
```

### Instruction snapshot

A source path, normalized scope, content snapshot, and content hash retained by the extension until compaction or reload.

Snapshots allow re-injection after prune without implicitly refreshing modified files.

## 8. Candidate selection

For each extension-managed directory, inspect:

```text
AGENTS.override.md -> AGENTS.md -> CLAUDE.md
```

Select at most one existing candidate per directory using this fallback order.
A candidate that exists but cannot be inspected stays selected instead of falling back, so the read attempt reports it as unreadable and rejects the atomic addition; only a path proven absent continues the fallback order.

This is deterministic candidate selection compatible with Pi's native file model, not semantic priority management.

Additive `.agents/rules` and `.claude/rules` files are never included.

## 9. Discovery and injection

On a successful `read` tool result:

1. Extract and canonicalize the file path from structured input.
2. Validate that the file is inside session cwd.
3. Walk from its parent directory toward cwd.
4. Select instruction candidates in each extension-managed directory.
5. Reverse the discovered list into cwd-to-target order.
6. Exclude native entries and currently model-visible source snapshots.
7. Read and cache missing source snapshots.
8. Validate the complete addition against budgets.
9. Append instruction text blocks to the same read tool result.

Conceptual result:

```markdown
[Original F.py read output]

Loaded subdirectory context from A/B/C/AGENTS.md
Scope: A/B/C/**
Content-SHA256: ...

[Complete AGENTS.md content]

Loaded subdirectory context from A/B/C/D/E/AGENTS.override.md
Scope: A/B/C/D/E/**
Content-SHA256: ...

[Complete AGENTS.override.md content]
```

The triggering read result and its additions share one tool result. No additional model turn or custom message is required.

If the read itself targets an instruction file, its direct content serves as that source's visible representation; the extension must not append the same file to its own result.

## 10. Visibility-aware deduplication

Session-only statements such as "this source was injected once" are insufficient because pruning can remove the read result.

The extension tracks two distinct states:

```text
Known snapshot: extension has cached this source and content
Visible snapshot: a tool result containing this source is currently model-visible
```

### 10.1 Visibility reconciliation

At the final pre-provider context stage, inspect extension-owned metadata on visible read tool results and reconcile visible source IDs.
A block counts only when its source ID and `Content-SHA256` both equal the snapshot the branch currently knows, so a stale, malformed, or other-generation block never suppresses the current snapshot.

This stage performs bookkeeping only. It must not insert, replace, or restore messages.

### 10.2 Re-injection after prune

When a later relevant read occurs:

- If a source snapshot is still visible, omit it from the new result.
- If it is known but no longer visible, append the cached snapshot again.
- If it is unknown, read it from disk and cache it.

This avoids both unconditional repetition and the reference plugin's inability to reintroduce pruned content.

## 11. Interaction with `pi-context-prune`

The local verified baseline is `pi-context-prune@3.2.0` with `pruneOn: "agent-message"`.

Because instructions are part of a read tool result:

- They remain available throughout the current agent run before pruning.
- After a final text response, the pruner may summarize and remove the complete read result, including appended instructions.
- The original read result remains in the pruner's session-backed index.
- A prune summary may expose a `tN` reference usable with `context_tree_query`.
- A later relevant read appends the cached instruction snapshot again when visibility reconciliation shows it is missing.

No automatic full-context reinsertion is performed after pruning.

## 12. Multiple files and scopes

Reading two files in one directory can reuse the same known snapshots, but identical source content is not appended twice while it remains visible.

Reading files in different branches may produce separate read-result additions:

```text
A/B/C/D/E/F.py -> C/D/E instruction chain
A/B/X/Y.py     -> X/Y instruction chain
```

Scope labels are derived from source directories and attached beside the triggering file content. This provides strong contextual proximity but remains soft model guidance rather than mechanical enforcement.

No branch is described as overriding another.

## 13. Refresh and lifecycle

### Ordinary activity

Known snapshots are reused even if their source files change. Ordinary reads do not refresh already known snapshots.

### Compaction or explicit reload

1. Clear known and visible extension-owned instruction snapshots.
2. Clear pending additions and bookkeeping for the old context.
3. Persist a reset entry at the new generation, so a resume that follows before any new read cannot restore snapshots from the replaced context.
4. Rediscover lazily on subsequent reads.
5. Read current source content during that rediscovery.

### Resume and tree navigation

Persist known snapshots and branch-local bookkeeping so resume does not depend solely on process memory. Reconcile actual visibility at the next provider request; do not assume a historical tool result is still model-visible.

## 14. Token and byte budgets

Default limits for extension-added instruction text:

| Limit | Default |
| --- | ---: |
| Single instruction file | 32 KiB |
| Complete addition to one read result | 64 KiB |
| Aggregate model-visible extension additions | 64 KiB |

All are configurable through the layered budget rules in `docs/superpowers/specs/2026-12-05-configuration.md`. Native Pi context is reported separately.

### Atomic additions

The newly required chain for a read result is accepted or rejected as one unit. Partial ancestor-chain injection is forbidden.

### No silent truncation

Oversized content must produce a visible diagnostic identifying the source and exceeded budget. It must not be silently shortened or represented as complete.

### Visibility-based accounting

Pruned additions no longer count against the model-visible aggregate budget. Known snapshots may remain in extension persistence without consuming prompt tokens.

This specification does not block writes based solely on instruction budget because v1 activates instructions through reads rather than write preflight.

## 15. Cache behavior

- The native system prompt remains unchanged.
- Instructions append to new tool results at the conversation tail.
- Existing messages are never rewritten by the extension.
- A source already visible is not repeated by another read.
- Visibility reconciliation does not alter the request.
- Pruning intentionally changes the available prefix to reduce future context.

Provider-specific cache hits are not guaranteed, but discovery itself does not rebuild an early system-prompt prefix.

## 16. Persistence and safety

Persist branch-local state with `pi.appendEntry()` or equivalent:

- Source path and stable source ID.
- Normalized scope.
- Content snapshot and hash.
- Known/visible bookkeeping and revision.

Compaction and reload persist their entry with `reset: true`; ordinary snapshot and direct-read entries do not.
Restoring a branch normalizes each persisted payload and ignores malformed snapshots, source IDs, and direct-read pairs, while a reset entry still bounds its generation.

Safety requirements:

- Targets must remain inside session cwd.
- Discovery stops at cwd for extension-managed instructions; ancestors remain Pi-native.
- Recursive symlink traversal is not used.
- Source content is text and is never executed.
- No network or other harness process is used.

## 17. Diagnostics

Diagnostics must report:

- Native versus extension-managed ranges.
- Selected candidate for each directory.
- Known and visible source snapshots.
- Triggering read tool-call IDs.
- Re-injections caused by lost visibility.
- Content hashes and compact/reload generation.
- Budget usage and rejected atomic additions.
- Direct reads of instruction files used as visible representations.

## 18. Acceptance criteria

### Reference-compatible discovery

Reading `A/B/C/D/E/F.py` appends every applicable instruction file from `A` through `E` in outer-to-inner order, excluding Pi-native entries.

### Stable system prompt

Discovery changes only the triggering read result and never modifies system-prompt context files.

### Visible deduplication

A second relevant read while the first augmented result remains visible does not repeat the same source.

### Prune recovery

After the first augmented read result is pruned, a later relevant read appends the cached source snapshot again without rereading it for refresh.

### No automatic refresh

A changed source file keeps its old known snapshot until compact or reload.

### Compact refresh

After compact, the next relevant read discovers current source content and a new content hash.

### Direct instruction read

Reading an `AGENTS.md` file does not append that same file to its own output.

### Budget overflow

An oversized atomic addition is rejected with diagnostics and never silently truncated.

### Multiple branches

Instructions from sibling branches retain separate scope labels and no semantic priority statements.

## 19. Explicitly rejected designs

- Treating `AGENTS.md` as a `.claude/rules`-style rule pack.
- Mutating system-prompt `contextFiles` whenever a directory is discovered.
- Sending full instructions as permanent custom messages.
- Returning instructions from `stacked_context_rules`.
- Assuming an injected source remains visible for the entire session.
- Automatically restoring every pruned instruction before every request.
- Silently truncating instruction content.
- Claiming guaranteed model adherence to scope labels.
