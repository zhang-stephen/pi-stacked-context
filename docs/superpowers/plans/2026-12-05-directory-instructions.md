---
title: Directory Instructions
status: in-progress
progress: 0/1
spec: ../specs/2026-12-05-resource-pipelines.md
---

# Directory Instructions

Parent plan: [2026-12-05-resource-pipelines.md](2026-12-05-resource-pipelines.md).
Read the parent plan global constraints, shared interfaces, authorization boundary, and Review Focus before executing this plan.

**Files:**
- Create: `src/instructions/discover.ts`, `src/instructions/visibility.ts`, `src/instructions/inject.ts`, `src/instructions/state.ts`
- Create: `src/shared/persistence.ts`
- Modify: `src/index.ts`, `src/shared/types.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/instructions.test.ts`, `tests/unit/instruction-budgets.test.ts`, `tests/integration/instructions.test.ts`, `tests/integration/instruction-prune.test.ts`
- Track: this plan, the parent plan, and `docs/superpowers/STATUS.md`

- [ ] **Step 1: Verify Pi read-result and final-context APIs**

Inspect Pi 1.8+ declarations and `pi-subdir-context@1.1.7` behavior for structured `read` arguments, successful tool-result augmentation, native context-file identification, final pre-provider context inspection, compaction, reload, resume, and `pi.appendEntry()`.
Use those APIs at the `src/index.ts` boundary. If visibility cannot be inspected without rewriting context, stop and resolve the spec.

- [ ] **Step 2: Write failing instruction discovery, visibility, budget, and lifecycle tests**

`tests/unit/instructions.test.ts` pins fallback order `AGENTS.override.md` -> `AGENTS.md` -> `CLAUDE.md`, at most one file per directory, cwd-to-target order, direct-read self-exclusion, sibling exclusion, and no semantic priority text.
For target `A/B/C/D/E/F.py`, consider only instruction directories through `E`, exclude Pi-native entries and ancestors outside the extension cwd boundary, and never treat `F.py` as a directory.

Define pure interfaces:

```ts
export interface InstructionSnapshot {
  sourceId: string;
  sourcePath: string;
  scope: string;
  content: string;
  contentSha256: string;
  byteLength: number;
  revision: number;
}

export interface InstructionCandidate {
  directory: string;
  selectedPath: string;
  scope: string;
  native: boolean;
}

export interface InstructionAdditionPlan {
  accepted: boolean;
  snapshots: InstructionSnapshot[];
  text: string;
  addedBytes: number;
  diagnostics: Diagnostic[];
}

export interface InstructionState {
  known: Map<string, InstructionSnapshot>;
  visibleSourceIds: Set<string>;
  generation: number;
}

export async function discoverInstructionChain(targetPath: string, cwd: string): Promise<InstructionCandidate[]>;
export function planInstructionAddition(candidates: InstructionCandidate[], snapshots: InstructionSnapshot[], state: InstructionState, config: EffectiveConfig): InstructionAdditionPlan;
export function reconcileVisibleInstructions(state: InstructionState, visibleSourceIds: ReadonlySet<string>): void;
```

Test two relevant reads while visible produce one addition, then lost visibility produces a cached re-addition.
In the re-addition test, modify the source after the first snapshot and assert the old `contentSha256` is reused and the filesystem read count does not increase.
Test compact/reload increments `generation`, clears known and visible state, and reads the new content/hash on the next relevant read.

`tests/unit/instruction-budgets.test.ts` asserts exactly 32768 bytes passes a single-file limit and 32769 fails; exactly 65536 bytes passes injection/visible limits and 65537 fails.
An oversized ancestor chain produces no partial block and a diagnostic containing source, limit, and actual bytes.
Pruned bytes stop counting toward visible totals while known snapshots remain persisted.

`tests/integration/instruction-prune.test.ts` simulates `pi-context-prune@3.2.0` `pruneOn: "agent-message"` behavior: the original augmented read result leaves model context, a later read reattaches the cached snapshot, and no custom permanent instruction message or system-prompt rewrite occurs.

- [ ] **Step 3: Run instruction tests and verify RED**

```bash
npx vitest run tests/unit/instructions.test.ts tests/unit/instruction-budgets.test.ts tests/integration/instructions.test.ts tests/integration/instruction-prune.test.ts
```

Expected: FAIL because instruction modules are absent.

- [ ] **Step 4: Implement discovery, visibility, atomic injection, and persistence**

Implement the interfaces from Step 2 using native paths and realpath where available.
Read only missing snapshots; ordinary reads never refresh known content.
Return a new tool-result object with one appended context block; do not mutate input messages or rewrite history.
Track known and visible states separately and perform visibility reconciliation as bookkeeping only.
Persist source path/ID, normalized scope, content/hash, branch-local revision, and generation through `pi.appendEntry()` or the verified equivalent.
Restore only selected-branch state on resume/fork/tree navigation.

- [ ] **Step 5: Wire successful read results and lifecycle events**

In `src/index.ts`, handle only successful structured `read` results inside session cwd.
Exclude direct self-reads and native Pi context entries.
Clear snapshots/pending bookkeeping on compact and `/reload`; reconcile actual visibility after resume and navigation.
One unreadable or oversized source produces a warning without blocking unrelated resources or the underlying read.

- [ ] **Step 6: Run focused and full tests**

Run the Step 3 command, then `npm run check`.
Expected: all instruction and existing skills tests pass, including prune recovery, no automatic refresh, compact refresh, visible deduplication, and atomic budgets.

- [ ] **Step 7: Update README and tracking, then run release gates**

Document instruction filenames/fallback order, cwd boundary, soft scope labels, visible deduplication, prune recovery, no automatic refresh, compact/reload refresh, budgets, direct-read behavior, and security limits.
Update the support matrix to mark instructions released and rules/operational commands pending.
Mark Steps 1-8 complete in this milestone plan and set its `progress: 1/1`. Set the parent plan's `progress: 2/4`.
Leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands.
Run the full release-gate command set from Task 1 Step 7 and inspect all results.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests README.md docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "feat: inject scoped directory instructions"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the instructions milestone, expected informational version `0.2.0`, passing exact-SHA CI, and a successful pre-merge master race check. Stop on coalescing or unexpected content.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with the current PR, run, version, and tag.
Expected: official npm `pi-stacked-context@<version>`, GitHub Release, tag, and successful publish workflow all agree.

- [ ] **Step 11: Record release evidence**

Fill the parent Release Log row 2 and mark Steps 9-11 complete.
Set this milestone plan to `done` and move its STATUS entry from Active to Done.
Run `npm run check` and commit/push:

```bash
git add docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "docs: record directory instructions release"
git push origin master
```
