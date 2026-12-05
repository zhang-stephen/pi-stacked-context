---
date: 2026-12-06
status: in-progress
title: Agent Skills Source Model Amendment
amendment_of: [2026-12-05-skills.md, 2026-12-05-configuration.md, 2026-12-05-engineering.md]
plans:
  - 2026-12-06-agent-skills-source-model.md
  - 2026-12-06-agent-skills-source-model-config.md
  - 2026-12-06-diagnostic-notification-hygiene.md
  - 2026-12-06-adapter-settings-editor.md
---

# Agent Skills Source Model Amendment

## Summary

Separate the cross-client Agent Skills directory convention from user-declared harness adapters.
Remove all implicit harness adapter defaults and rename adapter channel `project` to `local`.
Reduce notification noise and make status a compact operational summary.
Add a nested adapter editor inside the delegated settings dialog as a separately reviewed local draft before publication.
This amendment supersedes the linked completed specifications only where this document explicitly changes their decisions.

The Agent Skills specification defines skill contents, not a mandatory installation location.
The `~/.agents/skills` and `.agents/skills` directories are cross-client conventions documented by the Agent Skills client guidance.
Sources: https://agentskills.io/specification and https://agentskills.io/client-implementation/adding-skills-support.

## Post-Approval Decision Changes

- ~~The first adapter must be added through JSON.~~ The operator requested a nested settings draft so adapter names and channels can be entered in one dialog.
- ~~Status retains a separate adapter detail table.~~ The operator identified duplication with effective JSON; status is now a summary and explain owns source detail.
- ~~The source-model work ships as one release.~~ The operator requested three serial release milestones and a local `pi -e` trial before the nested editor is published.
- ~~Each milestone uses one large functional commit.~~ The operator requested small, coherent Conventional Commits so release-please produces useful multi-entry changelogs.
- ~~Every release requires Ubuntu and Windows jobs on Node 22 and 24.~~ The operator restricted Windows path coverage to pure string unit tests and required Ubuntu CI on Node 22, 24, and 26; the already-running 2.0.0 release retains its historical matrix evidence.

## Goals

- Enable the standard Agent Skills user and local directory conventions by default.
- Expose exactly one Yes/No setting for each standard Agent Skills channel.
- Make harness adapters entirely opt-in and user-declared.
- Support user-authored environment variables, fallbacks, home paths, absolute paths, and local glob patterns without harness-specific inference.
- Use `local` for patterns discovered beneath the workspace instead of `project` or `cwd`.
- Preserve explicit disable semantics for null and empty adapter channels.
- Remove the unused `ui.showStatus` option and do not plan a standalone status window.
- Treat normally absent instruction files as non-events and coalesce actionable warning notifications.
- Keep skill parsing, validation, and activation under Pi ownership.

## Non-Goals

- Do not infer Claude Code, OpenCode, DSH, or other harness behavior.
- Do not compensate for differences between harness implementations.
- Do not add built-in adapter templates to effective configuration.
- Do not add a standalone UI window, custom persistence layer, watcher, reload command, or resource lifecycle change.
- The nested adapter editor is a subroute of the delegated settings dialog, not a replacement settings engine.
- Do not merge skill adapters with directory instructions or rule-pack discovery.

## Configuration Model

The `skills` section has three fields: `enabled`, `agentSkills`, and `adapters`.

```json
{
  "version": 1,
  "skills": {
    "enabled": true,
    "agentSkills": {
      "global": true,
      "local": true
    },
    "adapters": {}
  }
}
```

`agentSkills.global` controls the fixed user convention `~/.agents`, discovered as `~/.agents/skills`.
`agentSkills.local` controls the fixed workspace convention `**/.agents`, with each matching directory discovered as `.agents/skills`.
Neither setting accepts a custom path or pattern.
The field name `agentSkills` is required; `agents` is not a new configuration field.

`adapters` defaults to an empty object.
No Claude Code, OpenCode, DSH, or other adapter exists unless the user declares it.
### Adapter names

