---
title: Stacked Context Implementation - Implementation Plan
status: in-progress
progress: 0/4
spec: ../specs/2026-12-05-stacked-context-implementation-design.md
---

# Stacked Context Implementation - Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use goal-mode execution with executing-plans, or subagent-driven-development when explicitly requested. Implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement and serially publish configured cross-harness skill discovery, scoped directory instructions, and recoverable additive rule packs for Pi.

**Architecture:** Three resource-specific pipelines share validated configuration, native path/glob helpers, diagnostics, and branch-local persistence without sharing lifecycle semantics. Skills return roots to Pi, instructions augment successful read results, and rules use stable pointers plus an explicit retrieval tool. Four functional commits produce four separate release-please releases.

**Tech stack:** Node.js >=22.19.0, TypeScript ESM strict, Pi >=1.8.0 and jiti, `pi-extension-settings-tui`, `tinyglobby`, Vitest, Biome, npm, GitHub CLI, release-please, and npm Trusted Publishing.

**Spec:** `docs/superpowers/specs/2026-12-05-stacked-context-implementation-design.md`. Read that design and all five detailed specifications under `specs/` before starting. The detailed specifications own behavior.

## Global constraints

- Use English for code, comments, tests, specs, plans, commits, and documentation.
- Text files use LF only, UTF-8 without BOM, and a final newline. Allowed characters are ASCII, Han script characters, and emoji; punctuation and symbols are ASCII.
- Use `node:path` and `node:fs`; never hand-write slash conversion, glob matching, trust, settings persistence, or reload behavior.
- Do not add a bundler, watcher, bash-path parser, ACP integration, network discovery, automatic source refresh, or extension reload command.
- Read project settings only when `ctx.isProjectTrusted()` is true. Project settings cannot re-enable a globally disabled feature or raise a budget ceiling.
- Default root markers are `[".git", ".repo"]`. Built-in ignores are `.git`, `node_modules`, `dist`, `build`, `out`, `target`, `coverage`, `.next`, and `.turbo`.
- Default instruction budgets are 32768 bytes per file, 65536 bytes per atomic addition, and 65536 visible extension-added bytes. The default rule-bundle budget is 65536 bytes.
- Use one focused functional commit per task. Include implementation, tests, README, plan checkboxes/progress, and spec status changes in that commit.
- After the functional commit, complete its serial release before starting the next task. Use only `gh pr merge <release-pr> --rebase --delete-branch`.
- After publication, record evidence and check the release steps with a docs-only commit. That commit does not increment `progress` and does not require a release.
- Never edit package versions or changelogs manually, create normal release tags manually, or run routine `npm publish`.
- The local `baseline/goal-execution-2026-12-05` tag is not pushed and is not a release.
- Run `npm run check`, `npm pack --dry-run --json --registry=https://registry.npmjs.org`, `npm audit --omit=dev --registry=https://registry.npmjs.org`, and `git diff --check` before every functional commit.
- `progress: n/4` counts landed functional commits. Release steps and Release Log evidence are checked only after their actual publication succeeds.

## Authorization for goal-mode execution

The operator has authorized pushes to `origin/master` for the execution baseline, the four planned functional commits, and their release-record documentation commits.
The operator has authorized rebase merges of only the release-please PR corresponding to the current verified milestone after its exact-SHA CI matrix passes and the pre-merge race check succeeds.
Do not merge other PRs, bypass checks or branch protection, change permissions, rotate credentials, push the baseline tag, or publish outside the existing workflow.

## File structure and ownership

