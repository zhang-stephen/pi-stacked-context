---
date: 2026-12-06
status: in-progress
title: Adapter Settings Editor
spec: 2026-12-06-agent-skills-source-model.md
progress: 0/1
---

# Adapter Settings Editor

## Objective

Build a nested adapter editor inside the delegated settings dialog and provide a local `pi -e` draft for operator acceptance before publication.

## Local Functional Draft Commits

Use focused commits for the adapter collection route, channel editing, and documentation rather than one opaque feature commit.

- [ ] Inspect `pi-extension-settings-tui` custom subroute contracts and add failing tests for adapter list, add, edit, disable, remove, validation, scope, provenance, and untrusted locking.
- [ ] Implement `Adapters` with `customField.openSubroute` and nested adapter/channel editing without replacing persistence or adding a standalone window.
- [ ] Preserve safe names, reserved-name rejection, null/empty disable behavior, Global/Project scopes, delegated saves, and native `/reload` requirements.
- [ ] Update README with the nested interaction and equivalent JSON examples.
- [ ] Run fresh full verification and both zero-vulnerability audits.
- [ ] Complete the local Conventional Commit series with clear user-facing `feat` subjects and updated plan/STATUS state; do not push.
- [ ] Give the operator the exact absolute `pi -e` command and a focused trial checklist.

## Acceptance Gate

The operator trials the local draft and explicitly approves or requests changes.
Requested changes receive new local commits and fresh verification; shared history is never amended.
No push, release PR, or publication occurs before acceptance.

## Controller Review and Release

After acceptance, review the complete local diff, push the exact accepted commits, require the three-job Ubuntu Node 22/24/26 CI matrix, review the release-please minor PR, rebase merge, and verify Trusted Publishing, tag, GitHub release, npm version, and dist-tag.

## Release Log

Local draft not started.
No version assigned before release-please runs.
