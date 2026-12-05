---
date: 2026-12-06
status: in-progress
title: Agent Skills Source Model Configuration
spec: 2026-12-06-agent-skills-source-model.md
progress: 0/1
---

# Agent Skills Source Model Configuration

## Objective

Ship the breaking `2.0.0` source model with standard Agent Skills switches, declared-only adapters, `global` / `local` channels, strict migration errors, and a complete README configuration guide.

## Functional Commits

- [ ] Add failing tests for default `agentSkills` switches, empty adapters, strict reserved names, rejected `project`, null/empty disable semantics, layering, consent, provenance, and `showStatus` removal.
- [ ] Implement the configuration types, defaults, parser, merge logic, diagnostics, and provenance.
- [ ] Add failing discovery and command tests for fixed Agent Skills candidates, declared-only adapters, `local` patterns, canonical deduplication, trust, and instruction/rule isolation.
- [ ] Implement standard-source discovery and rename adapter channels to `local` throughout runtime code.
- [ ] Replace built-in adapter settings with Agent Skills booleans and flat fields for declared adapters only; remove `showStatus` everywhere.
- [ ] Rewrite README defaults and add concrete filling and migration examples for switches, adapters, paths, environment fallbacks, null/empty values, local globs, and `/reload`.
- [ ] Run focused tests green after each TDD cycle, then fresh full verification and both zero-vulnerability audits.
- [ ] Commit as `feat!: separate Agent Skills sources from adapters` with a BREAKING CHANGE footer and updated plan/STATUS state.

## Controller Review and Release

Review the full diff against the amendment and TDD evidence.
Push the exact commit, require the four-job CI matrix, review the release-please `2.0.0` PR and breaking notes, then rebase merge and verify Trusted Publishing, tag, GitHub release, npm version, and dist-tag.

## Release Log

Not released.