Adapter names must match `^[A-Za-z0-9][A-Za-z0-9_-]*$` and must not be `agents` or `agentSkills`.
The grammar keeps each name one literal object key in settings files, effective configuration, and generated dialog fields.
Empty names and names containing dots, brackets, whitespace, control characters, slashes, or backslashes are rejected with a field-specific `invalid-adapter-name` configuration error.
The settings dialog generates fields only for declared names that pass this grammar, so an invalid name can never become a nested or malformed editor path.

An adapter uses only `global` and `local` channels:

```json
{
  "skills": {
    "adapters": {
      "dsh": {
        "global": "${DSH_HOME:-~/.dsh}",
        "local": "**/.dsh"
      },
      "claude": {
        "global": "${CLAUDE_CONFIG_DIR:-~/.claude}",
        "local": "**/.claude"
      },
      "opencode": {
        "global": "${OPENCODE_CONFIG_DIR:-~/.config/opencode}",
        "local": "**/.opencode"
      },
      "custom": {
        "global": "D:/shared/agent-config",
        "local": "**/.custom-skills"
      }
    }
  }
}
```

These entries are examples, not defaults.
The extension does not decide which harnesses a user runs.

## Layering and Disable Semantics

Omitted adapter fields inherit from the next lower configuration layer.
Because the default adapter map is empty, an omitted adapter is not configured and produces no discovery candidates.

A null adapter disables both of its channels.
A null, empty, or whitespace-only `global` or `local` field disables only that channel.
An explicitly disabled channel overrides an inherited value.

`agentSkills.global` and `agentSkills.local` accept booleans only.
They use feature-switch consent semantics: a trusted project layer may disable a channel, but cannot re-enable a channel disabled by the global layer.
Project configuration remains unavailable for untrusted projects.

The `ui` section retains only `showWarnings`.
The unused `showStatus` field is removed from defaults, accepted configuration, effective configuration, and the settings UI.

## Path and Pattern Rules

Global adapter values support native absolute paths, `~`, `$NAME`, `${NAME}`, and `${NAME:-default}` expansion.
Expansion is deterministic and never invokes a shell.
An unset or empty fallback variable uses the supplied default.
After expansion, the existing canonical-path and `skills` suffix rules apply.

Local adapter values are glob patterns anchored at the workspace root.
They do not use home or environment-variable expansion.
Matching, ignored paths, symlink handling, canonical deduplication, and discovery budgets retain the existing safety rules.

The extension applies only these declared rules.
It does not query a harness, reinterpret its configuration, provide fallback directories, or compensate when a harness has different behavior.

## Settings UI

The Resources tab exposes two boolean Agent Skills controls in each editable configuration scope:

- `Agent Skills: user directory (~/.agents/skills)`.
- `Agent Skills: local directories (**/.agents/skills)`.

No text field is provided for either standard location.
No Claude Code, OpenCode, DSH, or other adapter field appears by default.

The final milestone adds an `Adapters` custom field backed by `pi-extension-settings-tui` `customField.openSubroute`.
The subroute lists declared adapters, adds a safely named adapter, selects an adapter, edits its `global` and `local` channels, and removes or disables entries.
It operates inside the same settings dialog and preserves Global/Project scopes, provenance, untrusted locking, delegated persistence, and native `/reload` behavior.

Before the final milestone, declared adapters may use dynamically generated flat fields so the source-model milestone remains operable without the draft editor.
The nested editor receives local verification before publication.
The operator decides whether an interactive trial is needed for the current change.

## Breaking Changes and Migration

The source-model milestone is a breaking behavior and configuration amendment and requires major version `2.0.0`.
There is no compatibility reader for the replaced model.

The legacy `project` adapter field is an unknown field and produces a field-specific configuration error.
The reserved adapter name `agents` produces a configuration error directing the user to `skills.agentSkills` for standard locations or a differently named custom adapter for nonstandard locations.
The adapter name `agentSkills` is also reserved and invalid.
New and existing configuration must use only `global` and `local`.

The extension does not rewrite user settings files.
Previously implicit Claude Code, OpenCode, and DSH adapters are not migrated into user configuration.
Users who want those sources must declare them explicitly.

## Discovery and Resource Boundaries

Standard Agent Skills candidates and adapter candidates share canonical deduplication and bounded filesystem discovery but retain separate provenance identities.
Internal channel names and diagnostic fields use `global` and `local`.

