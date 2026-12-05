# Directory-Scoped Rules with Prunable Tool Results

- Project: `pi-stacked-context`
- Status: Accepted design specification
- Date: 2026-12-05
- Scope: `AGENTS.md`, `CLAUDE.md`, override files, and additive directory rules

## 1. Purpose

Extend Pi with on-demand discovery of rules in deeply nested directories while allowing context pruning to reclaim their content.

Rules are activated for directory scopes, initially loaded through a dedicated tool, and recoverable through a stable scope reference after pruning.

## 2. Core model

```text
Rules: directory-scoped and prunable
Skills: session-scoped and owned by native Pi

Scope pointer: lightweight custom message, normally retained by pi-context-prune
Rule body: tool result, eligible for pruning
Authority: extension-owned in-memory/session-persisted rule-bundle table
Refresh: compaction or explicit reload, not ordinary file access
Recovery: explicit tool call by scope reference
```

The extension does not continuously fight the pruner by reinserting rule bodies.

## 3. Goals

- Discover rules along the ancestor chain of files and directories touched by structured tools.
- Support arbitrarily deep nesting without recursively loading the whole workspace.
- Reuse common rule discoveries across files in the same directory.
- Give each activated directory a stable, file-independent scope reference.
- Allow rule bodies to be pruned and restored exactly when needed.
- Preserve rule content across context pruning and process/session restoration.
- Refresh modified or removed source rules on compaction or explicit reload.
- Keep normal prompt prefixes stable when no new scope is activated.

## 4. Non-goals

- Semantic conflict detection or resolution.
- Declaring that a deeper rule overrides a broader rule.
- Automatically refreshing source files after every edit.
- Automatically restoring every missing rule before every provider request.
- Rewriting historical messages or maintaining a full versioned snapshot in every turn.
- Parsing bash commands to infer touched paths.
- Filesystem watchers or eager workspace-wide rule scans.
- ACP calls, harness process execution, or remote rule fetching.
- Nested `SYSTEM.md` or `APPEND_SYSTEM.md` discovery.
- Reimplementing another harness's complete instruction semantics.

## 5. Definitions

### Workspace root

The nearest ancestor of session cwd containing `.git`, or session cwd if no `.git` ancestor exists.

### Scope

A normalized workspace-relative directory, never a file path.

Examples:

```text
.
A/B
A/B/C/D/E
```

For a file, scope is its parent directory. For a directory operation, scope is that directory itself.

Scopes must be session cwd or one of its descendants. Rules outside that boundary are not automatically activated.

### Rule bundle

The extension-managed rules applicable to one activated scope.

A bundle contains:

```ts
interface RuleBundle {
  scope: string;
  scopeRef: string;
  contentHash: string;
  sources: RuleSource[];
  content: string;
}
```

Pi's native global and cwd-ancestor context remains in Pi's system prompt and is not duplicated as native main-file content in the bundle.

### Scope reference

A stable identifier derived from the normalized scope string:

```text
scopeRef = "scope_" + truncatedSHA256(normalizedScope)
```

The full hash and normalized scope are retained in the table. Display truncation must be long enough for practical collision resistance; a collision must be detected and disambiguated rather than overwriting another bundle.

The scope reference does not include a filename or content hash.

### Content hash

SHA-256 over a canonical serialization of source identities and rule content. It changes when the bundle content changes, including on compaction refresh.

## 6. Rule sources

### 6.1 Main directory files

For extension-managed directories below cwd, inspect each directory in deterministic order:

```text
AGENTS.override.md -> AGENTS.md -> CLAUDE.md
```

Select at most one main file per directory using this candidate fallback. This is file selection, not semantic conflict priority.

Pi-owned native context files at cwd and its ancestors are not injected again.

### 6.2 Additive rule directories

Discover Markdown files recursively below:

```text
.agents/rules/**/*.md
.claude/rules/**/*.md
```

Additive rules belonging to applicable directories are included even when Pi natively handles the main file for that directory.

Files are ordered by normalized relative path for reproducibility. Ordering and fallback selection do not declare semantic precedence.

### 6.3 Unsupported conditional rules

A rule using source-harness-specific conditional semantics such as `paths:` frontmatter is skipped and reported in diagnostics during v1. It must not be silently applied to a broader scope.

### 6.4 System prompt files

