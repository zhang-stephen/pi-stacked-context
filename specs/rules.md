# Additive Rule Packs with Prunable Tool Results

- Project: `pi-stacked-context`
- Status: Accepted design specification
- Date: 2026-12-05
- Scope: `.agents/rules` and `.claude/rules`

## 1. Purpose

Discover additive Markdown rule packs along a target directory's ancestor chain, expose them through a stable scope reference, and allow their bodies to be pruned and explicitly restored without losing the original content.

This specification does not cover `AGENTS.md`, `AGENTS.override.md`, or `CLAUDE.md`; those are instruction context files governed by `specs/instructions.md`.

## 2. Core model

```text
Rules: additive Markdown rule packs, separate from instruction context files
Discovery: workspace root -> target directory, including ancestors above cwd
Scope pointer: lightweight custom message
Rule body: stacked_context_rules tool result
Pruning: body may be summarized and removed; pointer and call arguments remain
Authority: extension-owned in-memory/session-persisted bundle table
Refresh: compaction or explicit reload
Recovery: explicit tool call by scope reference or directory
```

The extension does not automatically reinsert pruned rule bodies.

## 3. Goals

- Reuse `.agents/rules/**/*.md` and `.claude/rules/**/*.md` from ancestor directories.
- Support deeply nested targets without scanning unrelated branches.
- Reuse one bundle for files sharing a parent directory.
- Preserve bodies independently of model-visible tool results.
- Cooperate with `pi-context-prune` instead of defeating its token savings.
- Provide stable recovery after pruning, compaction, resume, and tree navigation.
- Avoid semantic conflict resolution and priority management.

## 4. Non-goals

- Discovering or injecting `AGENTS.md`, `AGENTS.override.md`, or `CLAUDE.md`.
- Native `contextFiles` injection for additive rule packs.
- Semantic conflict detection, priority scoring, or deeper-scope override claims.
- Automatic refresh after ordinary source edits.
- Automatic full-body restoration before every provider request.
- Filesystem watchers or eager workspace-wide rule scans.
- Parsing bash commands for touched paths.
- Executing rule frontmatter, hooks, or scripts.
- Guaranteed model compliance with rule contents or scope labels.
- ACP integration, network access, or harness process execution.

## 5. Definitions

### Workspace root

The nearest ancestor selected by `discovery.rootPatterns`, defaulting to `.git` and `.repo` markers. If no marker matches, session cwd is the workspace root. Root selection and configuration are defined in `specs/configuration.md`.

The nearest marker wins when nested markers exist. Discovery never crosses that root.

### Target directory

For a file operation, its parent directory. For a directory operation, the directory itself.

Targets must be session cwd or its descendants. Ancestor rule discovery above cwd is allowed only because those ancestors belong to the validated target's chain.

### Rule discovery range

Every directory from workspace root through the target directory, inclusive.

For cwd `repo/A/B` and target `repo/A/B/C/D/F.py`, inspect:

```text
repo/{.agents,.claude}/rules
repo/A/{.agents,.claude}/rules
repo/A/B/{.agents,.claude}/rules
repo/A/B/C/{.agents,.claude}/rules
repo/A/B/C/D/{.agents,.claude}/rules
```

Do not inspect unrelated siblings or directories above `repo`.

### Scope

The normalized workspace-relative target directory, never a filename.

Examples:

```text
.
A/B
A/B/C/D
```

### Rule bundle

The complete additive rule-pack content applicable to one scope:

```ts
interface RuleBundle {
  scope: string;
  scopeRef: string;
  contentHash: string;
  sources: RuleSource[];
  content: string;
}
```

Instruction context files are never bundle sources.

### Scope reference

A stable identifier derived from the normalized scope:

```text
scopeRef = "scope_" + truncatedSHA256(normalizedScope)
```

Store the full hash and normalized scope. Detect truncated-reference collisions and disambiguate them rather than overwriting a bundle.

The reference excludes filenames and content hashes.

### Content hash

SHA-256 over a canonical serialization of source identities and content. It changes after a compaction/reload refresh changes the bundle.

## 6. Rule sources

Recursively enumerate Markdown files below:

```text
.agents/rules/**/*.md
.claude/rules/**/*.md
```

for every directory in the rule discovery range.

Files are sorted by normalized workspace-relative path for deterministic output. This ordering is not semantic priority.

### Conditional frontmatter