| Area | Files | Responsibility |
| --- | --- | --- |
| Extension wiring | `src/index.ts` | Register lifecycle, resource discovery, read-result, rule-tool, and command handlers without owning algorithms |
| Configuration | `src/config/defaults.ts`, `schema.ts`, `settings.ts` | Defaults, validation, field-level layering, provenance, trust, and library adapter |
| Discovery | `src/discovery/roots.ts`, `paths.ts`, `adapters.ts` | Workspace roots, containment/canonicalization, adapter expansion, ignores, and deterministic candidates |
| Shared contracts | `src/shared/types.ts`, `diagnostics.ts` | Resource-neutral result, provenance, budget, and diagnostic types |
| Skills | `src/skills/discover.ts` | Discover physical skill roots and return them to Pi without reading skill metadata |
| Instructions | `src/instructions/discover.ts`, `visibility.ts`, `inject.ts`, `state.ts` | Candidate chains, visible snapshots, atomic additions, budgets, and lifecycle state |
| Rules | `src/rules/discover.ts`, `bundles.ts`, `activate.ts`, `tool.ts`, `state.ts` | Sources, canonical bundles, stable scope references, pointers, retrieval, and refresh |
| Persistence | `src/shared/persistence.ts` | Branch-local extension entries used by instructions and rules |
| Operations | `src/config/ui.ts`, `src/commands/settings.ts`, `status.ts`, `explain.ts` | Native settings editor and read-only operational commands |
| Text policy | `scripts/check-text.mjs` | LF, BOM, UTF-8, and allowed-character validation for tracked and untracked non-ignored files |
| Tests | `tests/unit/`, `tests/integration/` | Pure boundary tests and real-filesystem/harness integration tests |

Keep each module focused.
Do not create a common resource loader that erases skills, instructions, and rules boundaries.

## Shared interfaces

Use these extension-owned types consistently; adapt only external Pi/library types at handler boundaries:

```ts
export type ConfigLayer = "default" | "global" | "project";
export type DiagnosticLevel = "info" | "warning" | "error";

export interface Diagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
  sourcePath?: string;
  field?: string;
}

export interface SkillAdapter {
  global: string | null;
  project: string | null;
}

export interface EffectiveConfig {
  version: 1;
  discovery: { rootPatterns: string[]; additionalIgnorePaths: string[] };
  skills: { enabled: boolean; adapters: Record<string, SkillAdapter> };
  instructions: {
    enabled: boolean;
    maxFileBytes: number;
    maxInjectionBytes: number;
    maxVisibleBytes: number;
  };
  rules: { enabled: boolean; maxBundleBytes: number };
  ui: { showStatus: boolean; showWarnings: boolean };
}

export interface LoadedConfiguration {
  config: EffectiveConfig;
  diagnostics: Diagnostic[];
  provenance: Record<string, ConfigLayer | "disabled-by-global" | "clamped" | "untrusted">;
}

export interface Workspace {
  cwd: string;
  root: string;
  trusted: boolean;
  matchedRootPattern?: string;
}
```

`loadConfiguration(ctx, cwd): Promise<LoadedConfiguration>` delegates persistence to `pi-extension-settings-tui`.
`mergeConfigurationLayers(defaults, global, project, trusted): LoadedConfiguration` is pure and contains the merge rules.
`findWorkspaceRoot(cwd, rootPatterns): Promise<{ root: string; matchedPattern?: string }>` selects the nearest marker file or directory and otherwise returns cwd.
`isInside(root, target): boolean` uses `path.relative` and `path.isAbsolute`, not string prefixes.

## Review Focus

1. An untrusted project settings file must not even be read through the settings port; Task 1's trust test proves global paths, adapters, budgets, roots, and UI remain unchanged.
2. A pruned instruction result must cause a later read to reuse the cached old snapshot without refreshing from a modified disk file; Task 2's lost-visibility test proves the hash and read count.
3. A pruned rule body must be recoverable through the unchanged pointer and tool arguments; Task 3's prune test proves one complete new body and no automatic reinsertion.
4. Recursive symlink cycles and links outside the workspace must not hang or import sources; Tasks 1 and 3 use real symlink fixtures, with explicit platform skips only when symlink creation is unavailable.
5. Oversized instruction chains and rule bundles must fail atomically with diagnostics, never as silently truncated content; Tasks 2 and 3 test exact 32768/65536-byte boundaries and 65537-byte overflow.

---

### Task 1: Configuration and native skills discovery

