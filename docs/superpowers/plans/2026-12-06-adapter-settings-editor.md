---
date: 2026-12-06
status: in-progress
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
The draft is ready for controller release review after operator approval.
No push, release PR, version, changelog, or publication happened for it, and the npm `latest` tag remains `2.1.0`.
The exact draft HEAD, verification results, and operator trial checklist are recorded in `.superpowers/sdd/2026-12-06-agent-skills-source-model/milestone-3-report.md`.
No version is assigned before release-please runs after acceptance.
