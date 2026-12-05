---
title: Configured Skill Discovery
status: in-progress
progress: 1/1
spec: ../specs/2026-12-05-resource-pipelines.md
---

# Configured Skill Discovery

Parent plan: [2026-12-05-resource-pipelines.md](2026-12-05-resource-pipelines.md).
Read the parent plan global constraints, shared interfaces, authorization boundary, and Review Focus before executing this plan.

**Files:**
- Create: `src/config/defaults.ts`, `src/config/schema.ts`, `src/config/settings.ts`
- Create: `src/discovery/roots.ts`, `src/discovery/paths.ts`, `src/discovery/adapters.ts`
- Create: `src/shared/types.ts`, `src/shared/diagnostics.ts`, `src/skills/discover.ts`
- Create: `scripts/check-text.mjs`
- Modify: `src/index.ts`, `package.json`, `package-lock.json`, `README.md`
- Test: `tests/unit/config.test.ts`, `tests/unit/roots.test.ts`, `tests/unit/skills.test.ts`, `tests/unit/text-policy.test.ts`, `tests/unit/docs.test.ts`, `tests/unit/extension.test.ts`, `tests/integration/skills.test.ts`
- Track: this plan, the parent plan, the main, configuration, skills, and engineering specs, and `docs/superpowers/STATUS.md`

- [x] **Step 1: Verify external APIs and add direct dependencies**

Inspect the installed TypeScript declarations and README for `pi-extension-settings-tui`, `tinyglobby`, and Pi `resources_discover`.
Confirm settings atomic persistence and Global/Project layering, glob options `absolute`, `onlyDirectories`, `followSymbolicLinks: false`, `dot: true`, and the event return field `skillPaths`.
If an API cannot satisfy a normative requirement, stop with evidence instead of writing a replacement.

Run:

```bash
npm install pi-extension-settings-tui tinyglobby
npm install --save-dev yaml
```

Add `check:text`: `node scripts/check-text.mjs` and include it in `npm run check` before format, lint, typecheck, and tests.

- [x] **Step 2: Write failing configuration, root, text-policy, and skills tests**

`tests/unit/config.test.ts` must pin:

```ts
assert.deepEqual(defaults.discovery.rootPatterns, [".git", ".repo"]);
assert.equal(defaults.instructions.maxFileBytes, 32768);
assert.equal(defaults.instructions.maxInjectionBytes, 65536);
assert.equal(defaults.instructions.maxVisibleBytes, 65536);
assert.equal(defaults.rules.maxBundleBytes, 65536);
```

Test absent adapter fields inherit, `null` and whitespace disable independently, a trusted project can replace `project` without changing `global`, feature switches use `global && project`, budgets use the minimum, `rootPatterns` replace atomically, ignores append, and UI is global-only.
Use 1048576 bytes as the schema ceiling for every budget and 1 as the minimum; reject non-integers and clamp larger values with a `clamped` diagnostic.
Test malformed JSON, unknown fields, invalid field types, unsupported versions, unsafe patterns, and an untrusted project port whose read function throws if called.

`tests/unit/roots.test.ts` creates temporary `repo/.git` and `repo/.repo` cases, including `.git` as a file, nested cwd, nearest-marker selection, no marker, and `rootPatterns: []`.
Reject `*`, absolute paths, drive/UNC paths, separators, and `..`.

`tests/unit/text-policy.test.ts` imports pure validation from `scripts/check-text.mjs`.
Generate forbidden characters with `String.fromCodePoint(0x2013)` rather than placing them in the repository.
Assert ASCII passes, Han and emoji pass, CR/CRLF/BOM fails, invalid UTF-8 fails, and curly quotes, Unicode dashes/arrows, and mathematical substitutes fail.
The CLI file list must include `git ls-files --cached --others --exclude-standard` and skip declared binary formats.