Files using source-harness-specific conditional semantics such as `paths:` frontmatter are skipped and reported during v1. They must not be silently applied to a broader scope.

### System and instruction files

`SYSTEM.md`, `APPEND_SYSTEM.md`, `AGENTS.md`, `AGENTS.override.md`, and `CLAUDE.md` are never included.

## 7. Activation

### 7.1 Session start

Activate the cwd scope if its root-to-cwd chain contains additive rule files. This allows repository-level and ancestor-module rule packs to be discovered even though they are above cwd.

### 7.2 Structured tools

After successful structured operations including `read`, `write`, `edit`, and directory listing:

1. Extract the target path from structured arguments.
2. Validate that it is within session cwd.
3. Determine the target directory and scope.
4. Enumerate the root-to-target rule discovery range.
5. Build or reuse the scope bundle.
6. Emit a lightweight pointer if this scope has no current pointer.

Shell commands do not activate rules.

### 7.3 Multiple files

```text
A/B/C/D/E/F.py -> scope A/B/C/D/E
A/B/C/D/E/G.py -> the same scope and bundle
A/B/X/Y.py     -> a separate scope and bundle
```

Shared source files may be shared in internal storage, but a full-bundle tool response includes every applicable source so one call restores the complete additive rule set for that scope.

## 8. Pointer injection

When a scope with rules is first activated, emit a custom message:

```markdown
# Scoped additive rule pack available

Scope: A/B/C/D/E
Scope-Ref: scope_7f3a91c2...

Call stacked_context_rules with this Scope-Ref before relying on this rule
pack. A pruner summary is not a substitute for the complete bundle.
```

The pointer contains no rule body.

Emit one pointer per scope until compaction, reload, or branch restoration requires pointer reconciliation. Ordinary source edits do not emit updates.

Pointers are scoped reference messages, not instruction context entries.

## 9. Rule-loading tool

Register:

```text
stacked_context_rules
```

### 9.1 Parameters

```ts
{
  scopeRef?: string;
  directory?: string;
  listActive?: boolean;
}
```

Exactly one mode is selected:

1. `scopeRef`: retrieve an active bundle by stable reference.
2. `directory`: normalize an active directory and derive its reference.
3. `listActive`: return active scope metadata without bodies.

Unknown references return a clear error and suggest `listActive`. Inactive directories return not-active rather than scanning unrelated locations.

The model is never required to calculate SHA-256 itself.

### 9.2 Full-bundle result

```text
Scope: A/B/C/D/E
Scope-Ref: scope_7f3a91c2...
Content-SHA256: 91bd22...
Status: current

Source: .claude/rules/base.md
[Content]

Source: A/.agents/rules/domain.md
[Content]

Source: A/B/C/D/E/.claude/rules/generated.md
[Content]
```

The body is a normal tool result and is therefore eligible for `pi-context-prune` summarization and removal.

### 9.3 Lightweight index

`listActive` returns entries such as:

```text
scope_7f3a91c2...  A/B/C/D/E  content:91bd22...
scope_82bc10af...  A/B/X/Y    content:4fa901...
```

It does not return rule bodies.

## 10. Conflict and scope behavior

All selected sources are preserved and labeled.

The extension does not:

- Infer semantic conflicts.
- Select a more reasonable rule.
- Declare deeper rules to override broader rules.
- Assign priority scores.

Scope labels tell the model where rules apply, but this remains soft model guidance. Mechanical enforcement requires separate tool policies and is outside this specification.

## 11. `pi-context-prune` integration

### 11.1 Verified baseline

The design is based on local `pi-context-prune@3.2.0` with:

```json
{
  "pruneOn": "agent-message"
}
```

In this version and mode:

- Tool-result batches are captured at `turn_end`.
- Batches flush after a final text-only assistant response.
- Only summarized `toolResult` messages are filtered from future LLM context.
- Assistant tool-call blocks and arguments remain.
- Custom messages and prune summaries remain.
- Original tool results remain in the pruner's session-backed index.

### 11.2 Lifecycle

```text
Activate scope
-> pointer custom message
-> model calls stacked_context_rules
-> full body appears as tool result
-> final agent response
-> pruner may summarize and remove the body
-> pointer and call arguments remain visible
-> model can repeat the call when the full body is needed again
```

No `context_with_system` automatic reinsertion is performed.

### 11.3 Additional recovery

Prune-summary `tN` references may be used with `context_tree_query`, but the dedicated tool is the stable semantic API and returns the current bundle after compaction.

