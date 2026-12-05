# pi-stacked-context

> **Bootstrap status.** The npm name is reserved by a registry-only `0.0.0-stage` stub. The repository's `0.0.0` package contains a minimal no-op extension but has not been published. Resource discovery is not active.

`pi-stacked-context` is intended to become a Pi extension that:

- Discovers skills from other agent harness directories and hands them to native Pi resource loading.
- Appends nested `AGENTS.md` / `CLAUDE.md` instructions to relevant read results.
- Loads additive `.agents/rules` and `.claude/rules` packs through prunable, recoverable tool results.

The accepted behavior is documented in [`docs/superpowers/specs/`](./docs/superpowers/specs/). Execution status and the semantic spec/plan files are indexed by [`docs/superpowers/STATUS.md`](./docs/superpowers/STATUS.md). Each functional release updates this README with its actual support matrix.

## Status

- **Current npm version:** `0.0.0-stage`, a registry-only placeholder; no resource discovery is active.
- **License:** MIT.
- **Repository:** <https://github.com/zhang-stephen/pi-stacked-context>

Do not install `0.0.0-stage` expecting working functionality. Subsequent feature releases are versioned and described by release-please.

## Development

Requires Node.js 22.19 or newer.

```bash
npm ci
npm run check
```

See `CONTRIBUTING.md` and `AGENTS.md` for engineering and release rules.

## Release process

Versions, tags, changelogs, and GitHub releases are owned by release-please. Functional milestones are released serially. Each milestone updates this README, waits for CI, and merges only its corresponding release PR with `gh pr merge <release-pr> --rebase --delete-branch`. GitHub Actions verifies the tagged package and publishes through npm Trusted Publishing using the official npm registry. The next milestone starts only after publication is verified.

The one-time `0.0.0-stage` registry-only placeholder was manually published to reserve the npm name. It contains only a stub `package.json` and README, has no tag, and leaves the release-please manifest at `0.0.0`. The repository's no-op `0.0.0` source package was validated locally but not manually published.
