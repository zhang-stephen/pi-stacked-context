# pi-stacked-context

> **Placeholder bootstrap release.** Version `0.0.0` reserves this npm package and exercises the publishing pipeline. It does not yet discover skills, instructions, or rules.

`pi-stacked-context` is intended to become a Pi extension that:

- Discovers skills from other agent harness directories and hands them to native Pi resource loading.
- Appends nested `AGENTS.md` / `CLAUDE.md` instructions to relevant read results.
- Loads additive `.agents/rules` and `.claude/rules` packs through prunable, recoverable tool results.

The accepted behavior is documented in [`specs/`](./specs/).

## Status

- **Current npm version:** placeholder only; no resource discovery is active.
- **License:** MIT.
- **Repository:** <https://github.com/zhang-stephen/pi-stacked-context>

Do not install `0.0.0` expecting working functionality. Subsequent feature releases are versioned and described by release-please.

## Development

Requires Node.js 22.19 or newer.

```bash
npm ci
npm run check
```

See `CONTRIBUTING.md` and `AGENTS.md` for engineering and release rules.

## Release process

Versions, tags, changelogs, and GitHub releases are owned by release-please. After an authorized release PR merge, GitHub Actions verifies the tagged package and publishes through npm Trusted Publishing using the official npm registry.

This one-time `0.0.0` placeholder is the only manually published bootstrap version. It has no tag and does not advance the release-please manifest.
