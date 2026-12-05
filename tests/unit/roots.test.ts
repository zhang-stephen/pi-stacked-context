import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { isInside } from "../../src/discovery/paths.js";
import { findWorkspaceRoot, rootPatternProblem } from "../../src/discovery/roots.js";

const temporaryRoots: string[] = [];

async function createTemporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-roots-"));
  temporaryRoots.push(root);
  return root;
}

async function createDirectory(basePath: string, relativePath: string): Promise<string> {
  const target = path.join(basePath, relativePath);
  await mkdir(target, { recursive: true });
  return target;
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("workspace root selection", () => {
  it("selects the nearest .git directory from a deeply nested cwd", async () => {
    const root = await createTemporaryRoot();
    const repository = await createDirectory(root, "repo");
    await createDirectory(repository, ".git");
    const cwd = await createDirectory(repository, path.join("A", "B"));

    const workspace = await findWorkspaceRoot(cwd, [".git", ".repo"]);

    assert.equal(workspace.root, repository);
    assert.equal(workspace.matchedPattern, ".git");
  });

  it("selects a .repo directory marker", async () => {
    const root = await createTemporaryRoot();
    const repository = await createDirectory(root, "repo");
    await createDirectory(repository, ".repo");
    const cwd = await createDirectory(repository, "A");

    const workspace = await findWorkspaceRoot(cwd, [".git", ".repo"]);

    assert.equal(workspace.root, repository);
    assert.equal(workspace.matchedPattern, ".repo");
  });

  it("accepts a .git file, as used by worktrees and submodules", async () => {
    const root = await createTemporaryRoot();
    const repository = await createDirectory(root, "repo");
    await writeFile(
      path.join(repository, ".git"),
      "gitdir: ../../main/.git/worktrees/repo\n",
      "utf8",
    );
    const cwd = await createDirectory(repository, "nested");

    const workspace = await findWorkspaceRoot(cwd, [".git", ".repo"]);

    assert.equal(workspace.root, repository);
    assert.equal(workspace.matchedPattern, ".git");
  });

  it("stops at the nearest marker even when an outer marker exists", async () => {
    const root = await createTemporaryRoot();
    const outer = await createDirectory(root, "outer");
    await createDirectory(outer, ".git");
    const inner = await createDirectory(outer, "inner");
    await createDirectory(inner, ".repo");
    const cwd = await createDirectory(inner, "module");

    const workspace = await findWorkspaceRoot(cwd, [".git", ".repo"]);

    assert.equal(workspace.root, inner);
    assert.equal(workspace.matchedPattern, ".repo");
  });

  it("keeps cwd as the root when no marker matches", async () => {
    const root = await createTemporaryRoot();
    const cwd = await createDirectory(root, path.join("plain", "nested"));

    const workspace = await findWorkspaceRoot(cwd, [".git", ".repo"]);

    assert.equal(workspace.root, cwd);
    assert.equal(workspace.matchedPattern, undefined);
  });

  it("keeps cwd as the root for an empty root pattern list", async () => {
    const root = await createTemporaryRoot();
    const repository = await createDirectory(root, "repo");
    await createDirectory(repository, ".git");
    const cwd = await createDirectory(repository, path.join("A", "B"));

    const workspace = await findWorkspaceRoot(cwd, []);

    assert.equal(workspace.root, cwd);
    assert.equal(workspace.matchedPattern, undefined);
  });

  it("matches glob syntax in root patterns instead of comparing names", async () => {
    const root = await createTemporaryRoot();
    const repository = await createDirectory(root, "repo");
    await createDirectory(repository, ".git");
    const cwd = await createDirectory(repository, "A");

    const workspace = await findWorkspaceRoot(cwd, [".git*"]);

    assert.equal(workspace.root, repository);
    assert.equal(workspace.matchedPattern, ".git*");
  });
});

describe("root pattern safety", () => {
  it("accepts marker basenames and glob syntax without separators", () => {
    for (const pattern of [".git", ".repo", ".git*", "{.git,.repo}", ".[gG]it"]) {
      assert.equal(rootPatternProblem(pattern), null, `expected ${pattern} to be accepted`);
    }
  });

  it("rejects overly broad, absolute, and separator-bearing patterns", () => {
    const unsafePatterns = [
      "",
      "*",
      "**",
      "?*",
      "[!.]*",
      "{,.*}*",
      ".*",
      ".",
      "..",
      "/absolute",
      "C:\\outside",
      "C:/outside",
      "\\\\server\\share",
      "parent/child",
      "parent\\child",
      "../escape",
      "nested/..",
    ];

    for (const pattern of unsafePatterns) {
      assert.notEqual(rootPatternProblem(pattern), null, `expected ${pattern} to be rejected`);
    }
  });
});

describe("workspace containment", () => {
  it("treats native child paths as inside and siblings as outside", () => {
    const root = path.join(tmpdir(), "stacked-context-containment");
    const child = path.join(root, "A", "B");
    const sibling = `${root}-other`;

    assert.equal(isInside(root, child), true);
    assert.equal(isInside(root, root), false);
    assert.equal(isInside(root, sibling), false);
    assert.equal(isInside(root, path.dirname(root)), false);
  });

  it("does not compare string prefixes", () => {
    const root = path.join(tmpdir(), "repo");
    const prefixSibling = path.join(tmpdir(), "repository", "A");

    assert.equal(isInside(root, prefixSibling), false);
  });
});
