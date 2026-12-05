# Engineering and Contribution Standards

- Project: `pi-stacked-context`
- Repository: `git@github.com:zhang-stephen/pi-stacked-context.git`
- Status: Accepted engineering specification
- Date: 2026-12-05

## 1. Purpose

Define the runtime, language, source layout, dependency policy, testing strategy, Git conventions, and release gates for the implementation.

Behavioral requirements remain owned by the resource specifications:

- `specs/skills.md`
- `specs/instructions.md`
- `specs/rules.md`
- `specs/configuration.md`

## 2. Runtime and package model

- Node.js: `>=22.19.0`, matching the verified Pi runtime requirement.
- Pi: `@earendil-works/pi-coding-agent >=1.8.0` for the API baseline.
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
- LF line endings.
- UTF-8 without BOM.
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

- Do not commit `node_modules`, coverage, logs, local task state, credentials, or packed tarballs.
- Do not amend or rewrite published/shared history without explicit operator approval.
- `origin` is the canonical remote; do not add replacement remotes without explanation.

## 13. Documentation and spec changes

Behavior changes require the corresponding spec update in the same change set.

Code comments and README examples must not contradict accepted specs. If implementation reveals an infeasible API assumption, stop and record the evidence before changing behavior.

Contributor-facing instructions live in `AGENTS.md` and `CONTRIBUTING.md`; detailed rationale remains in specs rather than being duplicated everywhere.

## 14. Continuous integration

`.github/workflows/ci.yml` runs on pull requests and pushes to `master`.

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

An authorized release follows this flow:

1. Conventional Commits on `master` cause release-please to open or update a release PR.
2. The operator reviews the release PR and explicitly authorizes its merge.
3. Merging creates the component-prefixed tag and GitHub release.
4. The publish job checks out that tag and runs `npm ci`, `npm run check`, and `npm pack --dry-run`.
5. npm publication uses Trusted Publishing with GitHub OIDC and `--provenance --access public`.

No npm token is stored in the repository. The npm package's trusted publisher must authorize `zhang-stephen/pi-stacked-context` and `.github/workflows/release.yml`. Missing first-package setup or publisher permission is a release blocker to report, not a reason to switch to an ad-hoc token.

A single explicitly authorized bootstrap exception was used for `pi-stacked-context@0.0.0-stage`: a registry-only stub containing only `package.json` and README was manually published to reserve the package name and enable Trusted Publisher setup. The repository's no-op `0.0.0` source package was validated but not manually published. The placeholder has no tag and leaves the release-please manifest at `0.0.0`. No further manual-publish exception is permitted.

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
