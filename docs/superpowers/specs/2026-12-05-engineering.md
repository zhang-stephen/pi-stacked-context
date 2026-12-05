---
title: Engineering and Contribution Standards
status: in-progress
plan: ../plans/2026-12-05-resource-pipelines.md
---

# Engineering and Contribution Standards

- Project: `pi-stacked-context`
- Repository: `git@github.com:zhang-stephen/pi-stacked-context.git`

## 1. Purpose

Define the runtime, language, source layout, dependency policy, testing strategy, Git conventions, and release gates for the implementation.

Behavioral requirements remain owned by the resource specifications:

- `docs/superpowers/specs/2026-12-05-skills.md`
- `docs/superpowers/specs/2026-12-05-instructions.md`
- `docs/superpowers/specs/2026-12-05-rules.md`
- `docs/superpowers/specs/2026-12-05-configuration.md`

## 2. Runtime and package model

- Node.js: `>=22.19.0`, matching the verified Pi runtime requirement.
- Pi: `@earendil-works/pi-coding-agent >=1.8.0` for the API and local development baseline; the published peer manifest range must be `*` because Pi supplies this host package (see section 6).
- Language: TypeScript with ECMAScript modules.
- Package manager: npm with a committed `package-lock.json`.
- Extension entry: `src/index.ts` with the default export required by Pi.
- Keywords: include `pi-package` and `pi-extension`.
- License: MIT; see the root `LICENSE` file.
- Package access: public when release is explicitly requested.

Pi already executes TypeScript extensions through jiti. V1 ships readable TypeScript source and does not add a transpiler or bundler merely to produce another JavaScript copy.

Typechecking uses `tsc --noEmit`. A build step may be introduced later only for a demonstrated packaging or compatibility requirement.

## 3. Source layout

The initial implementation should converge on:

```text
src/
  index.ts
  config/
    schema.ts
    settings.ts
  discovery/
    roots.ts
    paths.ts
    adapters.ts
  skills/
    discover.ts
  instructions/
    discover.ts
    inject.ts
    state.ts
  rules/
    discover.ts
    bundles.ts
    tool.ts
  commands/
    settings.ts
    status.ts
    explain.ts
  shared/
    diagnostics.ts
    persistence.ts
    types.ts
tests/
  unit/
  integration/
  fixtures/
specs/
```

Small modules may be colocated initially, but skills, instructions, and rules must not share a loader that erases their behavioral boundaries.

Shared code belongs in `discovery` or `shared` only when it is genuinely resource-neutral.

## 4. TypeScript rules

Use strict compiler settings including:

```text
target: ES2023
module: ESNext
moduleResolution: Bundler
strict: true
noUncheckedIndexedAccess: true
exactOptionalPropertyTypes: true
noImplicitOverride: true
noFallthroughCasesInSwitch: true
noUnusedLocals: true
noUnusedParameters: true
verbatimModuleSyntax: true
isolatedModules: true
forceConsistentCasingInFileNames: true
skipLibCheck: true
noEmit: true
```

Coding requirements:

- Use named exports internally; reserve the default export for Pi's extension entry.
- Use explicit return types at exported/module boundaries.
- Use `unknown` and narrowing instead of `any` for external data.
- Use `readonly` fields and pure transformations for configuration and discovery results where practical.
- Do not mutate input event messages or configuration objects unless Pi's API explicitly requires mutation.
- Use `.js` specifiers for relative ESM imports when needed by the runtime; do not introduce path aliases.
- Do not use `// @ts-ignore`. A narrowly justified `@ts-expect-error` requires an explanatory comment.
- Do not suppress strictness with non-null assertions unless a local invariant is documented and tested.

## 5. Formatting and linting

Use Biome as the single formatter and linter rather than separate Prettier/ESLint stacks.

Defaults:

- Two-space indentation.
- LF line endings only; reject CRLF and bare CR.
- UTF-8 without BOM.
- Text characters are limited to ASCII, Han script characters, and emoji. Use ASCII punctuation and symbols; do not use curly quotes, Unicode dashes, Unicode arrows, or mathematical symbol substitutes.
- `scripts/check-text.mjs` and `npm run check:text` enforce line endings and allowed characters for tracked and untracked, non-ignored text files. The aggregate `npm run check` includes this check.
- Final newline.
- Double quotes in TypeScript.
- Semicolons.
- Trailing commas where valid.
- 100-column target; readability takes priority over mechanically joining lines.
- Organize imports automatically.