`tests/unit/docs.test.ts` uses the `yaml` parser to validate every flat `docs/superpowers/specs/*.md` and `plans/*.md` file and reject nested plan/spec directories.
Assert front-matter `title` equals the H1 and statuses are in the approved vocabulary.
Assert every `spec:` path resolves to the main spec, every path in the main spec's `plan:` list resolves and links back through `spec:`, and every migrated domain spec's `plan:` entry resolves to its governing execution document.
Assert the main plan's progress denominator is four and its numerator equals the number of checked `Step 8: Commit the functional milestone` steps across the four milestone plans. Each milestone plan has denominator one and the matching numerator.
Assert `STATUS.md` Active contains every non-done spec/plan and Done contains every done spec/plan, with path-only entries.
The baseline validates as main `progress: 0/4` and milestone `progress: 0/1`; each functional commit updates its Step 8 checkbox and both numerators together.

`tests/unit/skills.test.ts` and `tests/integration/skills.test.ts` use this fixture:

```text
repo/.claude/skills
repo/A/.agents/skills
repo/A/B/C/.claude/skills
repo/A/node_modules/ignored/.claude/skills
```

With cwd `repo/A/B`, assert exactly the three non-ignored native physical paths, each once, independent of cwd depth.
Also test `.claude/skills` does not become `skills/skills`, `.claude` matches only the root, `**/.claude` includes nested matches, `$HOME` and `${DSH_HOME:-~/.dsh}` expansion, global/project deduplication through `realpath`, missing/unreadable candidates, symlink cycles, no `SKILL.md` parsing, and reload returning a fresh array after additions/removals.

- [x] **Step 3: Run the new tests and verify RED**

Run:

```bash
npx vitest run tests/unit/config.test.ts tests/unit/roots.test.ts tests/unit/text-policy.test.ts tests/unit/docs.test.ts tests/unit/skills.test.ts tests/integration/skills.test.ts
```

Expected: FAIL because the modules and script do not exist. Do not proceed without observing the expected import/module failures.

- [x] **Step 4: Implement configuration and shared discovery**

Implement the shared interfaces exactly as listed above.
Use built-in adapters `agents`, `claude`, `opencode`, and `dsh` with the raw defaults from `docs/superpowers/specs/2026-12-05-configuration.md`.
Implement field-level validation so one invalid field does not discard unrelated valid fields.
Delegate settings reads/writes to the library port; do not add a custom atomic store.
Implement root selection, containment, environment expansion without a shell, adapter suffix handling, native realpath deduplication, built-in/additive ignores, and deterministic sorting.
Collect diagnostics without printing sensitive environment values.

Implement `validateText(bytes): Diagnostic[]` and the CLI in `scripts/check-text.mjs`.
Allow ASCII, `\p{Script=Han}`, `\p{Extended_Pictographic}`, and emoji sequence components; reject CR, BOM, malformed UTF-8, and every other code point.

- [x] **Step 5: Implement the skills pipeline and Pi handoff**

Export:

```ts
export interface SkillDiscoveryInput {
  cwd: string;
  config: EffectiveConfig;
}

export interface SkillDiscoveryResult {
  skillPaths: string[];
  diagnostics: Diagnostic[];
  durationMs: number;
}

export async function discoverSkillRoots(input: SkillDiscoveryInput): Promise<SkillDiscoveryResult>;
```

The input carries no trust flag: project trust gates configuration loading, and discovery only scans the candidates the effective configuration produces.
An optional `fileSystem` override lets tests simulate unreadable crawl directories and canonicalization failures that no portable fixture can produce.

Use `tinyglobby` for project patterns and Node for all resulting paths.
Do not read `SKILL.md`.
In `src/index.ts`, register `resources_discover`, return a fresh `skillPaths` array, and let `/reload` reconstruct configuration and candidates naturally.
Do not cache a previous result as authoritative and do not add a reload command.

- [x] **Step 6: Run focused tests and verify GREEN**

Run the Step 3 command again.
Expected: all configuration, root, text-policy, and skills tests pass.
Run the full `npm run check`; expected: text policy, Biome, TypeScript, and all Vitest files pass.

- [x] **Step 7: Update README and tracking, then run release gates**

