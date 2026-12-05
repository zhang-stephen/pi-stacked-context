import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { pathKey, workspaceRelativePatternProblem } from "../../src/discovery/paths.js";
import { rootPatternProblem } from "../../src/discovery/roots.js";

/**
 * Windows path behavior is string behavior: the platform is an input, so these
 * tests run unchanged on every operating system and no Windows runner is needed.
 */
describe("Windows path validation", () => {
  it("rejects drive and UNC paths in workspace-relative patterns", () => {
    for (const pattern of ["C:\\temp\\x", "C:/temp/x", "\\\\server\\share", "//server/share"]) {
      assert.notEqual(
        workspaceRelativePatternProblem(pattern),
        null,
        `${pattern} must not be a workspace-relative pattern`,
      );
    }
    assert.equal(workspaceRelativePatternProblem("vendor/generated"), null);
  });

  it("rejects parent escapes written with either separator", () => {
    for (const pattern of ["../outside", "..\\outside", "a\\..\\..\\outside"]) {
      assert.notEqual(
        workspaceRelativePatternProblem(pattern),
        null,
        `${pattern} must not escape the workspace root`,
      );
    }
    assert.equal(workspaceRelativePatternProblem("a\\b\\c"), null);
  });

  it("rejects drive and UNC paths as workspace root markers", () => {
    for (const pattern of ["C:\\temp", "\\\\server\\share", "//server/share", "a/b"]) {
      assert.notEqual(rootPatternProblem(pattern), null, `${pattern} must not be a root marker`);
    }
    assert.equal(rootPatternProblem(".git"), null);
  });
});

describe("platform path identity", () => {
  it("folds case only on the Windows platform", () => {
    assert.equal(pathKey("C:\\Repo\\Agent\\Skills", "win32"), "c:\\repo\\agent\\skills");
    assert.equal(
      pathKey("C:\\Repo\\Agent\\Skills", "linux"),
      "C:\\Repo\\Agent\\Skills",
      "a non-Windows platform keeps path case distinct",
    );
  });

  it("keeps two Windows path forms of one directory equal and unrelated directories distinct", () => {
    assert.equal(pathKey("C:\\Repo\\A", "win32"), pathKey("c:\\repo\\a", "win32"));
    assert.notEqual(pathKey("C:\\Repo\\A", "win32"), pathKey("C:\\Repo\\B", "win32"));
  });

  it("uses the running platform when no platform is supplied", () => {
    const candidate = "C:\\Repo\\Mixed\\Case";
    const expected = process.platform === "win32" ? candidate.toLowerCase() : candidate;
    assert.equal(pathKey(candidate), expected);
  });
});
