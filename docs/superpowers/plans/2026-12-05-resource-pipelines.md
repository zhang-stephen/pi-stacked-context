---
title: Resource Pipelines - Release Plan
status: done
progress: 4/4
spec: ../specs/2026-12-05-resource-pipelines.md
---

# Resource Pipelines - Release Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use goal-mode execution with executing-plans, or subagent-driven-development when explicitly requested. Implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement and serially publish configured cross-harness skill discovery, scoped directory instructions, and recoverable additive rule packs for Pi.

**Architecture:** Three resource-specific pipelines share validated configuration, native path/glob helpers, diagnostics, and branch-local persistence without sharing lifecycle semantics. Skills return roots to Pi, instructions augment successful read results, and rules use stable pointers plus an explicit retrieval tool. Four functional commits produce four separate release-please releases.

**Tech stack:** Node.js >=22.19.0, TypeScript ESM strict, Pi >=1.8.0 and jiti, `pi-extension-settings-tui`, `tinyglobby`, Vitest, Biome, npm, GitHub CLI, release-please, and npm Trusted Publishing.

**Spec:** `docs/superpowers/specs/2026-12-05-resource-pipelines.md`. Read that spec and all five detailed specifications under `docs/superpowers/specs/` before starting. The detailed specifications own behavior.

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
- Main `progress: n/4` counts landed functional commits; each milestone plan uses `progress: n/1`. Release steps and Release Log evidence are checked only after publication succeeds.
- Every milestone release updates its plan status and STATUS Active/Done placement in the same docs-only release-record commit.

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

## Milestone Plans

Execute these flat plan files in order. Do not start the next milestone until the previous release and Release Log update are complete.

| Milestone | Plan | Step progress |
| --- | --- | --- |
| 1 | [Configured Skill Discovery](2026-12-05-configured-skill-discovery.md) | 1/1 |
| 2 | [Directory Instructions](2026-12-05-directory-instructions.md) | 1/1 |
| 3 | [Additive Rule Packs](2026-12-05-additive-rule-packs.md) | 1/1 |
| 4 | [Operations and Diagnostics](2026-12-05-operations-and-diagnostics.md) | 1/1 |

---

## Release Log

Fill only after the corresponding publication and verification have completed.

| Milestone | Functional commit | Release PR | Publish run | Tag and GitHub Release | npm verification | Record commit |
| --- | --- | --- | --- | --- | --- | --- |
| 1. Configuration and skills | `513fabf8f454d3f2bf1fad834b170a1e91bbee50`; exact-SHA CI run `47497558977` | `#1`; rebase-merged 2026-12-05 | `47498255836`; Trusted Publishing succeeded | `pi-stacked-context-v1.0.0` at `3a1517424d6a25065b53a5b72198600391797c7b`; [GitHub Release](https://github.com/zhang-stephen/pi-stacked-context/releases/tag/pi-stacked-context-v1.0.0) | `pi-stacked-context@1.0.0`; `latest: 1.0.0`; registry time `2026-12-05T08:19:30.276Z` | `docs: record configured skill discovery release` (this commit) |
| 2. Directory instructions | `6e604795508fe60cb8e9180b58cea6ce92b864e2`; exact-SHA CI run `47501623303` | `#2`; rebase-merged 2026-12-05 | `47501790810`; Trusted Publishing succeeded | `pi-stacked-context-v1.1.0` at `90a157af251c1d043104a72ed2cc08e015c1772f`; [GitHub Release](https://github.com/zhang-stephen/pi-stacked-context/releases/tag/pi-stacked-context-v1.1.0) | `pi-stacked-context@1.1.0`; `latest: 1.1.0`; registry time `2026-12-05T09:00:39.008Z` | `docs: record directory instructions release` (this commit) |
| 3. Scoped rule packs | `aa643689fa80a56f3d38a9a43c5d56a54432664b`; Windows alias fix `3876bc4c1249066479109b3b34c861c675361818`; exact-SHA CI run `47516503065` | `#3`; rebase-merged 2026-12-05 | `47516717304`; Trusted Publishing succeeded | `pi-stacked-context-v1.2.0` at `1aecafac573cf9deece06663f02dfd7e6778ac31`; [GitHub Release](https://github.com/zhang-stephen/pi-stacked-context/releases/tag/pi-stacked-context-v1.2.0) | `pi-stacked-context@1.2.0`; `latest: 1.2.0`; registry time `2026-12-05T11:55:34.037Z` | `docs: record scoped rule packs release` (this commit) |
| 4. Operations and hardening | `540a83cca3fbc8dbef0a019e16fd757b5a603de1`; Windows alias fix `e2bc775fa59a3f3dfc4c2ef6ca49fa2a37453c7e`; exact-SHA CI run `47520095064` | `#4`; rebase-merged 2026-12-05 | `47520311644`; Trusted Publishing succeeded | `pi-stacked-context-v1.3.0` at `2e94bbb9025101bed74d86bf76ae05ebf646940e`; [GitHub Release](https://github.com/zhang-stephen/pi-stacked-context/releases/tag/pi-stacked-context-v1.3.0) | `pi-stacked-context@1.3.0`; `latest: 1.3.0`; registry time `2026-12-05T12:38:30.121Z` | `docs: close out stacked context implementation` (this commit) |

## Execution stop conditions

- A Pi or dependency API cannot implement the accepted specification without a prohibited replacement.
- Any RED test fails for an unexpected reason, any required check fails, or package/audit inspection is unresolved.
- Project trust, path containment, symlink handling, or budget atomicity would be weakened.
- A release PR contains unexpected files or multiple functional milestones.
- Remote master moves after milestone verification, the release PR/base/head/diff is inconsistent, or the tag differs from the milestone outside release-managed version files.
- Rebase merge, tag creation, GitHub Release, publish workflow, or official npm verification fails.
- The next action exceeds the goal-mode authorization boundary.
- Updating a checkbox, front-matter, README, STATUS, or Release Log would claim unfinished work as complete.
