# AGENTS.md

## Project

`pi-stacked-context` is a Pi extension that discovers cross-harness skills and supplies directory-scoped instructions and additive rule packs.

Canonical remote:

```text
git@github.com:zhang-stephen/pi-stacked-context.git
```

## Language and text policy

- Use English for specs, plans, code, comments, tests, commit messages, and documentation.
- Text files use LF only and UTF-8 without BOM.
- Characters are limited to ASCII, Han script characters, and emoji. Use ASCII punctuation and symbols.
- Markdown uses one sentence per line except for code blocks, tables, and list structure.

## Read before changing behavior

Read `docs/superpowers/STATUS.md` first for execution status, then the relevant accepted specifications:

- `docs/superpowers/specs/2026-12-05-skills.md`
- `docs/superpowers/specs/2026-12-05-instructions.md`
- `docs/superpowers/specs/2026-12-05-rules.md`
- `docs/superpowers/specs/2026-12-05-configuration.md`
- `docs/superpowers/specs/2026-12-05-engineering.md`

Do not merge these resource models:

- Skills: discover directories and return `skillPaths`; Pi owns parsing and use.
- Instructions: append `AGENTS.override.md` / `AGENTS.md` / `CLAUDE.md` content to successful read results.
- Rules: discover `.agents/rules` / `.claude/rules`; use pointers and `stacked_context_rules` for prunable bodies.
- Configuration: layered adapters, root patterns, budgets, trust, and native `/reload`.

Behavior changes require a matching spec update in the same change set. If an API assumption proves false, preserve evidence and resolve the spec before implementing around it.

## Runtime and style

- Node `>=22.19.0`; TypeScript ESM; strict compiler settings.
- npm with committed lockfile.
- Pi/jiti loads TypeScript source; no bundler without demonstrated need.
- Biome formats and lints: two spaces, double quotes, semicolons, LF.
- Run the automated text-policy check once added; `npm run check` must include it.
- Named exports internally; default export only for the Pi extension entry.
- Avoid `any`, unnecessary non-null assertions, empty catches, and silent truncation.
- Keep paths native and use `node:path`; never hand-write slash conversion or glob matching.

## Dependencies

Reuse Node, Pi, and maintained npm packages before writing infrastructure. Do not import transitive dependencies or rely on another extension being installed.

Expected shared capabilities:

- `node:fs`, `node:path`, `node:crypto`.
- `pi-extension-settings-tui` for settings.
- A maintained glob package for project patterns.
- `ctx.isProjectTrusted()` for project trust.
- Pi native `/reload` for complete resource reconstruction.

Do not add a reload command, watcher, harness invocation, ACP integration, or network discovery.

## Testing and verification

After bootstrap, standard checks are:

```bash
npm run format:check
npm run lint
npm run typecheck
npm test
```

Use real temporary directories for filesystem integration tests. Cover deep nesting, ancestors above cwd, trust boundaries, prune recovery, compaction, malformed settings, Windows paths, and symlink safety.

Never claim tests passed from memory or output predating your latest edits. Cite fresh results and distinguish not-run checks.

Run `git diff --check` before committing documentation or code.

## Git and release

Use focused English Conventional Commits. Keep credentials, `.pi/tasks`, logs, coverage, `node_modules`, and package tarballs out of Git.

The project is MIT licensed. Release-please owns version bumps, `CHANGELOG.md`, release PRs, tags, and GitHub releases. Never edit the package version or changelog manually, create release tags by hand, or run routine `npm publish` yourself.

Do not push or merge a release PR unless the operator explicitly requests it or grants scoped authorization in an approved goal-mode plan. Passing checks alone is not release authorization. Each functional milestone updates `README.md` and completes its serial release before the next milestone. Use only `gh pr merge <release-pr> --rebase` for PR merges; merge commits and squash merges are forbidden.

## Specs and plans

- Follow `docs/superpowers/AGENTS.md` for front-matter, progress, STATUS indexing, amendments, and closeout.
- Documents with `status: done` are immutable; create a linked amendment spec and plan for later changes.
- Update task checkboxes and `progress` in the same commit as the implementation work.
- Record release evidence in the plan's Release Log with a docs-only commit after publication.
- Do not commit new specs or plans before operator authorization. The baseline commit and local baseline tag are explicitly authorized for the current handoff.

An authorized release PR merge triggers `.github/workflows/release.yml`, which publishes through npm Trusted Publishing (OIDC) after fresh checks and a package dry-run. Tags use `pi-stacked-context-vX.Y.Z`. No npm token is used. Never expose secrets or bypass account, publisher, permission, or branch-protection blockers.

The only manual-publish exception was the operator-authorized `0.0.0-stage` registry-only stub used to reserve the npm name and enable Trusted Publisher setup. It contains only a stub `package.json` and README, creates no tag, and leaves the release-please manifest unchanged. The repository's no-op `0.0.0` source package was not manually published.
