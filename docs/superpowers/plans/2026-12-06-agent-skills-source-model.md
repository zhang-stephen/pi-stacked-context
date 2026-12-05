---
date: 2026-12-06
status: done
title: Agent Skills Source Model Implementation Plan
spec: 2026-12-06-agent-skills-source-model.md
progress: 3/3
---

# Agent Skills Source Model Implementation Plan

## Objective

Deliver the approved source-model amendment in three serial releases.
Separate standard Agent Skills discovery from user-declared adapters, reduce notification and status noise, and trial the nested adapter editor locally before its release.

## Post-Approval Decision Changes

- ~~Deliver all source-model work in one functional release.~~ The operator requested three serial release milestones.
- ~~Require JSON to add the first adapter.~~ The final milestone now includes a nested settings subroute and an operator `pi -e` trial before publication.

## Milestones

- [x] `2026-12-06-agent-skills-source-model-config.md`: breaking source model and release `2.0.0`.
- [x] `2026-12-06-diagnostic-notification-hygiene.md`: diagnostics and compact status with release `2.1.0`.
- [x] `2026-12-06-adapter-settings-editor.md`: nested adapter settings, local draft acceptance, and the next minor release.

## Shared Constraints

- Work directly on `master`; no worktrees.
- `deepseek/deepseek-flash` implements; the controller reviews every diff and fresh verification result.
- Use TDD: failing focused tests precede each behavior implementation.
- Use small, coherent, buildable Conventional Commits with user-facing `feat` / `fix` subjects; release-please aggregates them into one readable version changelog per milestone.
- Each milestone updates README and its plan checkboxes in its functional commits.
- Releases are serial and use exact-SHA Ubuntu CI on Node 22, 24, and 26; the 2.0.0 Release Log preserves its earlier four-job Ubuntu/Windows Node 22/24 evidence.
- Windows path behavior uses pure string unit tests and no Windows GitHub Actions runner.
- Release PRs are controller-reviewed and merged only with `gh pr merge <release-pr> --rebase`.
- Release-please owns versions, changelogs, tags, and release PRs.
- Pi host peer dependencies remain `*`.
- Full and omit-dev npm audits must both report zero vulnerabilities before every release.
- Do not add pull-request CI, a custom reload command, a watcher, a standalone status window, or a replacement persistence engine.
- Publication requires operator approval; the operator decides case by case whether an interactive `pi -e` trial is needed.

## Verification

Run `npm ci`, `npm run check`, package dry-run, and `git diff --check` for each milestone.
Run both audit modes with the public npm registry.
Record exact CI runs, release PRs, merge commits, tags, npm versions, and dist-tags in the Release Log.

## Release Log

### 2.0.0 Source Model

Released from release commit `e5dae4a80ff91bb446b405e7175a82a8cca79779` through PR #6 and run `47554756979`.
Exact-SHA candidate CI was run `47554597680`; tag `pi-stacked-context-v2.0.0` and npm `latest=2.0.0` are verified.

### 2.1.0 Diagnostics and Status

Released from release commit `2f119e5f49cf34bb5e9b8011721fac0b97cbea71` through PR #7 and run `47557271815`.
Exact-SHA candidate CI was run `47557113179` on Ubuntu Node 22, 24, and 26; tag `pi-stacked-context-v2.1.0` and npm `latest=2.1.0` are verified.

### 2.2.0 Nested Adapter Editor

Released from release commit `e24e3c3669230823eb3dc8566da4795059d32ca3` through PR #8 and run `47562339525`.
Exact-SHA candidate CI was run `47562088978` on Ubuntu Node 22, 24, and 26; tag `pi-stacked-context-v2.2.0` and npm `latest=2.2.0` are verified.