Adapters affect skill discovery only.
They never affect `AGENTS.override.md`, `AGENTS.md`, `CLAUDE.md`, or rule-pack discovery.
The three resource pipelines share only neutral root, ignore, trust, and canonical-path infrastructure.

## Notification Hygiene

A normally absent `AGENTS.override.md`, `AGENTS.md`, or `CLAUDE.md` is not a diagnostic and does not enter persisted diagnostic history.
Other stat failures remain fail-closed candidates and may produce an actionable unreadable-source diagnostic.

Normally absent `.agents/rules` and `.claude/rules` directories are also non-events.
They produce no diagnostic, notification, or persisted history entry.
Other filesystem failures remain actionable and fail closed.

Warning and error notifications are emitted only for a newly changed actionable diagnostic snapshot in the current generation.
Repeated tool results with unchanged diagnostics produce no notification.
All newly recorded diagnostics for one resource in one processing event produce at most one summary notification, never one notification per item.
The summary directs the user to `/stacked-context status` for detail.

`ui.showWarnings` controls these notifications only.
It does not suppress tool-result errors, persisted diagnostics, status, or explain output.

## Status and Explain

Status is a compact operational summary.
It shows workspace and trust, resource enablement, Agent Skills channel state, declared adapter count or names, discovered resource counts, and bounded diagnostic summaries.
Status does not print effective configuration JSON, raw layer values, or a per-adapter global/local table.

Explain owns per-path detail.
It renders applicable Agent Skills sources, declared adapter channels and provenance, instruction chains, rule scopes, and relevant diagnostics for the requested target.
No diagnostic truncates or rewrites configured values.

## Documentation

Each milestone updates README with the behavior it ships.
The source-model milestone adds a configuration filling guide covering switches, adapter declaration, null, empty-string, inheritance, environment expansion, absolute paths, local globs, `/skills` suffix rules, and manual migration.
README includes DSH, Claude Code, OpenCode, and custom absolute-path examples without presenting them as defaults or guaranteeing harness behavior.
The diagnostics milestone documents notification grouping and the status/explain boundary.
The nested-editor milestone documents add, edit, disable, remove, scope, save, and reload interaction after the operator accepts the local draft.

## Serial Milestones

1. `2026-12-06-agent-skills-source-model-config.md`: source model, strict schema, discovery, flat declared-adapter settings, `showStatus` removal, README guide, and release `2.0.0`.
2. `2026-12-06-diagnostic-notification-hygiene.md`: normal-absence handling, coalesced notifications, compact status, detailed explain, README, and release `2.1.0`.
3. `2026-12-06-adapter-settings-editor.md`: nested settings subroute, local `pi -e` draft, operator acceptance, README interaction guide, and the next minor release.

Each functional milestone is reviewed and published before the next milestone starts.
Only the source-model milestone is permitted to change already released defaults in a breaking way.

## Acceptance Criteria

- Default discovery includes only enabled Agent Skills standard locations and no harness adapters.
- Each Agent Skills channel can be toggled independently through settings.
- A project cannot re-enable a globally disabled Agent Skills channel.
- Adapters are absent by default and arbitrary safe user-declared names work.
- `local` replaces `project` throughout effective configuration, discovery, UI, status, explain, and tests.
- Null adapters and null or empty individual channels disable exactly the declared scope.
- Global environment/fallback and absolute path examples expand without a shell.
- Legacy `project` fields, reserved `agents` / `agentSkills` adapter names, and adapter names outside the portable grammar produce explicit configuration errors.
- Standard and adapter candidates remain canonically deduplicated and trust-bounded.
- Adapters never change instruction or rule-pack discovery.
- `showStatus` is absent and no standalone status window is introduced.
- Normally absent instruction files and rule-pack directories produce no diagnostics.
- Repeated diagnostics do not create notification storms.
- Status contains no effective JSON or duplicate adapter detail table.
- The nested editor passes local verification and receives operator approval before publication.
- README and the amendment agree with each shipped milestone.
- Full checks pass on Ubuntu with Node 22, 24, and 26 before releases after 2.0.0.
- Windows path behavior is covered by pure string unit tests without a Windows GitHub Actions runner.
