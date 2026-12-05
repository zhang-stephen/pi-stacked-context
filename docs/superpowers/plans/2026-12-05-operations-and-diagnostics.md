---
title: Operations and Diagnostics
status: in-progress
progress: 0/1
spec: ../specs/2026-12-05-resource-pipelines.md
---

# Operations and Diagnostics

Parent plan: [2026-12-05-resource-pipelines.md](2026-12-05-resource-pipelines.md).
Read the parent plan global constraints, shared interfaces, authorization boundary, and Review Focus before executing this plan.

**Files:**
- Create: `src/config/ui.ts`, `src/commands/settings.ts`, `src/commands/status.ts`, `src/commands/explain.ts`
- Modify: `src/index.ts`, `src/shared/diagnostics.ts`, `README.md`
- Test: `tests/unit/commands.test.ts`, `tests/unit/text-policy.test.ts`, `tests/integration/settings.test.ts`, `tests/integration/status.test.ts`, `tests/integration/cross-resource.test.ts`, `tests/integration/compatibility.test.ts`
- Track: this plan, the parent plan, all related specs, and `docs/superpowers/STATUS.md`

- [ ] **Step 1: Verify settings editor and command APIs against installed sources**

Inspect `pi-extension-settings-tui` Global/Project editing, provenance display, atomic save, Reload-editor semantics, trust disabling, symlink refusal, size/conflict handling, and Pi command registration.
Do not implement a parallel dialog or persistence layer.
Add exact development dependencies for compatibility fixtures only if needed:

```bash
npm install --save-dev --save-exact pi-context-prune@3.2.0 pi-subdir-context@1.1.7
```

No other extension is a runtime dependency.

- [ ] **Step 2: Write failing command, provenance, compatibility, and cross-resource tests**

`tests/unit/commands.test.ts` registers a mock Pi API and asserts only `settings`, `status`, and `explain <path>` subcommands are accepted.
Assert `reload` is rejected with guidance to use native `/reload`.
`status` shows Default, Global, Project, Disabled by global policy, Clamped by budget policy, and Ignored because project is untrusted provenance without printing sensitive environment values.
`explain <path>` reports root, candidates, effective sources, scope/reference, hashes, activation, budgets, and recovery metadata without modifying context or reading unrelated session content.
Project editing is disabled for an untrusted project. Saving displays that native `/reload` is required for complete reconstruction; the settings editor's own Reload action only reloads editor state.

`tests/integration/cross-resource.test.ts` starts with all three resources enabled and proves one malformed/unreadable/budget-failing resource leaves the other two operational.
Cover startup, cwd branch activation, session resume, fork/tree navigation, compaction, pruning, `/reload`, trust rejection, and repeated no-change requests that add no instruction/rule messages.
Include real Windows drive and UNC pure-path tests and real symlink tests with explicit platform capability reporting.

`tests/integration/compatibility.test.ts` verifies the actual `pi-context-prune@3.2.0` event/prune behavior used by Tasks 2 and 3 and the native-entry boundary learned from `pi-subdir-context@1.1.7`.
Do not claim an unexecuted manual or platform test as passing.

- [ ] **Step 3: Run Task 4 tests and verify RED**

```bash
npx vitest run tests/unit/commands.test.ts tests/integration/settings.test.ts tests/integration/status.test.ts tests/integration/cross-resource.test.ts tests/integration/compatibility.test.ts
```

Expected: FAIL because command/UI modules are absent or compatibility assertions are not yet satisfied.

- [ ] **Step 4: Implement the settings editor and operational commands**

Register `/stacked-context settings`, `/stacked-context status`, and `/stacked-context explain <path>` through one Pi command handler.
Delegate editing and saving to `pi-extension-settings-tui`.
Keep status and explain read-only and reuse existing discovery/state APIs rather than parallel diagnostics logic.
Do not register an extension reload command or trigger automatic rediscovery after save.

- [ ] **Step 5: Fix only specification-required compatibility gaps exposed by tests**

Make the smallest resource-local changes needed for actual compatibility failures.
Preserve skills native ownership, instruction visible-snapshot behavior, and rule explicit recovery.
If a failure requires a behavior change not covered by the specs, stop and record an amendment instead of silently changing semantics.

- [ ] **Step 6: Run the complete verification suite**

Run:

```bash
npm run check
npm pack --dry-run --json --registry=https://registry.npmjs.org
npm audit --omit=dev --registry=https://registry.npmjs.org
git diff --check
```

Expected: all unit/integration/contract tests pass on the current platform; text policy, Biome, TypeScript, package contents, and audit assessment are clean.
After push, the existing CI matrix must pass Node 22/24 on Ubuntu and Windows before release merge.

- [ ] **Step 7: Finalize README and implementation tracking**

Update README with the full support matrix, all settings keys/defaults, three operational commands, `/reload` guidance, diagnostics, pruning/recovery behavior, compatibility versions, troubleshooting, trust/symlink/security boundaries, and known unexecuted checks if any.
Mark Steps 1-8 complete in this milestone plan and set its `progress: 1/1`. Set the parent plan's `progress: 4/4`.
Keep both plan statuses `in-progress` and release steps unchecked until publication is verified. The Step 8 checkbox becomes true when its commit lands.
Run the release gates again after the final documentation edit.

- [ ] **Step 8: Commit the functional milestone**

```bash
git add src tests package.json package-lock.json README.md docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "feat: add stacked context operations and diagnostics"
```

- [ ] **Step 9: Push and validate the release-please PR**

Run the Task 1 Step 9 commands.
Expected: only the operations/diagnostics milestone, expected informational version `0.4.0`, passing exact-SHA CI, a successful pre-merge master race check, and no earlier milestone coalesced.

- [ ] **Step 10: Rebase-merge, watch publication, and verify**

Run the Task 1 Step 10 commands with current identifiers.
Expected: successful publish workflow, matching tag/GitHub Release/npm version, and synchronized local master/tags.

- [ ] **Step 11: Record the release and close out the spec/plan**

Fill the parent Release Log row 4 and mark Steps 9-11 complete.
Verify every milestone checkbox is checked, each milestone plan is `1/1`, and the parent plan is `4/4`.
Set all related specs and plans to `done` and move every remaining Active entry to Done in `docs/superpowers/STATUS.md`.
Run `npm run check`, then commit and push the docs-only closeout:

```bash
git add docs/superpowers/plans docs/superpowers/specs docs/superpowers/STATUS.md
git commit -m "docs: close out stacked context implementation"
git push origin master
```

Expected: final plan/spec done, STATUS index matches, working tree clean, and no new functional release required for the closeout.
