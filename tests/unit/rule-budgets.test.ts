import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { describe, it } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import {
  buildRuleBundle,
  canonicalBundleText,
  type RuleSource,
  type RuleBundle,
} from "../../src/rules/bundles.js";
import { createRuleState, registerRuleBundle } from "../../src/rules/state.js";
import { resolveRuleRequest } from "../../src/rules/tool.js";

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function source(relativePath: string, content: string): RuleSource {
  return {
    sourceId: sha256(relativePath),
    sourcePath: path.resolve("/workspace", relativePath),
    workspaceRelativePath: relativePath,
    content,
  };
}

/** Builds a bundle whose canonical byte length is exactly the requested size. */
function bundleOfSize(byteLength: number): RuleBundle {
  const headerBytes = Buffer.byteLength(
    canonicalBundleText([source(".agents/rules/a.md", "")]),
    "utf8",
  );
  const content = "x".repeat(byteLength - headerBytes);
  return buildRuleBundle("A/B", [source(".agents/rules/a.md", content)], 1);
}

function stateWithBundle(bundle: RuleBundle) {
  const state = createRuleState();
  registerRuleBundle(state, bundle);
  return state;
}

describe("rule bundle budgets", () => {
  it("returns the complete bundle at exactly 65536 canonical bytes", () => {
    const config = createDefaultConfig();
    const bundle = bundleOfSize(65536);
    assert.equal(bundle.byteLength, 65536);

    const result = resolveRuleRequest(
      { scopeRef: bundle.scopeRef },
      stateWithBundle(bundle),
      config,
    );

    assert.equal(result.status, "current");
    assert.match(result.text, /^Status: current$/m);
    assert.match(result.text, /x{1000}/);
  });

  it("rejects 65537 canonical bytes as budget_exceeded without a partial body", () => {
    const config = createDefaultConfig();
    const bundle = bundleOfSize(65537);
    assert.equal(bundle.byteLength, 65537);

    const result = resolveRuleRequest(
      { scopeRef: bundle.scopeRef },
      stateWithBundle(bundle),
      config,
    );

    assert.equal(result.status, "budget_exceeded");
    assert.match(result.text, /Status: budget_exceeded/);
    assert.match(result.text, /65537/);
    assert.match(result.text, /65536/);
    assert.match(result.text, /A.B/);
    assert.match(result.text, /\.agents.rules.a\.md/);
    assert.doesNotMatch(result.text, /x{10}/);
    assert.doesNotMatch(result.text, /Status: current/);
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "budget_exceeded"));
  });

  it("sums multiple sources before comparing the bundle to the limit", () => {
    const config = createDefaultConfig();
    const firstHeader = Buffer.byteLength(
      canonicalBundleText([source(".agents/rules/a.md", "")]),
      "utf8",
    );
    const secondHeader = Buffer.byteLength(
      canonicalBundleText([source(".agents/rules/b.md", "")]),
      "utf8",
    );
    const separatorBytes = Buffer.byteLength("\n\n", "utf8");
    const contentBytes = 65537 - firstHeader - secondHeader - separatorBytes;
    const bundle = buildRuleBundle(
      path.join("A", "B"),
      [
        source(".agents/rules/a.md", "x".repeat(contentBytes - 1)),
        source(".agents/rules/b.md", "y"),
      ],
      1,
    );
    assert.equal(bundle.byteLength, 65537);

    const result = resolveRuleRequest(
      { directory: path.join("A", "B") },
      stateWithBundle(bundle),
      config,
    );

    assert.equal(result.status, "budget_exceeded");
    assert.match(result.text, /\.agents.rules.a\.md/);
    assert.match(result.text, /\.agents.rules.b\.md/);
    assert.doesNotMatch(result.text, /x{10}/);
  });

  it("honors a smaller configured limit", () => {
    const config = createDefaultConfig();
    config.rules.maxBundleBytes = 100;
    const bundle = bundleOfSize(101);

    const result = resolveRuleRequest(
      { scopeRef: bundle.scopeRef },
      stateWithBundle(bundle),
      config,
    );

    assert.equal(result.status, "budget_exceeded");
    assert.match(result.text, /101/);
    assert.match(result.text, /100/);
  });

  it("keeps the listActive index body-free for an oversized bundle", () => {
    const config = createDefaultConfig();
    const bundle = bundleOfSize(65537);

    const result = resolveRuleRequest({ listActive: true }, stateWithBundle(bundle), config);

    assert.equal(result.status, "current");
    assert.match(result.text, new RegExp(bundle.scopeRef));
    assert.doesNotMatch(result.text, /x{10}/);
  });
});
