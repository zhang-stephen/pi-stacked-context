---
date: 2026-12-06
status: done
title: Diagnostic Notification Hygiene
spec: 2026-12-06-agent-skills-source-model.md
progress: 1/1
---

# Diagnostic Notification Hygiene

## Objective

Ship `2.1.0` with silent normal instruction and rule-pack absence, coalesced actionable notifications, compact status output, and detailed per-target explain output.

## Functional Commits

Use separate focused commits for normal-absence handling, notification coalescing, status summary behavior, README documentation, and CI coverage.
Keep each behavior commit green with its tests; release-please aggregates the `fix` / `feat` entries into `2.1.0`.
- [x] Change push-only CI to Ubuntu with Node 22, 24, and 26, remove Windows runners, and audit Windows path behavior as pure string unit tests.

- [x] Add failing tests proving absent instruction files and rule-pack directories produce no diagnostics while permission and other filesystem failures remain actionable.
- [x] Add failing tests proving repeated unchanged diagnostics do not notify and one changed resource pass produces at most one summary notification.
- [x] Implement normal-absence handling and generation-aware, branch-local changed-snapshot notification gating.
- [x] Add failing status tests rejecting effective configuration JSON, raw layer values, and per-adapter detail duplication.
- [x] Redesign status as workspace/trust, resource, source-count, and diagnostic summaries; retain detailed channels and provenance in explain.
- [x] Update README with warning scenarios, notification grouping, `showWarnings`, and the status/explain boundary.
- [x] Run fresh full verification and both zero-vulnerability audits, then finish the focused commit series with a user-facing `feat` for compact status and updated plan/STATUS state.

## Controller Review and Release

Review the full diff, exact-SHA three-job Ubuntu Node 22/24/26 CI, and release-please `2.1.0` PR before rebase merge.
Verify Trusted Publishing, tag, GitHub release, npm version, and dist-tag before starting the nested-editor milestone.

## Release Log

Released as `2.1.0`.
Functional commits ended at `3c1b6460a3addb3d9a90a4bd22ae4554a52a8b7e`; exact-SHA CI run `47557113179` passed Ubuntu Node 22, 24, and 26.
Release PR #7 was rebase-merged at `2026-12-05T19:02:48Z`, producing `2f119e5f49cf34bb5e9b8011721fac0b97cbea71`.
Release run `47557271815` completed Trusted Publishing and GitHub release `pi-stacked-context-v2.1.0`.
The tag points to `2f119e5f49cf34bb5e9b8011721fac0b97cbea71`; npm recorded `2.1.0` at `2026-12-05T19:06:30.067Z` and `latest` is `2.1.0`.
