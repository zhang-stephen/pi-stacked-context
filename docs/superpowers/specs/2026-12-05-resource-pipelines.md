---
title: Resource Pipelines
status: in-progress
plan:
  - ../plans/2026-12-05-resource-pipelines.md
  - ../plans/2026-12-05-configured-skill-discovery.md
  - ../plans/2026-12-05-directory-instructions.md
  - ../plans/2026-12-05-additive-rule-packs.md
  - ../plans/2026-12-05-operations-and-diagnostics.md
---

# Resource Pipelines

Date: 2026-12-05

## Problem

The repository has accepted detailed behavior specifications and a verified npm/release-please bootstrap, but the extension still exports a no-op factory.
The next phase needs a durable, task-tracked design and implementation plan that an autonomous goal-mode runner can execute without rediscovering architectural decisions or combining multiple releases.

## Normative Sources

This design consolidates sequencing and delivery decisions.
The following documents remain authoritative for detailed behavior:

- `docs/superpowers/specs/2026-12-05-configuration.md`: layered settings, trust, adapters, roots, ignores, budgets, settings UI, and diagnostics.
- `docs/superpowers/specs/2026-12-05-skills.md`: skill-root discovery and native Pi handoff.
- `docs/superpowers/specs/2026-12-05-instructions.md`: scoped instruction attachment, visibility-aware deduplication, budgets, and recovery.
- `docs/superpowers/specs/2026-12-05-rules.md`: scoped rule pointers, explicit rule loading, pruning, refresh, and persistence.
- `docs/superpowers/specs/2026-12-05-engineering.md`: runtime, dependencies, testing, commits, CI, and releases.

If this design conflicts with a detailed behavioral specification, stop and resolve the specification before implementation.
Do not infer runtime priority between resources.

## Architecture

The extension has three resource pipelines sharing only resource-neutral infrastructure:

1. Skills discover valid `SKILL.md` roots and return `skillPaths` through Pi resource discovery.
   Pi owns parsing, loading, deduplication, and invocation.
2. Instructions discover applicable `AGENTS.override.md`, `AGENTS.md`, and `CLAUDE.md` files below the extension boundary and atomically append newly visible content to successful read results.
3. Rules discover `.agents/rules` and `.claude/rules`, activate scoped pointers, and return prunable bodies only through the explicit `stacked_context_rules` tool.

Shared infrastructure provides validated configuration, native path handling, glob evaluation through a maintained dependency, trust checks, root discovery, diagnostics, and persistence.
It must not merge the three resource lifecycle models.

Startup and native `/reload` reconstruct state.
No watcher, bash-path parser, automatic source refresh, custom reload command, ACP invocation, or network discovery is added.

## Delivery Strategy

Use four functional milestones.
Each milestone is one focused `feat` or `fix` commit containing implementation, tests, required specification changes, plan checkbox/progress updates, and a truthful README update.

Expected versions are informational only.
With the current `0.0.0` manifest and `bump-minor-pre-major`, the expected sequence is `0.1.0`, `0.2.0`, `0.3.0`, and `0.4.0`.
Release-please remains authoritative.

### Milestone 1: Configuration and Skills

Implement the shared configuration foundation and the complete skills pipeline:

- Validate global and trusted-project configuration with field-level isolation.
- Implement configured skill adapters, root patterns, ignores, deterministic candidate ordering, and native path deduplication.
- Reuse `pi-extension-settings-tui` and a maintained glob implementation only after verifying their installed APIs and Windows behavior.
- Return skill roots through the supported Pi resource-discovery API.
- Reconstruct discovery on startup and `/reload`.
- Add unit and real-filesystem integration tests for trust, nested roots, invalid candidates, unreadable sources, Windows paths, and reload.
- Update README with installation, supported skills behavior, configuration examples, diagnostics, and explicit instructions/rules not-yet-supported notes.

### Milestone 2: Directory Instructions

Implement the complete instructions pipeline without changing skills semantics:

- Select applicable candidates for successful file reads using native path operations and Pi-compatible ordering.
- Append one atomic context block without mutating the original read result in place.
- Track model visibility rather than relying on session-only injected flags.
- Enforce per-file, per-injection, and visible-total budgets without silent truncation.
- Handle context events, compaction, pruning, reload, persistence, and resumed sessions as specified.
- Add tests for nested scopes, duplicate instructions, pruned results, compaction, multiple files, budget boundaries, trust, and Windows paths.
- Update README with instruction precedence, scope, recovery, budgets, and limitations.

### Milestone 3: Scoped Rule Packs

Implement the complete rules pipeline without merging it into instructions:

- Discover rule bundles and determine scope from directory structure; skip and report source-harness conditional frontmatter such as `paths:`.
- Register `stacked_context_rules` with exactly one of `scopeRef`, `directory`, or `listActive`; validate stable scope references and active directories.
- Inject and replace scoped pointers on the specified session and tool events.
- Return bounded, prunable rule bodies with stable ordering and explicit invalid-reference errors.
- Integrate refresh, persistence, compaction, pruning, budgets, and cache behavior.
- Add tests for activation/deactivation, scope transitions, invalid references, skipped conditional frontmatter, budget failures, prune recovery, reload, trust, and Windows paths.
- Update README with rule discovery, pointer recovery, tool examples, scope semantics, and limitations.