Naming:

- Files: `kebab-case.ts` when introducing multiword filenames; existing short names may remain single words.
- Types/classes: `PascalCase`.
- Functions/variables: `camelCase`.
- Adapter IDs and configuration keys: stable lowercase kebab-case where user-facing.
- Constants: `camelCase` by default; reserve `SCREAMING_SNAKE_CASE` for true global constants.

Comments explain constraints and reasons, not restate syntax. Public behavioral invariants should link to the relevant spec section.

## 6. Dependency policy

Preference order:

1. Node standard library.
2. Documented Pi APIs and packages.
3. A maintained direct npm dependency with a clear size/security advantage.
4. Custom code only when the above cannot express the requirement.

Expected dependencies:

- `pi-extension-settings-tui` for settings schema, persistence, and dialog.
- A maintained glob implementation such as `tinyglobby`, selected after API/platform review.
- Pi packages as peer/development dependencies according to their runtime role.

Host-provided packages such as `@earendil-works/pi-coding-agent` are peer dependencies with the `"*"` range required by the official Pi package manifest rules, and they are never bundled.
The `>=1.8.0` API baseline is declared by the `^1.8.0` devDependency, so local typechecking, tests, and packaging run against an installation that satisfies that floor.
That floor is a development expectation, not a published install gate: Pi resolves the host package itself.

Rules:

- Do not import transitive dependencies.
- Do not depend on another extension being installed.
- Do not shell out for path handling, globbing, hashing, settings, or JSON manipulation.
- Do not add a framework for a single small utility.
- Every new runtime dependency requires a short justification in its commit or PR.
- Review licenses, maintenance, Node 22 support, and Windows behavior before adding dependencies.
- Behavior learned from another extension is reimplemented from its public behavior/specification; copied code requires license-compatible attribution.

## 7. Error handling and diagnostics

- Missing optional resources are normal outcomes, not exceptions.
- Invalid configuration is reported and isolated to the affected field.
- One unreadable candidate must not fail an entire discovery pass.
- Never silently truncate instructions or rules.
- Errors include operation, adapter/scope, and native path where useful.
- Do not print environment secrets, access tokens, full sensitive configuration values, or credential files.
- Avoid empty `catch` blocks and blanket catches that convert programming errors into missing resources.
- Preserve structured diagnostics so status/explain output and tests can inspect them.

## 8. Prompt and cache discipline

- Keep native system prompts stable unless a specification explicitly changes them.
- Do not rewrite historical messages.
- Do not emit unchanged pointers or snapshots.
- Instructions are appended only to their triggering read result.
- Rules bodies are returned only by the rules tool.
- Skills are passed only to native Pi resource discovery.
- Visibility bookkeeping must not itself modify the outgoing context.

## 9. Security and trust

- Gate project settings with `ctx.isProjectTrusted()`.
- Never execute discovered Markdown, frontmatter, hooks, or bundled scripts.
- Do not invoke other harnesses, ACP, or remote APIs.
- Keep project discovery inside computed boundaries.
- Do not recursively follow directory symlinks.
- Use `path.relative()` rather than string prefixes for containment.
- Do not read project settings from an untrusted project.
- Tests must include adversarial paths, symlink cycles, malformed configuration, and trust-disabled cases.

## 10. Testing strategy

Use Vitest.

Prefer real temporary directories for filesystem integration tests over a large mocked filesystem. Pure merge, hashing, and scope calculations should be tested as pure functions.

### Unit coverage

- Adapter field inheritance and null/blank disabling.
- Effective budgets and feature switches.
- Root marker selection and empty root patterns.
- Optional `skills` suffix handling.
- Scope and content hashes.
- Candidate selection and deterministic ordering.
- Bundle construction and source labeling.
- Budget rejection and diagnostics.

### Integration coverage