`SYSTEM.md` and `APPEND_SYSTEM.md` remain entirely under native Pi ownership and are never added to a rule bundle.

## 7. Activation

### 7.1 Structured tool observation

Observe successful structured operations including:

- `read`
- `write`
- `edit`
- `ls` or equivalent directory-listing tools

Extract paths only from structured tool arguments and results.

For a touched file, activate its parent scope. For a touched directory, activate that directory scope. Construct the extension-managed chain between cwd and the activated scope, including every intermediate directory.

Do not infer paths from shell command strings.

### 7.2 Multiple files

Each distinct parent directory has its own bundle and scope reference.

Example:

```text
A/B/C/D/E/F.py -> scope A/B/C/D/E
A/B/C/D/E/G.py -> the same scope and bundle
A/B/X/Y.py     -> a separate scope and bundle
```

Bundles may refer to shared source discoveries internally. No complete workspace rule tree is injected.

### 7.3 Initial cwd additive rules

On session start, activate the cwd bundle if cwd or its applicable ancestors contain extension-owned additive rules. Native main context files remain excluded.

## 8. Initial pointer injection

When a scope is first activated, emit a lightweight custom message such as:

```markdown
Scoped instructions are available.

Scope: A/B/C/D/E
Scope-Ref: scope_7f3a91c2...

Call stacked_context_rules with this Scope-Ref before relying on these
instructions. A pruner summary is not a substitute for the full rule set.
```

The pointer contains no rule body.

A pointer is emitted once per scope until compaction, explicit reload, or session-state reconstruction requires a new pointer. Ordinary file modifications do not cause a pointer update.

## 9. Rule-loading tool

Register a stable Pi tool named:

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

Exactly one retrieval mode is selected:

1. `scopeRef`: return the active bundle with that reference.
2. `directory`: normalize the directory, derive its scope reference, and return the corresponding active bundle.
3. `listActive`: return a lightweight index of active scopes without rule bodies.

An unknown reference returns a clear error and suggests `listActive`. An inactive directory returns a not-active response; it does not silently scan unrelated workspace locations.

### 9.2 Full-bundle response

Return a tool result containing:

```text
Scope: A/B/C/D/E
Scope-Ref: scope_7f3a91c2...
Content-SHA256: 91bd22...
Status: current

[Complete bundle content with source labels]
```

The response is deliberately a normal tool result so `pi-context-prune` can summarize and remove it from future model context.

### 9.3 Lightweight index response

`listActive` returns entries such as:

```text
scope_7f3a91c2...  A/B/C/D/E  content:91bd22...
scope_82bc10af...  A/B/X/Y    content:4fa901...
```

It does not return rule bodies.

## 10. Conflict behavior

All selected rules in a bundle are preserved and labeled with their sources.

The extension MUST NOT:

- Infer that two rules conflict.
- Choose the more reasonable rule.
- Declare that deeper rules semantically override broader rules.
- Generate a priority score.

Deterministic source selection and ordering exist only to make output reproducible.

## 11. Interaction with `pi-context-prune`

### 11.1 Verified integration baseline

The design is based on local `pi-context-prune@3.2.0` with:

```json
{
  "pruneOn": "agent-message"
}
```

In this version and mode:

- Tool-result batches are captured at `turn_end`.
- Captured batches are flushed after a final text-only assistant response.
- Only summarized `toolResult` messages are filtered from future LLM context.
- Assistant tool-call blocks and their arguments remain.
- Custom messages, including summaries, remain.
- Original tool results remain in the pruner's session-backed index.

### 11.2 Resulting lifecycle

```text
Activate scope
-> lightweight pointer custom message
-> LLM calls stacked_context_rules
-> full rule body appears as tool result
-> final agent response completes
-> pruner may summarize and remove the full tool result
-> pointer and assistant tool-call arguments remain visible
-> LLM can repeat the same tool call when full rules are needed again
```

No automatic `context_with_system` reinsertion is performed.

### 11.3 Additional recovery paths

The design supports, but does not require, `context_tree_query` recovery through prune-summary `tN` references.

The dedicated tool remains the stable semantic API because it can retrieve by scope and return the current bundle after compaction.

### 11.4 Behavioral limit

Pruned rules are recoverable, not guaranteed to remain visible on every request. The stable pointer and tool description instruct the model to reload before relying on absent rules; this does not claim perfect model compliance.

