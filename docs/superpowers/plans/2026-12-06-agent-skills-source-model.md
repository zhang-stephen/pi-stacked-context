---
date: 2026-12-06
status: in-progress
title: Agent Skills Source Model Implementation Plan
spec: 2026-12-06-agent-skills-source-model.md
progress: 0/3
---

# Agent Skills Source Model Implementation Plan

## Objective

Deliver the approved source-model amendment in three serial releases.
Separate standard Agent Skills discovery from user-declared adapters, reduce notification and status noise, and trial the nested adapter editor locally before its release.

## Post-Approval Decision Changes

- ~~Deliver all source-model work in one functional release.~~ The operator requested three serial release milestones.
- ~~Require JSON to add the first adapter.~~ The final milestone now includes a nested settings subroute and an operator `pi -e` trial before publication.

## Milestones

- [ ] `2026-12-06-agent-skills-source-model-config.md`: breaking source model and release `2.0.0`.
- [ ] `2026-12-06-diagnostic-notification-hygiene.md`: diagnostics and compact status with release `2.1.0`.
- [ ] `2026-12-06-adapter-settings-editor.md`: nested adapter settings, local draft acceptance, and the next minor release.

## Shared Constraints

- Work directly on `master`; no worktrees.
- `deepseek/deepseek-flash` implements; the controller reviews every diff and fresh verification result.
- Use TDD: failing focused tests precede each behavior implementation.
- Use small, coherent, buildable Conventional Commits with user-facing `feat` / `fix` subjects; release-please aggregates them into one readable version changelog per milestone.
- Each milestone updates README and its plan checkboxes in its functional commits.
- Releases are serial and use exact-SHA Ubuntu/Windows Node 22/24 push CI.
- Release PRs are controller-reviewed and merged only with `gh pr merge <release-pr> --rebase`.
- Release-please owns versions, changelogs, tags, and release PRs.
- Pi host peer dependencies remain `*`.
- Full and omit-dev npm audits must both report zero vulnerabilities before every release.
- Do not add pull-request CI, a custom reload command, a watcher, a standalone status window, or a replacement persistence engine.
- The nested editor remains a local commit until the operator explicitly approves pushing it after `pi -e` testing.

## Verification

Run `npm ci`, `npm run check`, package dry-run, and `git diff --check` for each milestone.
Run both audit modes with the public npm registry.
Record exact CI runs, release PRs, merge commits, tags, npm versions, and dist-tags in the Release Log.

## Release Log

### 2.0.0 Source Model

Not released.

### 2.1.0 Diagnostics and Status

Not released.

### Nested Adapter Editor

Local draft and operator acceptance are required before a version is assigned by release-please.
