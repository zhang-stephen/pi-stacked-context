import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir as nodeReaddir } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import type { ReadDirectory } from "../../src/discovery/adapters.js";
import { isInside, pathKey } from "../../src/discovery/paths.js";
import {
  buildRuleBundle,
  canonicalBundleText,
  formatRuleBody,
  formatRulePointer,
  normalizeScopeLabel,
  type RuleBundle,
  type RuleSource,
  scopeHashFor,
} from "../../src/rules/bundles.js";
import {
  discoverRulePack,
  discoverRuleSources,
  isConditionalRuleSource,
  type RealpathPort,
  resolveRulePath,
  ruleDirectoryChain,
  ruleScopeForDirectory,
} from "../../src/rules/discover.js";
import type { PersistedStateEntry } from "../../src/shared/persistence.js";
import {
  createRuleState,
  nextRuleRevision,
  registerRuleBundle,
  resetRuleState,
  restoreRuleState,
  retainedRuleBranchEntries,
  ruleStateData,
  type RuleState,
  type RuleStateData,
} from "../../src/rules/state.js";
import { resolveRuleRequest } from "../../src/rules/tool.js";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

const temporaryRoots: string[] = [];

function source(workspaceRelativePath: string, content: string): RuleSource {
  return {
    sourceId: sha256(workspaceRelativePath),
    sourcePath: path.resolve("/workspace", workspaceRelativePath),
    workspaceRelativePath,
    content,
  };
}

function persisted(
  generation: number,
  reset: boolean,
  bundles: RuleBundle[],
): PersistedStateEntry<RuleStateData> {
  return { version: 1, kind: "rules", generation, reset, data: { bundles } };
}

function stateWith(sourcePath: string, content: string, scope = "A/B"): RuleState {
  const state = createRuleState();
  registerRuleBundle(state, buildRuleBundle(scope, [source(sourcePath, content)], 1));
  return state;
}

async function createRepository(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-rules-unit-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, "repo", ".git"), { recursive: true });
  return path.join(root, "repo");
}

/** Canonical form of a fixture path, matching what production resolves. */
async function canonicalPath(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
  }
}

/**
 * Directory alias for a repository. A junction resolves to the same directory
 * without following file symlinks, so tests exercise the short/long identity
 * split that Windows 8.3 temporary roots produce on CI on every platform.
 */
async function createRepositoryAlias(repo: string): Promise<string> {
  const alias = path.join(path.dirname(repo), "alias");
  await symlink(repo, alias, "junction");
  return alias;
}

