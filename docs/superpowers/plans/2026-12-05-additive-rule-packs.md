---
title: Additive Rule Packs
status: in-progress
progress: 0/1
spec: ../specs/2026-12-05-resource-pipelines.md
---

# Additive Rule Packs

Parent plan: [2026-12-05-resource-pipelines.md](2026-12-05-resource-pipelines.md).
Read the parent plan global constraints, shared interfaces, authorization boundary, and Review Focus before executing this plan.

**Files:**
- Create: `src/rules/discover.ts`, `src/rules/bundles.ts`, `src/rules/activate.ts`, `src/rules/tool.ts`, `src/rules/state.ts`
- Modify: `src/index.ts`, `src/shared/types.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/rules.test.ts`, `tests/unit/rule-budgets.test.ts`, `tests/integration/rules.test.ts`, `tests/integration/rule-prune.test.ts`
- Track: this plan, the parent plan, and `docs/superpowers/STATUS.md`

- [ ] **Step 1: Verify tool registration, custom pointer, and structured-operation APIs**

Inspect Pi declarations for `registerTool`, custom messages, read/write/edit/list result events, compaction/reload, and branch restoration.
Reuse Task 2 persistence and Task 1 workspace discovery without reusing instruction visibility logic.
Stop if stable custom pointers or normal prunable tool results cannot be implemented through supported APIs.

- [ ] **Step 2: Write failing rule discovery, bundle, retrieval, and prune tests**

Define:

```ts
export interface RuleSource {
  sourceId: string;
  sourcePath: string;
  workspaceRelativePath: string;
  content: string;
}

export interface RuleBundle {
  scope: string;
  scopeHash: string;
  scopeRef: string;
  contentHash: string;
  sources: RuleSource[];
  byteLength: number;
  revision: number;
  active: boolean;
}

export interface RuleState {
  activeByScope: Map<string, RuleBundle>;
  scopeByRef: Map<string, string>;
  generation: number;
}

export interface RuleToolResult {
  status: "current" | "not-active" | "budget-exceeded" | "invalid-reference" | "invalid-input";
  text: string;
  diagnostics: Diagnostic[];
}

export async function discoverRuleSources(root: string, scope: string): Promise<RuleSource[]>;
export function buildRuleBundle(scope: string, sources: RuleSource[], revision: number): RuleBundle;
export function resolveRuleRequest(input: { scopeRef?: string; directory?: string; listActive?: boolean }, state: RuleState, config: EffectiveConfig): RuleToolResult;
```

Store the full lowercase SHA-256 of the normalized workspace-relative scope as `scopeHash`; use `scope_` plus its first 16 hexadecimal characters for the normal `scopeRef`, so content refresh cannot change it.
Detect truncated-reference collisions and disambiguate both colliding references with the shortest unique longer prefixes, preserving the full hashes and never overwriting a bundle. Test this with an injectable hash function because a real 64-bit prefix collision is impractical to fixture.
Use full SHA-256 over canonical source identities and content for `contentHash`.

Test recursive `.agents/rules/**/*.md` and `.claude/rules/**/*.md`, normalized relative-path sorting, skipped `paths:` conditional files, and exclusion of `SYSTEM.md`, `APPEND_SYSTEM.md`, `AGENTS.md`, `AGENTS.override.md`, and `CLAUDE.md`.
With root `repo`, cwd `repo/A/B`, and target `repo/A/B/C/D/F.py`, include applicable sources from `repo`, `repo/A`, `repo/A/B`, `repo/A/B/C`, and `repo/A/B/C/D`; exclude `repo/A/B/X` and everything above root.
Two files in one parent produce one scope and one pointer; a sibling directory produces another scope.
Use real symlink fixtures to prove recursive cycles terminate and links outside the workspace do not import external rule sources; report an explicit platform skip only when symlink creation is unavailable.

Test exactly one input mode: `scopeRef`, `directory`, or `listActive=true`.
Unknown references return an error suggesting `listActive`; inactive directories return not-active without scanning; `listActive` returns metadata without bodies.
Assert a complete bundle includes every applicable source once and preserves all labels without priority claims.

`tests/unit/rule-budgets.test.ts` asserts 65536 canonical bytes passes and 65537 returns `budget_exceeded` with scope, actual size, limit, and sources; no partial body is returned.

`tests/integration/rule-prune.test.ts` simulates the verified prune lifecycle: pointer custom message and assistant tool-call arguments remain, full tool body is removed, no automatic body restoration occurs, and repeating the same call returns the complete current bundle once.
Test ordinary edits do not refresh; compact/reload re-read sources, add/remove sources, change content hash, preserve scope reference, and emit no full body.

- [ ] **Step 3: Run rule tests and verify RED**

```bash
npx vitest run tests/unit/rules.test.ts tests/unit/rule-budgets.test.ts tests/integration/rules.test.ts tests/integration/rule-prune.test.ts
```

Expected: FAIL because rule modules are absent.

- [ ] **Step 4: Implement discovery, canonical bundles, activation, and retrieval**

Implement the interfaces from Step 2.
Use Task 1 root and ignore handling and avoid recursive symlink traversal.
Activate cwd at session start and structured successful read/write/edit/list targets inside cwd; do not parse bash commands.
Emit one body-free pointer per active scope until compact/reload/branch reconciliation.
Register `stacked_context_rules` with the exact three input modes and return normal tool-result bodies.
Persist scope, full hash, content hash, source identities/content, active state, and revision by branch.

- [ ] **Step 5: Implement refresh and pointer reconciliation**

On compact and `/reload`, re-read active sources, recompute canonical content and content hashes, preserve stable scope references, persist revisions, and reconcile pointers.
Never auto-inject a rule body after refresh or pruning.
One invalid bundle or unreadable source produces diagnostics without disabling skills or instructions.

- [ ] **Step 6: Run focused and full tests**

Run the Step 3 command and then `npm run check`.
Expected: all rules and prior-resource tests pass, including ancestor boundaries, sibling exclusion, same-directory reuse, prune recovery, stable scope references, refresh, and atomic budget errors.

- [ ] **Step 7: Update README and tracking, then run release gates**

Document rule source directories, scope activation, pointer format, all three tool modes, explicit recovery after pruning, refresh behavior, budgets, skipped conditional files, and soft scope semantics.
Update the support matrix to mark rules released and operational commands pending.
Mark Steps 1-8 complete in this milestone plan and set its `progress: 1/1`. Set the parent plan's `progress: 3/4`.
Leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands.
Run the full release gates and inspect results.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests README.md docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "feat: add scoped additive rule packs"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the rules milestone, expected informational version `0.3.0`, passing exact-SHA CI, and a successful pre-merge master race check.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with current identifiers.
Expected: tag, GitHub Release, publish run, and official npm version all agree.

- [ ] **Step 11: Record release evidence**

Fill the parent Release Log row 3 and mark Steps 9-11 complete.
Set this milestone plan to `done` and move its STATUS entry from Active to Done.
Run `npm run check` and commit/push:

```bash
git add docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "docs: record scoped rule packs release"
git push origin master
```