### Milestone 4: Operations and Cross-Resource Hardening

Complete the shared operational surface and final acceptance coverage:

- Finish the native settings UI plus read-only status and explanation commands required by the detailed specifications.
- Expose consistent candidate, effective-configuration, activation, budget, and recovery diagnostics without reading unrelated session content.
- Run cross-resource tests for startup, branch/session restoration, compaction, pruning, `/reload`, trust changes, and partial failures.
- Complete compatibility tests against `pi-context-prune@3.2.0`, `pi-subdir-context@1.1.7`, and the supported Pi API baseline.
- Close coverage gaps for symlinks, unreadable files, case behavior, UNC paths, and resource isolation.
- Update README with the complete support matrix, settings/status/explain usage, troubleshooting, compatibility, and security boundaries.

## Tracking Model

Use the `pi-annotate-anything` spec/plan discipline:

- This spec and all plans are flat files under `docs/superpowers/` with YAML front-matter and semantic slugs.
- The main plan starts at `progress: 0/4`; each milestone plan starts at `progress: 0/1` and contains the task checkboxes.
- Each milestone implementation commit checks its Step 8 and advances both progress counters.
- After each release, a docs-only commit records evidence in the main Release Log, marks the milestone plan done, and moves its STATUS entry to Done.
- Final closeout marks all related specs and plans done and moves every remaining STATUS entry to Done.

Done documents are immutable.
Later behavior changes require new linked specs and plans.

## Serial Release Protocol

For each milestone:

1. Run `npm run check`, `npm pack --dry-run --json --registry=https://registry.npmjs.org`, `npm audit --omit=dev --registry=https://registry.npmjs.org`, and `git diff --check`. Assess audit findings, inspect intended package contents, and require a clean tree before push.
2. Commit the milestone with its README and tracking updates, then record its full commit SHA as `<milestone-sha>`.
3. Push the current `master` state to `origin` under the plan-scoped operator authorization.
4. Use `gh run list --workflow=ci.yml --branch master` to select the run whose `headSha` is exactly `<milestone-sha>`, then run `gh run watch <ci-run-id> --exit-status`. This push CI matrix is the pre-merge check gate; do not wait for checks on a release PR created by the default `GITHUB_TOKEN`.
5. Select and watch the release-please run associated with the same `<milestone-sha>`. Identify the release PR with `gh pr list`; use `gh pr view` to verify base `master`, the expected release-please head branch, and only the current milestone plus release-managed version files.
6. Immediately before merging, query `gh api repos/zhang-stephen/pi-stacked-context/commits/master --jq .sha` and require it still equals `<milestone-sha>`. If master moved, stop and revalidate instead of rebasing onto unreviewed content.
7. Rebase-merge only that release PR with `gh pr merge <release-pr> --rebase --delete-branch`. Merge commits and squash merges are forbidden. If branch protection requires checks that the default-token PR cannot receive, stop rather than bypassing protection.
8. Watch the publish workflow with `gh run list --workflow=release.yml` and `gh run watch <publish-run-id> --exit-status`. The publish job reruns checks on the tagged tree before npm publication.
9. Fetch the tag and compare it with `<milestone-sha>`. Only `.release-please-manifest.json`, `CHANGELOG.md`, `package.json`, and `package-lock.json` may differ; any other change is a stop condition.
10. Verify the tag and GitHub Release with `gh`, and verify the exact npm version against `https://registry.npmjs.org`.
11. Run `git pull --rebase origin master` and `git fetch --tags origin`.
12. Record release evidence in the plan with a docs-only commit and push it.
13. Start the next milestone only after all prior steps succeed.

Never create a normal release tag manually or run routine `npm publish`.
The local annotated tag `baseline/goal-execution-2026-12-05` is an execution baseline only and is never pushed or treated as a release.

## Authorization Boundary

The operator's goal-mode handoff for this approved plan authorizes:

- pushes to `origin/master` containing the baseline, planned milestone commits, and their release-record documentation commits;
- rebase merges of only the release-please PR corresponding to the current verified milestone after required checks pass.

It does not authorize merging other PRs, changing branch protection, bypassing checks, rotating credentials, creating normal release tags manually, or publishing outside the existing workflow.

## Text and Documentation Constraints

- All specs, plans, code, comments, tests, commit messages, and README content use English.
- Text files use LF only and UTF-8 without BOM.
- Allowed characters are ASCII, Han script characters, and emoji. All punctuation and symbols use ASCII.
- Add an automated text-policy check for tracked and untracked, non-ignored files and include it in `npm run check` and CI.
- Every functional milestone updates README in the same implementation commit.

## Stop Conditions

Stop and report instead of improvising when:

- a Pi or dependency API contradicts a normative specification;
- a required check or publish workflow fails;
- a release PR contains unexpected changes or more than one functional milestone;
- trust, sandbox, or path behavior cannot be implemented without weakening a boundary;
- the next action needs permission outside the authorization boundary;
- a documentation status update would misrepresent unfinished work.

## Completion

The plan is complete only when all four milestones are implemented and published serially, all acceptance checks pass, README matches the released behavior, the Release Log contains verified evidence, and the spec/plan/STATUS closeout is committed.