async function writeRules(
  directory: string,
  sourceDirectory: ".agents" | ".claude",
  relativePath: string,
  content: string,
): Promise<string> {
  const target = path.join(directory, sourceDirectory, "rules", relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

/**
 * Injected realpath port that fails named paths with their given native error
 * code, so absent-path and real-error handling can be told apart without
 * depending on the filesystem's permission model.
 */
function simulatedRealpath(failures: ReadonlyMap<string, string>): RealpathPort {
  const codes = new Map(
    [...failures].map(([target, code]) => [pathKey(path.resolve(target)), code] as const),
  );
  return async (value) => {
    const code = codes.get(pathKey(path.resolve(value)));
    if (code !== undefined) {
      throw Object.assign(new Error(`simulated ${code} for ${value}`), { code });
    }
    return realpath(value);
  };
}

/** Injected readdir that fails one directory exactly as a permission error would. */
function simulatedReadDirectory(
  shouldFail: (directory: string) => boolean,
  code: string,
): ReadDirectory {
  const implementation = (
    directory: string,
    options: { withFileTypes: true },
    callback: (error: NodeJS.ErrnoException | null, entries: Dirent[]) => void,
  ): void => {
    if (shouldFail(directory)) {
      callback(Object.assign(new Error(`simulated ${code} for ${directory}`), { code }), []);
      return;
    }
    nodeReaddir(directory, options, callback);
  };
  return implementation as unknown as ReadDirectory;
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("rule scope identity and bundles", () => {
  it("derives a content-independent scope reference from the normalized scope", () => {
    const first = buildRuleBundle("A/B", [source(path.join("A", "B", "x.md"), "one")], 1);
    const second = buildRuleBundle("A/B", [source(path.join("A", "B", "x.md"), "two")], 2);

    assert.equal(first.scopeHash, scopeHashFor("A/B"));
    assert.equal(first.scopeHash, sha256("A/B"));
    assert.equal(first.scopeRef, `scope_${sha256("A/B").slice(0, 16)}`);
    assert.equal(second.scopeRef, first.scopeRef);
    assert.equal(second.scopeHash, first.scopeHash);
    assert.notEqual(second.contentHash, first.contentHash);
  });

  it("serializes sources in deterministic path order and hashes canonical content", () => {
    const bundle = buildRuleBundle(
      ".",
      [
        source(path.join("A", ".claude", "rules", "z.md"), "z\n"),
        source(".agents/rules/a.md", "a\n"),
      ],
      1,
    );

    assert.deepEqual(
      bundle.sources.map((entry) => entry.workspaceRelativePath),
      [".agents/rules/a.md", path.join("A", ".claude", "rules", "z.md")],
    );
    assert.equal(bundle.contentHash, sha256(canonicalBundleText(bundle.sources)));
    assert.equal(bundle.byteLength, Buffer.byteLength(canonicalBundleText(bundle.sources), "utf8"));
    assert.equal(bundle.active, true);
    assert.equal(bundle.revision, 1);
  });

  it("lengthens colliding truncated references instead of overwriting a bundle", () => {
    const sharedPrefix = "ab".repeat(16);
    const hashA = `${sharedPrefix}${"a".repeat(32)}`;
    const hashB = `${sharedPrefix}${"b".repeat(32)}`;
    const shortHashes = (value: string): string => {
      if (value === "A") {
        return hashA;
      }
      if (value === "B") {
        return hashB;
      }
      return sha256(value);
    };

    const state = createRuleState();
    const first = registerRuleBundle(
      state,
      buildRuleBundle("A", [source(".agents/rules/a.md", "a")], 1, shortHashes),
    );
    assert.equal(first.scopeRef, `scope_${sharedPrefix.slice(0, 16)}`);

    const second = registerRuleBundle(
      state,
      buildRuleBundle("B", [source(".agents/rules/b.md", "b")], 1, shortHashes),
    );

    // The first differing hexadecimal character is in position 33, so both
    // references use the shortest unique prefix.
    const expectedA = `scope_${hashA.slice(0, 33)}`;
    const expectedB = `scope_${hashB.slice(0, 33)}`;
    assert.equal(state.activeByScope.get("A")?.scopeRef, expectedA);
    assert.equal(second.scopeRef, expectedB);
    assert.equal(state.scopeByRef.get(expectedA), "A");
    assert.equal(state.scopeByRef.get(expectedB), "B");
    assert.equal(state.activeByScope.size, 2);
  });

  it("normalizes directory labels and rejects paths outside the workspace", () => {
    assert.equal(normalizeScopeLabel(" . "), ".");
    assert.equal(normalizeScopeLabel(`${path.join("A", "B")}${path.sep}`), path.join("A", "B"));
    assert.equal(normalizeScopeLabel(path.join("A", "B")), path.join("A", "B"));
    assert.equal(normalizeScopeLabel(""), null);
    assert.equal(normalizeScopeLabel("   "), null);
    assert.equal(normalizeScopeLabel(`..${path.sep}A`), null);
    assert.equal(normalizeScopeLabel(".."), null);
    assert.equal(normalizeScopeLabel(path.resolve("/outside")), null);
  });

  it("formats a body-free pointer that names the tool and scope", () => {
    const bundle = buildRuleBundle("A/B", [source(".agents/rules/a.md", "secret rule body")], 1);
    const pointer = formatRulePointer(bundle);

    assert.match(pointer, /^# Scoped additive rule pack available$/m);
    assert.match(pointer, /^Scope: A\/B$/m);
    assert.match(pointer, new RegExp(`^Scope-Ref: ${bundle.scopeRef}$`, "m"));
    assert.match(pointer, /Call stacked_context_rules with this Scope-Ref/);
    assert.doesNotMatch(pointer, /secret rule body/);
    assert.doesNotMatch(pointer, new RegExp(bundle.contentHash));
  });

  it("labels every source in a complete body without priority claims", () => {
    const bundle = buildRuleBundle(
      "A/B",
      [
        source(".agents/rules/a.md", "a body"),
        source(path.join("A", ".claude", "rules", "b.md"), "b body"),
      ],
      3,
    );
    const body = formatRuleBody(bundle);

    assert.match(body, /^Scope: A\/B$/m);
    assert.match(body, new RegExp(`^Scope-Ref: ${bundle.scopeRef}$`, "m"));
    assert.match(body, new RegExp(`^Content-SHA256: ${bundle.contentHash}$`, "m"));
    assert.match(body, /^Status: current$/m);
    assert.equal(body.split("Source: ").length - 1, 2);
    assert.match(body, /Source: \.agents\/rules\/a\.md\na body/);
    assert.doesNotMatch(body, /priority|override/i);
  });
});

describe("rule source discovery", () => {
  it("detects conditional frontmatter without running it", () => {
    assert.equal(isConditionalRuleSource("---\npaths: src/**\n---\nbody\n"), true);
    assert.equal(isConditionalRuleSource("---\r\npaths:\r\n  - src/**\r\n---\r\nbody\r\n"), true);
    assert.equal(isConditionalRuleSource("---\ntitle: rules\n---\nbody\n"), false);
    assert.equal(isConditionalRuleSource("body without frontmatter\n"), false);
  });

  it("includes every ancestor rule directory and excludes siblings and above-root paths", async () => {
    const repo = await createRepository();
    await writeRules(repo, ".agents", "root.md", "root\n");
    await writeRules(path.join(repo, "A"), ".agents", "a.md", "a\n");
    await writeRules(path.join(repo, "A", "B"), ".agents", "b.md", "b\n");
    await writeRules(path.join(repo, "A", "B", "C"), ".claude", "c.md", "c\n");
    await writeRules(path.join(repo, "A", "B", "C", "D"), ".agents", "d.md", "d\n");
    await writeRules(path.join(repo, "A", "B", "X"), ".agents", "sibling.md", "sibling\n");
    await mkdir(path.join(repo, "..", ".agents", "rules"), { recursive: true });
    await writeFile(path.join(repo, "..", ".agents", "rules", "outside.md"), "outside\n");

    const sources = await discoverRuleSources(repo, path.join("A", "B", "C", "D"));

    assert.deepEqual(
      sources.map((entry) => entry.workspaceRelativePath),
      [
        path.join(".agents", "rules", "root.md"),
        path.join("A", ".agents", "rules", "a.md"),
        path.join("A", "B", ".agents", "rules", "b.md"),
        path.join("A", "B", "C", ".claude", "rules", "c.md"),
        path.join("A", "B", "C", "D", ".agents", "rules", "d.md"),
      ],
    );
    assert.deepEqual(
      sources.map((entry) => entry.content),
      ["root\n", "a\n", "b\n", "c\n", "d\n"],
    );
  });

  it("sorts recursive rule files and skips conditional and instruction files", async () => {
    const repo = await createRepository();
    await writeRules(repo, ".agents", "base.md", "base\n");
    await writeRules(repo, ".agents", path.join("nested", "deep.md"), "deep\n");
    await writeRules(repo, ".claude", "conditional.md", "---\npaths: src/**\n---\nconditional\n");
    for (const skipped of [
      "AGENTS.md",
      "AGENTS.override.md",
      "CLAUDE.md",
      "SYSTEM.md",
      "APPEND_SYSTEM.md",
    ]) {
      await writeRules(repo, ".agents", skipped, "skipped\n");
    }
    await writeRules(repo, ".agents", path.join("node_modules", "ignored.md"), "ignored\n");

    const pack = await discoverRulePack(repo, ".");

    assert.deepEqual(
      pack.sources.map((entry) => entry.workspaceRelativePath),
      [
        path.join(".agents", "rules", "base.md"),
        path.join(".agents", "rules", "nested", "deep.md"),
      ],
    );
    assert.ok(
      pack.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "rule-conditional-skipped" &&
          (diagnostic.sourcePath ?? "").endsWith("conditional.md"),
      ),
    );
  });

  it("builds the discovery chain only between the workspace root and the scope", async () => {
    const repo = await createRepository();
    await mkdir(path.join(repo, "A", "B", "C"), { recursive: true });
    const canonicalRepo = await canonicalPath(repo);

    const scope = await ruleScopeForDirectory(repo, path.join(repo, "A", "B", "C"));
    assert.equal(scope, path.join("A", "B", "C"));
    assert.deepEqual(await ruleDirectoryChain(repo, scope ?? ""), [
      canonicalRepo,
      path.join(canonicalRepo, "A"),
      path.join(canonicalRepo, "A", "B"),
      path.join(canonicalRepo, "A", "B", "C"),
    ]);
    assert.equal(await ruleScopeForDirectory(repo, repo), ".");
    assert.equal(await ruleScopeForDirectory(repo, path.join(repo, "..")), null);
  });

  it("keeps one canonical identity for an aliased root and a not-yet-created target", async () => {
    const repo = await createRepository();
    await mkdir(path.join(repo, "A", "B"), { recursive: true });
    await writeRules(repo, ".agents", "root.md", "root\n");
    const alias = await createRepositoryAlias(repo);
    const canonicalRepo = await canonicalPath(repo);
    const aliasScopeDirectory = path.join(alias, "A", "B");

    assert.equal(await ruleScopeForDirectory(alias, aliasScopeDirectory), path.join("A", "B"));
    assert.deepEqual(await ruleDirectoryChain(alias, path.join("A", "B")), [
      canonicalRepo,
      path.join(canonicalRepo, "A"),
      path.join(canonicalRepo, "A", "B"),
    ]);

    // A write target does not exist when its result activates a scope, so the
    // canonical identity has to come from its nearest existing ancestor.
    assert.equal(
      await resolveRulePath(path.join(aliasScopeDirectory, "new.md")),
      path.join(canonicalRepo, "A", "B", "new.md"),
    );

    const pack = await discoverRulePack(alias, path.join("A", "B"));
    assert.deepEqual(
      pack.sources.map((entry) => entry.workspaceRelativePath),
      [path.join(".agents", "rules", "root.md")],
    );
    assert.equal(
      pack.sources[0]?.sourcePath,
      path.join(canonicalRepo, ".agents", "rules", "root.md"),
    );
  });

  it("canonicalizes an absent target through its nearest existing ancestor", async () => {
    const repo = await createRepository();
    await mkdir(path.join(repo, "A"), { recursive: true });
    const alias = await createRepositoryAlias(repo);
    const canonicalRepo = await canonicalPath(repo);
    const absentTarget = path.join(alias, "A", "new", "deep.md");
    const expected = path.join(canonicalRepo, "A", "new", "deep.md");

    assert.equal(await resolveRulePath(absentTarget), expected);

    // Only a path segment that is absent justifies the ancestor fallback.
    for (const code of ["ENOENT", "ENOTDIR"]) {
      assert.equal(
        await resolveRulePath(absentTarget, simulatedRealpath(new Map([[absentTarget, code]]))),
        expected,
        `${code} marks an absent segment, so the ancestor walk canonicalizes the target`,
      );
    }
  });

  it("keeps the absolute alias form when realpath fails for a real error", async () => {
    const repo = await createRepository();
    await mkdir(path.join(repo, "A"), { recursive: true });
    const alias = await createRepositoryAlias(repo);
    const canonicalRepo = await canonicalPath(repo);
    const existingTarget = path.join(alias, "A", "existing.md");
    await writeFile(existingTarget, "existing\n");
    const nearestAncestorForm = path.join(canonicalRepo, "A", "existing.md");

    // An existing target that cannot be canonicalized must not borrow the
    // identity of its parent, or containment would accept an alias form.
    for (const code of ["EACCES", "EPERM", "EIO", "ELOOP"]) {
      const resolved = await resolveRulePath(
        existingTarget,
        simulatedRealpath(new Map([[existingTarget, code]])),
      );

      assert.equal(
        resolved,
        path.resolve(existingTarget),
        `${code} is not an absent path, so the target is not canonicalized through an ancestor`,
      );
      assert.notEqual(resolved, nearestAncestorForm);
      assert.equal(
        isInside(canonicalRepo, resolved),
        false,
        "containment keeps rejecting the alias form instead of a falsely canonical path",
      );
    }

    // A real error after the walk started must not finish the canonicalization.
    const partiallyAbsentTarget = path.join(alias, "A", "new", "deep.md");
    const resolved = await resolveRulePath(
      partiallyAbsentTarget,
      simulatedRealpath(
        new Map([
          [partiallyAbsentTarget, "ENOENT"],
          [path.join(alias, "A", "new"), "EIO"],
        ]),
      ),
    );
    assert.equal(resolved, path.resolve(partiallyAbsentTarget));
  });

  it("terminates recursive symlink cycles and ignores links outside the workspace", async (testContext) => {
    const repo = await createRepository();
    await writeRules(repo, ".agents", "inside.md", "inside\n");
    const external = await mkdtemp(path.join(tmpdir(), "stacked-context-rules-external-"));
    temporaryRoots.push(external);
    await writeRules(external, ".agents", "external.md", "external\n");
    await mkdir(path.join(repo, ".claude"), { recursive: true });

    try {
      await symlink(
        path.join(repo, ".agents", "rules"),
        path.join(repo, ".agents", "rules", "loop"),
      );
      await symlink(path.join(external, ".agents", "rules"), path.join(repo, ".claude", "rules"));
    } catch {
      testContext.skip();
      return;
    }

    const sources = await discoverRuleSources(repo, ".");
    const contents = sources.map((entry) => entry.content);

    assert.deepEqual(
      sources.map((entry) => entry.workspaceRelativePath),
      [path.join(".agents", "rules", "inside.md")],
    );
    assert.ok(!contents.includes("external\n"));
  });

  it("reports an unreadable intermediate rule directory and keeps healthy rule files", async () => {
    const repo = await createRepository();
    await writeRules(repo, ".agents", "base.md", "base\n");
    await writeRules(repo, ".agents", path.join("blocked", "lost.md"), "lost\n");
    const alias = await createRepositoryAlias(repo);
    // The discovery port receives the canonical directory that production passes.
    const blocked = await canonicalPath(path.join(repo, ".agents", "rules", "blocked"));

    const pack = await discoverRulePack(alias, ".", {
      readdir: simulatedReadDirectory(
        (directory) => pathKey(path.resolve(directory)) === pathKey(blocked),
        "EACCES",
      ),
    });

    assert.deepEqual(
      pack.sources.map((entry) => entry.workspaceRelativePath),
      [path.join(".agents", "rules", "base.md")],
    );
    const unreadable = pack.diagnostics.filter(
      (diagnostic) => diagnostic.code === "rule-scan-unreadable",
    );
    assert.equal(unreadable.length, 1, "the unreadable directory is reported exactly once");
    assert.equal(unreadable[0]?.level, "warning");
    assert.match(unreadable[0]?.message ?? "", /EACCES/);
    assert.ok(
      (unreadable[0]?.message ?? "").includes(blocked),
      "the diagnostic must name the canonical unreadable directory",
    );
    assert.equal(
      pack.diagnostics.some((diagnostic) => diagnostic.code === "rule-scan-failed"),
      false,
      "one readdir failure is not also reported as a whole-scan failure",
    );
  });

  it("reports one unreadable rule directory when two source directories alias it", async (testContext) => {
    const repo = await createRepository();
    await writeRules(repo, ".agents", "base.md", "base\n");
    await writeRules(repo, ".agents", path.join("blocked", "lost.md"), "lost\n");
    try {
      await symlink(path.join(repo, ".agents"), path.join(repo, ".claude"), "dir");
    } catch {
      testContext.skip();
      return;
    }
    const blocked = await canonicalPath(path.join(repo, ".agents", "rules", "blocked"));

    const pack = await discoverRulePack(repo, ".", {
      readdir: simulatedReadDirectory(
        (directory) => pathKey(path.resolve(directory)) === pathKey(blocked),
        "EACCES",
      ),
    });

    assert.deepEqual(
      pack.sources.map((entry) => entry.workspaceRelativePath),
      [path.join(".agents", "rules", "base.md")],
    );
    assert.equal(
      pack.diagnostics.filter((diagnostic) => diagnostic.code === "rule-scan-unreadable").length,
      1,
      "an aliased rule directory must not duplicate its readdir failure",
    );
  });
});

describe("rule tool request resolution", () => {
  it("rejects a request without exactly one selector", () => {
    const config = createDefaultConfig();
    const state = stateWith(".agents/rules/a.md", "a\n");

    assert.equal(resolveRuleRequest({}, state, config).status, "invalid-input");
    assert.equal(resolveRuleRequest({ listActive: false }, state, config).status, "invalid-input");
    assert.equal(
      resolveRuleRequest({ scopeRef: "scope_x", listActive: true }, state, config).status,
      "invalid-input",
    );
    assert.equal(
      resolveRuleRequest({ directory: "A/B", listActive: true }, state, config).status,
      "invalid-input",
    );
  });

  it("returns a complete current bundle for an active reference", () => {
    const config = createDefaultConfig();
    const state = stateWith(".agents/rules/a.md", "first rule\n", "A/B/C");
    const ref = state.activeByScope.get("A/B/C")?.scopeRef ?? "";

    const result = resolveRuleRequest({ scopeRef: ref }, state, config);

    assert.equal(result.status, "current");
    assert.match(result.text, /^Status: current$/m);
    assert.match(result.text, /first rule/);
    assert.equal(result.text.split("Source: ").length - 1, 1);
  });

  it("resolves an active directory label without scanning", () => {
    const config = createDefaultConfig();
    const state = stateWith(".agents/rules/a.md", "rule body\n", path.join("A", "B"));

    const active = resolveRuleRequest({ directory: path.join("A", "B") }, state, config);
    assert.equal(active.status, "current");
    assert.match(active.text, /rule body/);

    const inactive = resolveRuleRequest({ directory: path.join("A", "X") }, state, config);
    assert.equal(inactive.status, "not-active");
    assert.match(inactive.text, /A.X|A\/X/);
    assert.doesNotMatch(inactive.text, /rule body/);
  });

  it("suggests listActive for unknown references and lists metadata without bodies", () => {
    const config = createDefaultConfig();
    const state = stateWith(".agents/rules/a.md", "rule body\n", "A/B");
    const ref = state.activeByScope.get("A/B")?.scopeRef ?? "";

    const unknown = resolveRuleRequest({ scopeRef: "scope_missing" }, state, config);
    assert.equal(unknown.status, "invalid-reference");
    assert.match(unknown.text, /listActive/);

    const listing = resolveRuleRequest({ listActive: true }, state, config);
    assert.equal(listing.status, "current");
    assert.match(listing.text, new RegExp(ref));
    assert.match(listing.text, /A.B/);
    assert.doesNotMatch(listing.text, /rule body/);
    assert.doesNotMatch(listing.text, /Source: /);
  });

  it("reports disabled rules without exposing bundles", () => {
    const config = createDefaultConfig();
    config.rules.enabled = false;
    const state = stateWith(".agents/rules/a.md", "rule body\n");

    const result = resolveRuleRequest({ listActive: true }, state, config);

    assert.equal(result.status, "not-active");
    assert.match(result.text, /disabled/i);
    assert.doesNotMatch(result.text, /rule body/);
  });

  it("keeps persisted payloads limited to branch-local active bundles", () => {
    const state = stateWith(".agents/rules/a.md", "rule body\n");
    const data = ruleStateData(state);

    assert.equal(data.bundles.length, 1);
    assert.equal(data.bundles[0]?.scope, "A/B");
    assert.equal(data.bundles[0]?.sources[0]?.content, "rule body\n");
  });
});

describe("rule revision counters", () => {
  it("advances the per-scope revision every time a bundle is registered", () => {
    const state = createRuleState();
    const revisions: number[] = [];

    for (let capture = 0; capture < 3; capture += 1) {
      // A compaction or reload clears active bundles before re-reading them.
      resetRuleState(state);
      const bundle = buildRuleBundle(
        "A/B",
        [source(".agents/rules/a.md", "a\n")],
        nextRuleRevision(state, "A/B"),
      );
      registerRuleBundle(state, bundle);
      revisions.push(state.activeByScope.get("A/B")?.revision ?? 0);
    }

    assert.deepEqual(revisions, [1, 2, 3]);
  });

  it("keeps the stored maximum so a branch restore continues above it", () => {
    const state = createRuleState();
    restoreRuleState(state, [
      persisted(1, false, [buildRuleBundle("A/B", [source(".agents/rules/a.md", "a\n")], 2)]),
      persisted(1, false, [buildRuleBundle("A/B", [source(".agents/rules/a.md", "a\n")], 5)]),
    ]);

    assert.equal(nextRuleRevision(state, "A/B"), 6);

    // A refresh boundary clears active bundles but must not reset the restore.
    resetRuleState(state);
    registerRuleBundle(
      state,
      buildRuleBundle("A/B", [source(".agents/rules/a.md", "a\n")], nextRuleRevision(state, "A/B")),
    );
    assert.equal(nextRuleRevision(state, "A/B"), 7);
  });

  it("derives the content hash from sources only, never from the revision", () => {
    const sources = [source(".agents/rules/a.md", "a\n")];
    const first = buildRuleBundle("A/B", sources, 1);
    const second = buildRuleBundle("A/B", sources, 7);

    assert.notEqual(second.revision, first.revision);
    assert.equal(second.contentHash, first.contentHash);
  });
});

describe("rule state restoration", () => {
  it("ignores malformed payloads and never overwrites a bundle for the same scope", () => {
    const bundle = buildRuleBundle("A/B", [source(".agents/rules/a.md", "a\n")], 2);
    const state = createRuleState();

    restoreRuleState(state, [
      persisted(1, false, [bundle]),
      persisted(1, false, [{ scope: "A/B", scopeRef: "scope_bad" } as unknown as RuleBundle]),
      {
        version: 1,
        kind: "rules",
        generation: 1,
        reset: false,
        data: null,
      } as unknown as PersistedStateEntry<RuleStateData>,
      persisted(1, false, [bundle]),
    ]);

    assert.equal(state.activeByScope.size, 1);
    assert.equal(state.activeByScope.get("A/B")?.contentHash, bundle.contentHash);
    assert.equal(state.scopeByRef.get(bundle.scopeRef), "A/B");
  });

  it("lets a newer reset generation clear older bundles", () => {
    const bundle = buildRuleBundle("A/B", [source(".agents/rules/a.md", "a\n")], 1);
    const state = createRuleState();
    resetRuleState(state);

    restoreRuleState(state, [persisted(1, false, [bundle]), persisted(2, true, [])]);

    assert.equal(state.generation, 2);
    assert.equal(state.activeByScope.size, 0);
  });

  it("retains only branch entries that follow the last compaction boundary", () => {
    const entries = [
      { type: "custom_message", id: "pointer", content: "pointer" },
      { type: "custom", id: "state" },
      { type: "compaction", id: "compaction", firstKeptEntryId: "state" },
      { type: "custom_message", id: "later", content: "later" },
    ];

    assert.deepEqual(
      retainedRuleBranchEntries(entries).map((entry) => entry.id),
      ["state", "compaction", "later"],
    );
    assert.deepEqual(
      retainedRuleBranchEntries([
        { type: "custom_message", id: "pointer", content: "pointer" },
        { type: "compaction", id: "compaction", firstKeptEntryId: null },
      ]),
      [],
    );
    assert.equal(retainedRuleBranchEntries(entries.slice(0, 2)).length, 2);
  });
});