**Files:**
- Create: `src/config/defaults.ts`, `src/config/schema.ts`, `src/config/settings.ts`
- Create: `src/discovery/roots.ts`, `src/discovery/paths.ts`, `src/discovery/adapters.ts`
- Create: `src/shared/types.ts`, `src/shared/diagnostics.ts`, `src/skills/discover.ts`
- Create: `scripts/check-text.mjs`
- Modify: `src/index.ts`, `package.json`, `package-lock.json`, `README.md`
- Test: `tests/unit/config.test.ts`, `tests/unit/roots.test.ts`, `tests/unit/skills.test.ts`, `tests/unit/text-policy.test.ts`, `tests/unit/docs.test.ts`, `tests/integration/skills.test.ts`
- Track: this plan and the linked spec

- [ ] **Step 1: Verify external APIs and add direct dependencies**

Inspect the installed TypeScript declarations and README for `pi-extension-settings-tui`, `tinyglobby`, and Pi `resources_discover`.
Confirm settings atomic persistence and Global/Project layering, glob options `absolute`, `onlyDirectories`, `followSymbolicLinks: false`, `dot: true`, and the event return field `skillPaths`.
If an API cannot satisfy a normative requirement, stop with evidence instead of writing a replacement.

Run:

```bash
npm install pi-extension-settings-tui tinyglobby
npm install --save-dev yaml
```

Add `check:text`: `node scripts/check-text.mjs` and include it in `npm run check` before format, lint, typecheck, and tests.

- [ ] **Step 2: Write failing configuration, root, text-policy, and skills tests**

`tests/unit/config.test.ts` must pin:

```ts
assert.deepEqual(defaults.discovery.rootPatterns, [".git", ".repo"]);
assert.equal(defaults.instructions.maxFileBytes, 32768);
assert.equal(defaults.instructions.maxInjectionBytes, 65536);
assert.equal(defaults.instructions.maxVisibleBytes, 65536);
assert.equal(defaults.rules.maxBundleBytes, 65536);
```

Test absent adapter fields inherit, `null` and whitespace disable independently, a trusted project can replace `project` without changing `global`, feature switches use `global && project`, budgets use the minimum, `rootPatterns` replace atomically, ignores append, and UI is global-only.
Use 1048576 bytes as the schema ceiling for every budget and 1 as the minimum; reject non-integers and clamp larger values with a `clamped` diagnostic.
Test malformed JSON, unknown fields, invalid field types, unsupported versions, unsafe patterns, and an untrusted project port whose read function throws if called.

`tests/unit/roots.test.ts` creates temporary `repo/.git` and `repo/.repo` cases, including `.git` as a file, nested cwd, nearest-marker selection, no marker, and `rootPatterns: []`.
Reject `*`, absolute paths, drive/UNC paths, separators, and `..`.

`tests/unit/text-policy.test.ts` imports pure validation from `scripts/check-text.mjs`.
Generate forbidden characters with `String.fromCodePoint(0x2013)` rather than placing them in the repository.
Assert ASCII passes, Han and emoji pass, CR/CRLF/BOM fails, invalid UTF-8 fails, and curly quotes, Unicode dashes/arrows, and mathematical substitutes fail.
The CLI file list must include `git ls-files --cached --others --exclude-standard` and skip declared binary formats.

`tests/unit/docs.test.ts` uses the `yaml` parser to validate every `docs/superpowers/specs/*.md` and `plans/*.md`.
Assert front-matter `title` equals the H1, statuses are in the approved vocabulary, spec/plan relative links resolve and point back to each other, plan progress denominator equals the number of `### Task` sections, and its numerator equals the number of checked `Step 8: Commit the functional milestone` steps.
Assert `STATUS.md` Active contains every non-done spec/plan and Done contains every done spec/plan, with path-only entries.
The current baseline therefore validates as `progress: 0/4`; each functional commit updates its Step 8 checkbox and numerator together.

`tests/unit/skills.test.ts` and `tests/integration/skills.test.ts` use this fixture:

