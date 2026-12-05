---
date: 2026-12-06
status: in-progress
title: Agent Skills Source Model Configuration
spec: 2026-12-06-agent-skills-source-model.md
progress: 1/1
---

# Agent Skills Source Model Configuration

## Objective

Ship the breaking `2.0.0` source model with standard Agent Skills switches, declared-only adapters, `global` / `local` channels, strict migration errors, and a complete README configuration guide.

## Functional Commits

- [x] Add failing tests for default `agentSkills` switches, empty adapters, strict reserved names, rejected `project`, null/empty disable semantics, layering, consent, provenance, and `showStatus` removal.
- [x] Implement the configuration types, defaults, parser, merge logic, diagnostics, and provenance.
- [x] Add failing discovery and command tests for fixed Agent Skills candidates, declared-only adapters, `local` patterns, canonical deduplication, trust, and instruction/rule isolation.
- [x] Implement standard-source discovery and rename adapter channels to `local` throughout runtime code.
- [x] Replace built-in adapter settings with Agent Skills booleans and flat fields for declared adapters only; remove `showStatus` everywhere.
- [x] Rewrite README defaults and add concrete filling and migration examples for switches, adapters, paths, environment fallbacks, null/empty values, local globs, and `/reload`.
- [x] Run focused tests green after each TDD cycle, then fresh full verification and both zero-vulnerability audits.
- [x] Commit the milestone as focused Conventional Commits ending with `feat!: remove implicit adapters and legacy source fields` and a detailed BREAKING CHANGE migration footer, with updated plan/STATUS state.

## Controller Review and Release

Review the full diff against the amendment and TDD evidence.
Push the exact commit, require the four-job CI matrix, review the release-please `2.0.0` PR and breaking notes, then rebase merge and verify Trusted Publishing, tag, GitHub release, npm version, and dist-tag.

## Release Log

Not released.