### 11.4 Behavioral limit

Pruned bodies are recoverable, not guaranteed visible on every request. Stable pointers and tool instructions reduce the chance of omission but do not guarantee model compliance.

## 12. Refresh and persistence

### Ordinary activity

Already active bundles retain their content snapshots. Source edits do not automatically refresh them.

### Compaction or explicit reload

1. Re-read sources for active scopes.
2. Recompute sources, canonical content, and content hashes.
3. Preserve scope references.
4. Remove deleted sources and add newly applicable sources.
5. Persist refreshed bundles.
6. Reconcile lightweight pointers in the rebuilt context.

No full rule body is automatically injected after refresh.

### Persistence

Use `pi.appendEntry()` or equivalent branch-local session state to persist:

- Normalized scope and full hash.
- Content hash.
- Source paths and identities.
- Current content snapshot.
- Active state and revision.

Process memory alone is insufficient.

On resume, fork, or tree navigation, restore only state belonging to the selected branch and reconcile pointer visibility.

## 13. Budgets

Default limit:

```text
64 KiB per rule bundle
```

The effective value follows the layered budget rules in `specs/configuration.md`.

A bundle exceeding the limit returns an explicit `budget_exceeded` response identifying the scope, size, and sources.

Silent truncation, summarization, or partial output presented as complete is forbidden. Users can adjust ignore configuration or the budget and then reload.

The pointer and `listActive` index should remain small and deterministic.

## 14. Cache behavior

- Native system prompts are not modified for rule recovery.
- Pointers are stable and normally retained.
- Tool calls and results append at the conversation tail.
- Historical messages are not rewritten.
- Unchanged scopes emit no new pointer or body.
- Pruning may intentionally invalidate cached prefixes to reduce future context.
- Compact and reload are deliberate state rebuild boundaries.

Provider-specific cache hits are not guaranteed.

## 15. Safety and limits

- Targets must remain inside session cwd.
- Ancestor discovery stops at the nearest `.git` or `.repo` root.
- Outside targets do not activate external rules.
- Recursive symlink traversal must not escape the workspace or create cycles.
- Rule files are text and are never executed.
- No network access or other harness process is used.

## 16. Diagnostics

Diagnostics must report:

- Workspace root and target scope.
- Scope reference and content hash.
- Every selected source in deterministic order.
- Skipped conditional files.
- Pointer and tool-loading history.
- Pruned/recovered status when observable.
- Refresh changes after compact/reload.
- Budget failures.

Instruction files must be explicitly absent from rule diagnostics except as a cross-reference to the instructions specification.

## 17. Acceptance criteria

### Upward ancestor discovery

Given cwd `repo/A/B` and target `repo/A/B/C/D/F.py`, applicable rule packs from `repo`, `repo/A`, `repo/A/B`, `repo/A/B/C`, and `repo/A/B/C/D` appear in one bundle.

### Root boundary

Nothing above the nearest `.git` or `.repo` root is discovered. `.git` files and directories both identify a root.

### Sibling exclusion

Rules in `repo/A/B/X` do not enter the bundle for `repo/A/B/C/D/F.py`.

### Same-directory reuse

Two files in one parent directory produce one scope reference and one pointer.

### Prune integration

After a simulated `agent-message` flush:

- The full rule tool result is absent from future context.
- The pointer remains.
- Assistant tool-call arguments remain.
- Repeating the call returns the complete current bundle once in the new result.

### Missing-reference recovery

`listActive` returns references without bodies. `directory` resolves an active scope without model-side hashing.

### No automatic refresh

Editing a rule file does not alter its active bundle before compact or reload.

### Compact refresh

Modified sources receive a new content hash, deleted sources disappear, and scope references remain unchanged.

### Budget overflow

An oversized bundle returns `budget_exceeded`, never a silently partial body.

### Cache stability

A request with no new activation, recovery, or lifecycle change adds no rule message and rewrites no history.

## 18. Explicitly rejected designs

- Including `AGENTS.md` or `CLAUDE.md` in a rule bundle.
- Injecting rule bodies as permanent custom messages.
- Automatically restoring all pruned rule bodies every turn.
- Replacing a complete versioned snapshot every turn.
- Declaring semantic priority between sources.
- Depending solely on prune summaries to preserve complete rules.
- Requiring models to calculate hashes.
- Keeping bundle state only in process memory.