```text
repo/.claude/skills
repo/A/.agents/skills
repo/A/B/C/.claude/skills
repo/A/node_modules/ignored/.claude/skills
```

With cwd `repo/A/B`, assert exactly the three non-ignored native physical paths, each once, independent of cwd depth.
Also test `.claude/skills` does not become `skills/skills`, `.claude` matches only the root, `**/.claude` includes nested matches, `$HOME` and `${DSH_HOME:-~/.dsh}` expansion, global/project deduplication through `realpath`, missing/unreadable candidates, symlink cycles, no `SKILL.md` parsing, and reload returning a fresh array after additions/removals.

- [ ] **Step 3: Run the new tests and verify RED**

Run:

```bash
npx vitest run tests/unit/config.test.ts tests/unit/roots.test.ts tests/unit/text-policy.test.ts tests/unit/docs.test.ts tests/unit/skills.test.ts tests/integration/skills.test.ts
```

Expected: FAIL because the modules and script do not exist. Do not proceed without observing the expected import/module failures.

- [ ] **Step 4: Implement configuration and shared discovery**

Implement the shared interfaces exactly as listed above.
Use built-in adapters `agents`, `claude`, `opencode`, and `dsh` with the raw defaults from `specs/configuration.md`.
Implement field-level validation so one invalid field does not discard unrelated valid fields.
Delegate settings reads/writes to the library port; do not add a custom atomic store.
Implement root selection, containment, environment expansion without a shell, adapter suffix handling, native realpath deduplication, built-in/additive ignores, and deterministic sorting.
Collect diagnostics without printing sensitive environment values.

Implement `validateText(bytes): Diagnostic[]` and the CLI in `scripts/check-text.mjs`.
Allow ASCII, `\p{Script=Han}`, `\p{Extended_Pictographic}`, and emoji sequence components; reject CR, BOM, malformed UTF-8, and every other code point.

- [ ] **Step 5: Implement the skills pipeline and Pi handoff**

Export:

```ts
export interface SkillDiscoveryInput {
  cwd: string;
  trusted: boolean;
  config: EffectiveConfig;
}

export interface SkillDiscoveryResult {
  skillPaths: string[];
  diagnostics: Diagnostic[];
  durationMs: number;
}

export async function discoverSkillRoots(input: SkillDiscoveryInput): Promise<SkillDiscoveryResult>;
```

Use `tinyglobby` for project patterns and Node for all resulting paths.
Do not read `SKILL.md`.
In `src/index.ts`, register `resources_discover`, return a fresh `skillPaths` array, and let `/reload` reconstruct configuration and candidates naturally.
Do not cache a previous result as authoritative and do not add a reload command.

- [ ] **Step 6: Run focused tests and verify GREEN**

Run the Step 3 command again.
Expected: all configuration, root, text-policy, and skills tests pass.
Run the full `npm run check`; expected: text policy, Biome, TypeScript, and all Vitest files pass.

- [ ] **Step 7: Update README and tracking, then run release gates**

Update `README.md` with installation, skills support, all four built-in adapters, zero-config behavior, project trust, root patterns, ignores, `/reload`, diagnostics, and a support matrix explicitly marking instructions, rules, and operational commands as not yet released.
Change the linked spec status to `in-progress`.
Mark Steps 1-8 complete in this plan and set `progress: 1/4`; leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands and keeps the docs test consistent.

Run:

```bash
npm run check
npm pack --dry-run --json --registry=https://registry.npmjs.org
npm audit --omit=dev --registry=https://registry.npmjs.org
git diff --check
```

