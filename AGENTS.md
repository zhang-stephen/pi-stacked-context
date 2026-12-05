# AGENTS.md

## Project

`pi-stacked-context` is a Pi extension that discovers cross-harness skills and supplies directory-scoped instructions and additive rule packs.

Canonical remote:

```text
git@github.com:zhang-stephen/pi-stacked-context.git
```

## Read before changing behavior

Read the relevant accepted specifications first:

- `specs/skills.md`
- `specs/instructions.md`
- `specs/rules.md`
- `specs/configuration.md`
- `specs/engineering.md`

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

Do not push or merge a release PR unless the operator explicitly requests it. Passing checks alone is not release authorization.

An authorized release PR merge triggers `.github/workflows/release.yml`, which publishes through npm Trusted Publishing (OIDC) after fresh checks and a package dry-run. Tags use `pi-stacked-context-vX.Y.Z`. No npm token is used. Never expose secrets or bypass account, publisher, permission, or branch-protection blockers.

The only manual-publish exception was the operator-authorized `0.0.0-stage` registry-only stub used to reserve the npm name and enable Trusted Publisher setup. It contains only a stub `package.json` and README, creates no tag, and leaves the release-please manifest unchanged. The repository's no-op `0.0.0` source package was not manually published.