- Deep nested reads and sibling exclusion.
- Discovery above cwd from a repository root.
- Native skill path handoff.
- Read-result instruction injection and visible deduplication.
- Re-injection after a result disappears from model-visible context.
- Rule pointer, tool loading, and repeated recovery.
- Simulated `pi-context-prune@3.2.0` `agent-message` behavior.
- Compact/reload refresh versus ordinary stale snapshots.
- Session persistence, resume, and branch restoration.
- Trusted versus untrusted project settings.

### Platform coverage

CI runs at least:

```text
ubuntu-latest
windows-latest
```

Tests include Windows drive paths and UNC validation where meaningful. Platform-specific tests must use Node path APIs rather than hard-coded separators.

### Fixtures

- Keep fixtures small and explicit.
- Do not commit credentials or real user configuration.
- Temporary repositories are created under the OS temp directory and cleaned up after tests.
- Symlink tests are conditionally reported when the platform cannot create them; they are not silently counted as passes.

## 11. Required checks

After package bootstrap, the standard commands are:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
```

A single aggregate command may be provided as:

```bash
npm run check
```

Every completion claim must cite fresh command output from the current checkout. Historical green output does not verify new edits.

Before release, additionally inspect:

```bash
npm pack --dry-run
npm audit --omit=dev
```

Audit findings are assessed rather than blindly fixed with breaking upgrades.

## 12. Git conventions

- Current trunk: `master`.
- Use focused commits; do not mix unrelated specification, implementation, and generated-file churn.
- Use English Conventional Commits:

```text
feat: ...
fix: ...
docs: ...
test: ...
refactor: ...
perf: ...
chore: ...
```

- Each approved functional milestone is one independently verifiable `feat` or `fix` commit containing its implementation, tests, necessary specification changes, README support-matrix updates, and spec/plan tracking updates.
- Every functional milestone updates `README.md` in the same milestone commit.
- Pure documentation, test-only, refactor, release-record, or maintenance commits do not require a standalone release.
- An approved goal-mode plan may carry explicit, scoped operator authorization to push its planned commits and rebase-merge only their corresponding release-please PRs after all gates pass.
- Do not commit `node_modules`, coverage, logs, local task state, credentials, or packed tarballs.
- Do not amend or rewrite published/shared history without explicit operator approval.
- `origin` is the canonical remote; do not add replacement remotes without explanation.

## 13. Documentation and spec changes

Behavior changes require the corresponding spec update in the same change set.

Code comments and README examples must not contradict accepted specs. If implementation reveals an infeasible API assumption, stop and record the evidence before changing behavior.

Contributor-facing instructions live in `AGENTS.md` and `CONTRIBUTING.md`; detailed rationale remains in specs rather than being duplicated everywhere.

## 14. Continuous integration

`.github/workflows/ci.yml` runs only on pushes to `master`.
~~It runs on pull requests and pushes to `master`.~~ Superseded: pull-request triggers were removed.
No `pull_request` trigger and no job-level `if` guard exist, matching the verified solution in `zhang-stephen/pi-annotate-anything`.
Release-please opens its pull request from a default-token branch, so pull-request workflow runs on that branch wait for approval and have expired as failed phantom zero-job runs across releases; the `if` guard left that approval gate in place, so the trigger itself was removed.
Pull requests therefore carry no CI run of their own, and the exact-milestone-SHA push run stays the mandatory gate before a release PR merge.
This relaxes no branch-protection requirement: no personal access token is added, permissions stay `contents: read`, and the merge rules in section 15 are unchanged.

The matrix covers Node 22 and 24 on Ubuntu and Windows. Each job runs:

1. `npm ci`
2. `npm run check`

The aggregate check includes format, lint, typecheck, and tests. Release publication additionally performs a package dry-run.

## 15. Release automation and gates

Use Semantic Versioning. Release-please owns package versions, `CHANGELOG.md`, release PRs, tags, and GitHub releases.

Configuration lives in:

- `release-please-config.json`
- `.release-please-manifest.json`
- `.github/workflows/release.yml`

The initial manifest version is `0.0.0`; with `bump-minor-pre-major`, the first feature release becomes `0.1.0`. Tags use `pi-stacked-context-vX.Y.Z`, matching the reference repository's component-prefixed format.

Never manually edit the package version or changelog, run `npm version`, create release tags, or run `npm publish` for routine releases.

An authorized release follows this serial flow:

1. Before push, require a clean tree, fresh `npm run check`, `npm pack --dry-run`, assessed `npm audit --omit=dev` findings, intended package contents, matching specs/README/tracking, and no credentials or local settings. Record the full milestone commit SHA.
2. Push only the current verified milestone and its documentation updates to `master` under explicit or plan-scoped authorization.
3. Select the `ci.yml` push run whose `headSha` exactly equals the milestone SHA and watch it with `gh run watch <ci-run-id> --exit-status`. This exact-SHA matrix is the mandatory pre-merge CI gate. A release PR created by the default `GITHUB_TOKEN` is not expected to trigger its own pull-request checks, and `ci.yml` intentionally has no `pull_request` trigger, so the release branch cannot produce approval-gated phantom runs. Ordinary pull requests also carry no CI run, so their verification relies on the milestone push run plus review, not on pull-request checks. Removing the trigger relaxes no branch-protection requirement and permits no check bypass: the exact-SHA push run remains mandatory, and the merge rules below are unchanged.
~~The `ci.yml` check job skips exactly the release-please head branch as a redundant rerun of the gate while ordinary pull requests still run the workflow.~~ Superseded: a job-level skip still left the pull-request approval gate, so the trigger itself was removed instead.
4. Watch the release-please run for the same milestone SHA. Use `gh pr list` and `gh pr view` to verify base `master`, the expected release-please head branch, only the current milestone, and only release-managed version file changes.
5. Immediately before merge, query the remote `master` SHA with `gh api` and require it still equals the milestone SHA. If master moved, stop and revalidate instead of merging onto unreviewed content.
6. Rebase-merge only that release PR with `gh pr merge <release-pr> --rebase --delete-branch`. Rebase is the only permitted PR merge method; merge commits and squash merges are forbidden. Never bypass branch protection if required PR checks are unavailable.
7. Merging creates the component-prefixed tag and GitHub release. Watch the publish run with `gh run list --workflow=release.yml` and `gh run watch <publish-run-id> --exit-status`. The publish job checks out that tag and runs `npm ci`, `npm run check`, and `npm pack --dry-run`; npm publication uses Trusted Publishing with GitHub OIDC and `--provenance --access public`.
8. Fetch the tag and compare it with the milestone SHA. Only `.release-please-manifest.json`, `CHANGELOG.md`, `package.json`, and `package-lock.json` may differ. Verify the expected tag, GitHub Release, and exact npm version against `https://registry.npmjs.org`, then run `git pull --rebase origin master` and `git fetch --tags origin`.
9. Record release evidence in the plan's Release Log with a docs-only commit. Do not start or push the next functional milestone until this verification succeeds.

