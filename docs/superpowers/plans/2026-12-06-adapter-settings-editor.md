---
date: 2026-12-06
status: done
title: Adapter Settings Editor
spec: 2026-12-06-agent-skills-source-model.md
progress: 1/1
---

# Adapter Settings Editor

## Objective

Build a nested adapter editor inside the delegated settings dialog and provide a local `pi -e` draft for operator acceptance before publication.

## Local Functional Draft Commits

Use focused commits for the adapter collection route, channel editing, and documentation rather than one opaque feature commit.

- [x] Inspect `pi-extension-settings-tui` custom subroute contracts and add failing tests for adapter list, add, edit, disable, remove, validation, scope, provenance, and untrusted locking.
- [x] Implement `Adapters` with `customField.openSubroute` and nested adapter/channel editing without replacing persistence or adding a standalone window.
- [x] Preserve safe names, reserved-name rejection, null/empty disable behavior, Global/Project scopes, delegated saves, and native `/reload` requirements.
- [x] Update README with the nested interaction and equivalent JSON examples.
- [x] Run fresh full verification and both zero-vulnerability audits.
- [x] Complete the local Conventional Commit series with clear user-facing `feat` subjects and updated plan/STATUS state; do not push.
- [x] Give the operator the exact absolute `pi -e` command and a focused trial checklist.

## Acceptance Gate

The operator decides case by case whether unit tests, controller verification, an interactive trial, or a combination is sufficient.
Publication requires operator approval.
Requested changes receive new local commits and fresh verification; shared history is never amended.
CI and release verification remain mandatory.

## Controller Review and Release

After acceptance, review the complete local diff, push the exact accepted commits, require the three-job Ubuntu Node 22/24/26 CI matrix, review the release-please minor PR, rebase merge, and verify Trusted Publishing, tag, GitHub release, npm version, and dist-tag.

## Release Log

The functional local draft and its README are committed on `master` at `391437ec4155c80872778f42c0e243e683764348`; this evidence commit is docs-only.
The final candidate was `0d18a0974aa11bb1945dce734df0166bb4fdced0`; exact-SHA CI run `47562088978` passed Ubuntu Node 22, 24, and 26.
Release PR #8 was rebase-merged at `2026-12-05T19:55:13Z`, producing `e24e3c3669230823eb3dc8566da4795059d32ca3`.
Release run `47562339525` completed Trusted Publishing and GitHub release `pi-stacked-context-v2.2.0`.
The tag points to `e24e3c3669230823eb3dc8566da4795059d32ca3`; npm recorded `2.2.0` at `2026-12-05T19:57:12.821Z` and `latest` is `2.2.0`.
The detailed local verification evidence remains in `.superpowers/sdd/2026-12-06-agent-skills-source-model/milestone-3-report.md`.