## 12. Compaction and refresh

Ordinary read/write/edit activity does not refresh an already activated bundle.

On compaction:

1. Re-read source files for every active scope.
2. Recompute selected sources, bundle content, and content hashes.
3. Preserve scope references.
4. Remove deleted sources and add newly applicable sources.
5. Persist the refreshed table.
6. Emit fresh lightweight pointers where required by the rebuilt context.

Explicit `/reload` performs the same reconciliation and also rediscovers skills.

No filesystem watcher is used.

## 13. Persistence and restoration

Persist the active bundle table with `pi.appendEntry()` or equivalent session-local state.

Persist enough information to restore without depending on pruned messages:

- Normalized scope and full scope hash.
- Content hash.
- Source paths and source identities.
- Content snapshot used by the current bundle.
- Active/disposed state and state revision.

On session start, tree navigation, fork, or resume:

- Restore state from the current session branch.
- Rebuild the in-memory table.
- Reconcile the model-visible pointer state.
- Preserve the distinction between ordinary prune and compaction.

Process memory alone is insufficient.

## 14. Cache behavior

The design is cache-conscious but does not promise provider-specific cache hits.

- Native Pi system prompts are not modified for each rule recovery.
- Pointers are stable and normally retained.
- Tool calls and results append at the conversation tail.
- No historical rule messages are rewritten.
- No unchanged full snapshot is emitted each turn.
- Pruning may intentionally invalidate cached prefixes to reduce future context size.
- Rule bodies are not automatically appended again after pruning.

Compaction and explicit reload are deliberate context rebuild boundaries.

## 15. Limits and safety

- Rule discovery stays within the session cwd subtree.
- Outside paths are rejected rather than activating external instructions.
- Recursive symlink traversal must not escape the workspace or create cycles.
- Rule files are treated as text, never executed.
- Bundle size is bounded by a configurable budget, defaulting to 64 KiB.
- If the budget is exceeded, output must explicitly report omitted or truncated sources; silent truncation is forbidden.
- Budget-based selection is operational limiting, not semantic conflict resolution.

## 16. Diagnostics

Diagnostics must support explaining a file or directory scope and reporting:

- Normalized scope and scope reference.
- Content hash and active status.
- Selected source files and their order.
- Skipped conditional or unsupported files.
- Native files deliberately excluded as duplicates.
- Pointer emission and tool-loading history.
- Pruned/recovered status when observable.
- Sources changed, added, or removed on compact/reload.
- Budget omissions or truncation.

## 17. Acceptance criteria

### Deep paths

Reading `A/B/C/D/E/F.py` activates scope `A/B/C/D/E` and discovers every applicable intermediate directory without scanning sibling subtrees.

### Same-directory reuse

Two files in the same parent directory produce one scope reference and one pointer.

### Independent branches

Files below `A/B/C/D/E` and `A/B/X/Y` receive different bundles; neither branch is described as overriding the other.

### No semantic priority

Conflicting source texts are both preserved without conflict classification or priority commentary.

### Prune integration

After a simulated `agent-message` flush:

- The full rule tool result is removed from future context.
- The lightweight pointer remains.
- The assistant tool-call arguments remain.
- Repeating the call with the same scope reference returns the complete bundle exactly once in the new tool result.

### Missing-reference recovery

`listActive` reveals active references without returning bodies. `directory` resolves an active scope without requiring the model to calculate a hash.

### No automatic refresh

Editing a rule file does not change the bundle before compaction or explicit reload.

### Compact refresh

After compaction, modified content has a new content hash, deleted rules are absent, and the scope reference is unchanged.

### Restoration

Session resume reconstructs active bundles even when earlier rule tool results and pointers are no longer in model-visible history.

### Cache stability

A request with no new scope, refresh, or explicit tool recovery emits no additional rule message and rewrites no historical message.

## 18. Explicitly rejected designs

- Automatically restoring every pruned rule before every LLM request.
- Injecting full rule bodies as permanent custom messages.
- Replacing a complete versioned rule snapshot every turn.
- Declaring deeper rules to be semantic overrides.
- Refreshing source files after every tool call.
- Depending solely on a prune summary to preserve complete rules.
- Requiring the model to calculate SHA-256 itself.
- Keeping the active rule table only in process memory.