Expected version numbers in plans are informational; release-please outputs remain authoritative. Never batch two functional milestones into one release unless the operator approves a replan.

No npm token is stored in the repository. The npm package's trusted publisher must authorize `zhang-stephen/pi-stacked-context` and `.github/workflows/release.yml`. Missing first-package setup or publisher permission is a release blocker to report, not a reason to switch to an ad-hoc token.

A single explicitly authorized bootstrap exception was used for `pi-stacked-context@0.0.0-stage`: a registry-only stub containing only `package.json` and README was manually published to reserve the package name and enable Trusted Publisher setup. The repository's no-op `0.0.0` source package was validated but not manually published. The placeholder has no release tag and leaves the release-please manifest at `0.0.0`. No further manual-publish exception is permitted. A local annotated `baseline/goal-execution-YYYY-MM-DD` tag is an execution marker only, is never pushed, and is not a release.

A release still requires a clean working tree, fresh checks, matching specs/README, intended package contents, and no credentials or local settings. Do not create accounts, broaden permissions, rotate credentials, or bypass branch protection.

## 16. Explicitly rejected engineering choices

- Adding a bundler without a demonstrated need.
- Maintaining parallel Prettier and ESLint stacks.
- Implementing a custom glob or path engine.
- Shipping generated `dist` while source-only Pi loading is sufficient.
- Mocking away all real cross-platform filesystem behavior.
- Claiming success from stale or unobserved test output.
- Publishing automatically merely because checks pass.
- Manual version bumps, changelog edits, tags, or routine npm publication outside release-please.
- Long-lived npm tokens instead of GitHub OIDC Trusted Publishing.
