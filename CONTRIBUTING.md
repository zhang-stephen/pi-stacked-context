# Contributing to pi-stacked-context

Thank you for contributing. This project intentionally keeps a small implementation on top of Node and Pi rather than recreating harness behavior.

## Prerequisites

- Node.js 22.19 or newer.
- npm.
- Pi 1.8 or newer for local extension testing.

## Read the specifications

Read `docs/superpowers/STATUS.md` for active execution documents and `docs/superpowers/AGENTS.md` for their tracking protocol.
Then start with the specification for the area you are changing:

| Area | Specification |
| --- | --- |
| Skill directory discovery | `docs/superpowers/specs/2026-12-05-skills.md` |
| AGENTS/CLAUDE instructions | `docs/superpowers/specs/2026-12-05-instructions.md` |
| Additive rule packs | `docs/superpowers/specs/2026-12-05-rules.md` |
| Settings, adapters, roots, budgets | `docs/superpowers/specs/2026-12-05-configuration.md` |
| Runtime, style, testing, release | `docs/superpowers/specs/2026-12-05-engineering.md` |

Update the relevant specification whenever behavior changes.

## Development workflow

After the package is bootstrapped:

```bash
npm ci
npm run check
```

Individual checks are:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
```

Format fixes and lint fixes are separate from behavioral changes where practical.

Use real temporary directories for discovery tests. Test both success and boundary behavior: missing files, unreadable paths, deep nesting, siblings, trust rejection, pruning, compaction, and Windows path forms.

Text files use LF only and UTF-8 without BOM. Characters are limited to ASCII, Han script characters, and emoji; use ASCII punctuation and symbols. Specs, plans, code, comments, tests, commit messages, and documentation use English.

## Dependency changes

Prefer Node and Pi APIs first, then maintained npm packages. Explain every new runtime dependency in the commit or pull request. Do not rely on transitive dependencies or other installed extensions.

## Commits

Use focused English Conventional Commits, for example:

```text
feat: discover nested claude skill roots
fix: restore pruned instruction snapshots
docs: clarify project adapter patterns
test: cover windows skill paths
```

Do not commit local settings, credentials, logs, `node_modules`, coverage, `.pi/tasks`, or npm tarballs.

## Pull requests

Use rebase only for PR merges. Merge commits and squash merges are forbidden.

Describe:

- The behavioral purpose.
- Relevant spec sections.
- Tests run with their actual results.
- Platform-specific coverage or limitations.
- New dependencies and why they are needed.

## Releases

The project is MIT licensed.

Release-please turns Conventional Commits into release PRs and owns package versions and `CHANGELOG.md`; never edit either manually. Every functional milestone updates `README.md`. After fresh checks pass, an authorized `gh pr merge <release-pr> --rebase --delete-branch` creates the `pi-stacked-context-vX.Y.Z` tag and GitHub release, then `.github/workflows/release.yml` runs fresh checks and publishes to npm with Trusted Publishing (OIDC). Verify publication before starting the next functional milestone.

Do not create tags or run routine `npm publish` manually. Releases remain explicit operator-authorized actions, not an automatic consequence of a passing build.