Inspect the package file list and audit findings. Stop on unassessed vulnerabilities or unexpected package contents.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src scripts tests package.json package-lock.json README.md docs/superpowers/specs/2026-12-05-stacked-context-implementation-design.md docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "feat: add configured skill discovery"
```

Expected: one commit containing implementation, tests, README, spec status, and plan `progress: 1/4`.

- [ ] **Step 9: Push, verify exact-SHA CI, and validate the release-please PR**

Record `git rev-parse HEAD` as `<milestone-sha>` immediately after the functional commit. Then run:

```bash
git status --short
git push -u origin master
gh run list --workflow=ci.yml --branch master --limit 20 --json databaseId,headSha,status,conclusion,url
gh run watch <ci-run-for-milestone-sha> --exit-status
gh run list --workflow=release.yml --branch master --limit 20 --json databaseId,headSha,displayTitle,status,conclusion,url
gh run watch <release-please-run-for-milestone-sha> --exit-status
gh pr list --state open --head release-please--branches--master--components--pi-stacked-context --json number,title,url
gh pr view <release-pr> --json baseRefName,headRefName,title,body,files,commits,url
gh api repos/zhang-stephen/pi-stacked-context/commits/master --jq .sha
```

Select both runs by exact `headSha == <milestone-sha>`; do not infer from recency alone.
Expected: clean pre-push tree, passing CI matrix and release-please run for that SHA, one PR with base `master` and the expected release-please head, expected informational version `0.1.0`, and only the current milestone plus release-managed version files. The final remote SHA must still equal `<milestone-sha>`.
Do not wait for pull-request checks on a default-`GITHUB_TOKEN` release PR. Stop if master moved, the PR contains another functional milestone or unexpected files, or branch protection cannot be satisfied without bypassing it.

- [ ] **Step 10: Rebase-merge, watch publication, and verify the tagged tree**

Recheck that remote master still equals `<milestone-sha>` immediately before merge. Then run:

```bash
gh pr merge <release-pr> --rebase --delete-branch
gh run list --workflow=release.yml --branch master --limit 10 --json databaseId,headSha,displayTitle,status,conclusion,url
gh run watch <publish-run-id> --exit-status
git fetch --tags origin
git diff --name-only <milestone-sha> pi-stacked-context-v<version>^{}
gh release view pi-stacked-context-v<version> --json tagName,url,isDraft,isPrerelease
npm view pi-stacked-context@<version> name version dist-tags --registry=https://registry.npmjs.org --json
git pull --rebase origin master
git fetch --tags origin
```

Expected: successful publish run on the tagged tree, non-draft GitHub Release, and exact official npm version. The milestone-to-tag diff may contain only `.release-please-manifest.json`, `CHANGELOG.md`, `package.json`, and `package-lock.json`; any other path blocks acceptance.
Do not start Task 2 until all succeed.

- [ ] **Step 11: Record release evidence**

Fill Release Log row 1 with the implementation commit, PR, run URL, tag, release URL, npm version, and verification date.
Mark Steps 9-11 complete, then run `npm run check` and commit:

```bash
git add docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "docs: record configuration and skills release"
git push origin master
```

---

### Task 2: Directory instructions with visibility recovery

**Files:**
- Create: `src/instructions/discover.ts`, `src/instructions/visibility.ts`, `src/instructions/inject.ts`, `src/instructions/state.ts`
- Create: `src/shared/persistence.ts`
- Modify: `src/index.ts`, `src/shared/types.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/instructions.test.ts`, `tests/unit/instruction-budgets.test.ts`, `tests/integration/instructions.test.ts`, `tests/integration/instruction-prune.test.ts`
- Track: this plan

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
Mark Steps 1-8 complete and set `progress: 2/4`; leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands.
Run the full release-gate command set from Task 1 Step 7 and inspect all results.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests README.md docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "feat: inject scoped directory instructions"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the instructions milestone, expected informational version `0.2.0`, passing exact-SHA CI, and a successful pre-merge master race check. Stop on coalescing or unexpected content.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with the current PR, run, version, and tag.
Expected: official npm `pi-stacked-context@<version>`, GitHub Release, tag, and successful publish workflow all agree.

- [ ] **Step 11: Record release evidence**

Fill Release Log row 2, mark Steps 9-11 complete, run `npm run check`, and commit/push:

```bash
git add docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "docs: record directory instructions release"
git push origin master
```

---

### Task 3: Scoped additive rule packs

**Files:**
- Create: `src/rules/discover.ts`, `src/rules/bundles.ts`, `src/rules/activate.ts`, `src/rules/tool.ts`, `src/rules/state.ts`
- Modify: `src/index.ts`, `src/shared/types.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/rules.test.ts`, `tests/unit/rule-budgets.test.ts`, `tests/integration/rules.test.ts`, `tests/integration/rule-prune.test.ts`
- Track: this plan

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
Mark Steps 1-8 complete and set `progress: 3/4`; leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands.
Run the full release gates and inspect results.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests README.md docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "feat: add scoped additive rule packs"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the rules milestone, expected informational version `0.3.0`, passing exact-SHA CI, and a successful pre-merge master race check.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with current identifiers.
Expected: tag, GitHub Release, publish run, and official npm version all agree.

- [ ] **Step 11: Record release evidence**

Fill Release Log row 3, mark Steps 9-11 complete, run `npm run check`, and commit/push:

```bash
git add docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "docs: record scoped rule packs release"
git push origin master
```

---

### Task 4: Settings, status, explain, and final acceptance

**Files:**
- Create: `src/config/ui.ts`, `src/commands/settings.ts`, `src/commands/status.ts`, `src/commands/explain.ts`
- Modify: `src/index.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/commands.test.ts`, `tests/unit/text-policy.test.ts`, `tests/integration/settings.test.ts`, `tests/integration/status.test.ts`, `tests/integration/cross-resource.test.ts`, `tests/integration/compatibility.test.ts`
- Track: this plan, the linked spec, and `docs/superpowers/STATUS.md`

- [ ] **Step 1: Verify settings editor and command APIs against installed sources**

Inspect `pi-extension-settings-tui` Global/Project editing, provenance display, atomic save, Reload-editor semantics, trust disabling, symlink refusal, size/conflict handling, and Pi command registration.
Do not implement a parallel dialog or persistence layer.
Add exact development dependencies for compatibility fixtures only if needed:

```bash
npm install --save-dev --save-exact pi-context-prune@3.2.0 pi-subdir-context@1.1.7
```

No other extension is a runtime dependency.

- [ ] **Step 2: Write failing command, provenance, compatibility, and cross-resource tests**

`tests/unit/commands.test.ts` registers a mock Pi API and asserts only `settings`, `status`, and `explain <path>` subcommands are accepted.
Assert `reload` is rejected with guidance to use native `/reload`.
`status` shows Default, Global, Project, Disabled by global policy, Clamped by budget policy, and Ignored because project is untrusted provenance without printing sensitive environment values.
`explain <path>` reports root, candidates, effective sources, scope/reference, hashes, activation, budgets, and recovery metadata without modifying context or reading unrelated session content.
Project editing is disabled for an untrusted project. Saving displays that native `/reload` is required for complete reconstruction; the settings editor's own Reload action only reloads editor state.

`tests/integration/cross-resource.test.ts` starts with all three resources enabled and proves one malformed/unreadable/budget-failing resource leaves the other two operational.
Cover startup, cwd branch activation, session resume, fork/tree navigation, compaction, pruning, `/reload`, trust rejection, and repeated no-change requests that add no instruction/rule messages.
Include real Windows drive and UNC pure-path tests and real symlink tests with explicit platform capability reporting.

`tests/integration/compatibility.test.ts` verifies the actual `pi-context-prune@3.2.0` event/prune behavior used by Tasks 2 and 3 and the native-entry boundary learned from `pi-subdir-context@1.1.7`.
Do not claim an unexecuted manual or platform test as passing.

- [ ] **Step 3: Run Task 4 tests and verify RED**

```bash
npx vitest run tests/unit/commands.test.ts tests/integration/settings.test.ts tests/integration/status.test.ts tests/integration/cross-resource.test.ts tests/integration/compatibility.test.ts
```

Expected: FAIL because command/UI modules are absent or compatibility assertions are not yet satisfied.

- [ ] **Step 4: Implement the settings editor and operational commands**

Register `/stacked-context settings`, `/stacked-context status`, and `/stacked-context explain <path>` through one Pi command handler.
Delegate editing and saving to `pi-extension-settings-tui`.
Keep status and explain read-only and reuse existing discovery/state APIs rather than parallel diagnostics logic.
Do not register an extension reload command or trigger automatic rediscovery after save.

- [ ] **Step 5: Fix only specification-required compatibility gaps exposed by tests**

Make the smallest resource-local changes needed for actual compatibility failures.
Preserve skills native ownership, instruction visible-snapshot behavior, and rule explicit recovery.
If a failure requires a behavior change not covered by the specs, stop and record an amendment instead of silently changing semantics.

- [ ] **Step 6: Run the complete verification suite**

Run:

```bash
npm run check
npm pack --dry-run --json --registry=https://registry.npmjs.org
npm audit --omit=dev --registry=https://registry.npmjs.org
git diff --check
```

Expected: all unit/integration/contract tests pass on the current platform; text policy, Biome, TypeScript, package contents, and audit assessment are clean.
After push, the existing CI matrix must pass Node 22/24 on Ubuntu and Windows before release merge.

- [ ] **Step 7: Finalize README and implementation tracking**

Update README with the full support matrix, all settings keys/defaults, three operational commands, `/reload` guidance, diagnostics, pruning/recovery behavior, compatibility versions, troubleshooting, trust/symlink/security boundaries, and known unexecuted checks if any.
Mark Steps 1-8 complete and set `progress: 4/4`; keep plan status `in-progress` and release steps unchecked until publication is verified. The Step 8 checkbox becomes true when its commit lands.
Run the release gates again after the final documentation edit.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests package.json package-lock.json README.md docs/superpowers/plans/2026-12-05-stacked-context-implementation.md
git commit -m "feat: add stacked context operations and diagnostics"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the operations/diagnostics milestone, expected informational version `0.4.0`, passing exact-SHA CI, a successful pre-merge master race check, and no earlier milestone coalesced.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with current identifiers.
Expected: successful publish workflow, matching tag/GitHub Release/npm version, and synchronized local master/tags.

- [ ] **Step 11: Record the release and close out the spec/plan**

Fill Release Log row 4 and mark Steps 9-11 complete.
Verify every task checkbox is checked and `progress: 4/4`.
Set this plan's status to `done`, the linked spec's status to `done`, and move both entries from Active to Done in `docs/superpowers/STATUS.md`.
Run `npm run check`, then commit and push the docs-only closeout:

```bash
git add docs/superpowers/plans/2026-12-05-stacked-context-implementation.md docs/superpowers/specs/2026-12-05-stacked-context-implementation-design.md docs/superpowers/STATUS.md
git commit -m "docs: close out stacked context implementation"
git push origin master
```

Expected: final plan/spec done, STATUS index matches, working tree clean, and no new functional release required for the closeout.

---

## Release Log

Fill only after the corresponding publication and verification have completed.

| Milestone | Functional commit | Release PR | Publish run | Tag and GitHub Release | npm verification | Record commit |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Configuration and skills | pending | pending | pending | pending | pending | pending |
| 2. Directory instructions | pending | pending | pending | pending | pending | pending |
| 3. Scoped rule packs | pending | pending | pending | pending | pending | pending |
| 4. Operations and hardening | pending | pending | pending | pending | pending | pending |

## Execution stop conditions

- A Pi or dependency API cannot implement the accepted specification without a prohibited replacement.
- Any RED test fails for an unexpected reason, any required check fails, or package/audit inspection is unresolved.
- Project trust, path containment, symlink handling, or budget atomicity would be weakened.
- A release PR contains unexpected files or multiple functional milestones.
- Remote master moves after milestone verification, the release PR/base/head/diff is inconsistent, or the tag differs from the milestone outside release-managed version files.
- Rebase merge, tag creation, GitHub Release, publish workflow, or official npm verification fails.
- The next action exceeds the goal-mode authorization boundary.
- Updating a checkbox, front-matter, README, STATUS, or Release Log would claim unfinished work as complete.