Update `README.md` with installation, skills support, all four built-in adapters, zero-config behavior, project trust, root patterns, ignores, `/reload`, diagnostics, and a support matrix explicitly marking instructions, rules, and operational commands as not yet released.
Change the main, configuration, skills, and engineering specs to `in-progress`.
The instructions and rules specs stay `approved` until their own milestones start.
Mark Steps 1-8 complete in this milestone plan and set its `progress: 1/1`. Set the parent plan's `progress: 1/4`.
Leave release steps unchecked. The Step 8 checkbox becomes true when its commit lands and keeps the docs test consistent.

Run:

```bash
npm run check
npm pack --dry-run --json --registry=https://registry.npmjs.org
npm audit --omit=dev --registry=https://registry.npmjs.org
git diff --check
```

Inspect the package file list and audit findings. Stop on unassessed vulnerabilities or unexpected package contents.

- [x] **Step 8: Commit the functional milestone**

```bash
git add src scripts tests package.json package-lock.json README.md docs/superpowers/specs docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "feat: add configured skill discovery"
```

Expected: one commit containing implementation, tests, README, spec statuses, milestone `progress: 1/1`, and parent `progress: 1/4`.

- [ ] **Step 9: Push, verify exact-SHA CI, and validate the release-please PR**

Record `git rev-parse HEAD` as `<milestone-sha>` immediately after the functional commit. Then run:

```bash
git status --short
git push -u origin master
gh run list --workflow=ci.yml --branch master --limit 20 --json databaseId,headSha,status,conclusion,url
gh run watch <ci-run-for-milestone-sha> --exit-status
gh run list --workflow=release.yml --branch master --limit 20 --json databaseId,headSha,displayTitle,status,conclusion,url
gh run watch <release-please-run-for-milestone-sha> --exit-status
gh pr list --state open --head release-please--branches--master--components--pi-stacked-context --json number,title,url
gh pr view <release-pr> --json baseRefName,headRefName,title,body,files,commits,url
gh api repos/zhang-stephen/pi-stacked-context/commits/master --jq .sha
```

Select both runs by exact `headSha == <milestone-sha>`; do not infer from recency alone.
Expected: clean pre-push tree, passing CI matrix and release-please run for that SHA, one PR with base `master` and the expected release-please head, expected informational version `0.1.0`, and only the current milestone plus release-managed version files. The final remote SHA must still equal `<milestone-sha>`.
Do not wait for pull-request checks on a default-`GITHUB_TOKEN` release PR. Stop if master moved, the PR contains another functional milestone or unexpected files, or branch protection cannot be satisfied without bypassing it.

- [ ] **Step 10: Rebase-merge, watch publication, and verify the tagged tree**

Recheck that remote master still equals `<milestone-sha>` immediately before merge. Then run:

```bash
gh pr merge <release-pr> --rebase --delete-branch
gh run list --workflow=release.yml --branch master --limit 10 --json databaseId,headSha,displayTitle,status,conclusion,url
gh run watch <publish-run-id> --exit-status
git fetch --tags origin
git diff --name-only <milestone-sha> pi-stacked-context-v<version>^{}
gh release view pi-stacked-context-v<version> --json tagName,url,isDraft,isPrerelease
npm view pi-stacked-context@<version> name version dist-tags --registry=https://registry.npmjs.org --json
git pull --rebase origin master
git fetch --tags origin
```

Expected: successful publish run on the tagged tree, non-draft GitHub Release, and exact official npm version. The milestone-to-tag diff may contain only `.release-please-manifest.json`, `CHANGELOG.md`, `package.json`, and `package-lock.json`; any other path blocks acceptance.
Do not start Task 2 until all succeed.

- [ ] **Step 11: Record release evidence**

Fill the parent Release Log row 1 with the implementation commit, PR, run URL, tag, release URL, npm version, and verification date.
Mark Steps 9-11 complete, set this milestone plan to `done`, and move its STATUS entry from Active to Done.
Run `npm run check` and commit:

```bash
git add docs/superpowers/plans docs/superpowers/STATUS.md
git commit -m "docs: record configuration and skills release"
git push origin master
```
