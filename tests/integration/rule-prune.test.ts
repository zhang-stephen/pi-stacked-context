import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";
import { RULE_POINTER_CUSTOM_TYPE } from "../../src/rules/bundles.js";
import {
  cleanupRuleFixtures,
  createRuleFakeApi,
  createRuleFakeContext,
  createRuleFixture,
  invokeRulesTool,
  resultDetails,
  resultText,
  ruleBranchEntries,
  ruleToolResult,
  type RuleFakeApi,
  type RuleFakeContext,
  type RuleFixture,
  writeRuleFile,
} from "./rule-harness.js";

async function activateDeepScope(fixture: RuleFixture): Promise<{
  api: RuleFakeApi;
  ctx: RuleFakeContext;
  branch: unknown[];
  ref: string;
  contentHash: string;
}> {
  const api = createRuleFakeApi();
  extension(api as unknown as ExtensionAPI);
  const branch: unknown[] = [];
  const ctx = createRuleFakeContext(fixture.cwd, branch);
  await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
  await api.emit(
    "tool_result",
    ruleToolResult({
      toolName: "read",
      toolCallId: "read-1",
      input: { path: path.join(fixture.cwd, "C", "file.py") },
    }),
    ctx,
  );
  const deepPointer = api.sentMessages.find((message) =>
    message.content.includes(`Scope: ${path.join("A", "B", "C")}`),
  );
  assert.ok(deepPointer);
  const ref = /Scope-Ref: (scope_[0-9a-f]+)/.exec(deepPointer.content)?.[1] ?? "";
  assert.notEqual(ref, "");
  const loaded = await invokeRulesTool(api, ctx, { scopeRef: ref });
  const contentHash = /Content-SHA256: ([0-9a-f]{64})/.exec(resultText(loaded))?.[1] ?? "";
  assert.notEqual(contentHash, "");
  return { api, ctx, branch, ref, contentHash };
}

async function writeDefaultRules(fixture: RuleFixture): Promise<void> {
  await writeRuleFile(fixture.repo, ".agents", "root.md", "root body v1\n");
  await writeRuleFile(path.join(fixture.cwd, "C"), ".agents", "local.md", "local body v1\n");
}

function pointerMessageContent(api: RuleFakeApi): string[] {
  return api.sentMessages.map((message) => message.content);
}

/** The newest persisted revision for one scope, as a resume or reload would read it. */
function persistedRuleRevision(api: RuleFakeApi, scope: string): number | null {
  for (let index = api.entries.length - 1; index >= 0; index -= 1) {
    const entry = api.entries[index];
    if (entry?.type !== "custom" || entry.customType !== "stacked-context") {
      continue;
    }
    const persisted = entry.data as
      | { kind?: unknown; data?: { bundles?: { scope?: unknown; revision?: unknown }[] } }
      | undefined;
    if (persisted?.kind !== "rules") {
      continue;
    }
    const bundle = persisted.data?.bundles?.find((candidate) => candidate.scope === scope);
    if (typeof bundle?.revision === "number") {
      return bundle.revision;
    }
  }
  return null;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupRuleFixtures();
});

describe("rule prune recovery", () => {
  it("keeps the pointer and tool arguments after pruning and restores the complete bundle once", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);

    const { api, ctx, ref } = await activateDeepScope(fixture);
    const args = { scopeRef: ref };
    const loaded = await invokeRulesTool(api, ctx, args);
    assert.equal(loaded && resultDetails(loaded).status, "current");

    const pointer = api.sentMessages.find((message) =>
      message.content.includes(`Scope: ${path.join("A", "B", "C")}`),
    );
    assert.ok(pointer);
    const pointerEntry = {
      role: "custom",
      customType: RULE_POINTER_CUSTOM_TYPE,
      content: pointer.content,
      display: false,
      timestamp: 0,
    };
    const assistant = {
      role: "assistant",
      content: [
        { type: "text", text: "loaded the rule pack" },
        { type: "toolCall", id: "rules-call", name: "stacked_context_rules", arguments: args },
      ],
    };
    const pruned = [pointerEntry, assistant];
    const before = api.sentMessages.length;

    const contextResult = await api.emit("context", { type: "context", messages: pruned }, ctx);

    assert.equal(contextResult, undefined);
    assert.equal(api.sentMessages.length, before);
    assert.deepEqual(pruned[1], assistant);
    assert.deepEqual(api.entries.filter((entry) => entry.type === "custom").length >= 2, true);

    const repeated = await invokeRulesTool(api, ctx, args);
    const repeatedText = resultText(repeated);

    assert.equal(resultDetails(repeated).status, "current");
    assert.equal(repeatedText.split("root body v1").length - 1, 1);
    assert.equal(repeatedText.split("local body v1").length - 1, 1);
    assert.match(repeatedText, new RegExp(`Scope-Ref: ${ref}`));
  });

  it("does not refresh an active bundle after ordinary source edits", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const { api, ctx, ref } = await activateDeepScope(fixture);

    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body v2\n");
    const before = api.sentMessages.length;
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-2",
        input: { path: path.join(fixture.cwd, "C", "other.py") },
      }),
      ctx,
    );

    assert.equal(api.sentMessages.length, before);
    const loaded = await invokeRulesTool(api, ctx, { scopeRef: ref });
    const text = resultText(loaded);
    assert.match(text, /root body v1/);
    assert.doesNotMatch(text, /root body v2/);
  });

  it("re-reads active scopes on compaction, keeps references, and injects no body", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const { api, ctx, branch, ref, contentHash } = await activateDeepScope(fixture);

    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body v2\n");
    await rm(path.join(fixture.cwd, "C", ".agents", "rules", "local.md"));
    await writeRuleFile(path.join(fixture.cwd, "C"), ".claude", "new.md", "new body v2\n");
    branch.push(...ruleBranchEntries(api.entries));
    const sentBefore = api.sentMessages.length;

    await api.emit("session_compact", { type: "session_compact", reason: "manual" }, ctx);

    // Retained pointer messages are not duplicated by compaction reconciliation.
    assert.equal(api.sentMessages.length, sentBefore);

    for (const content of pointerMessageContent(api).slice(sentBefore)) {
      assert.doesNotMatch(content, /root body v2/);
      assert.doesNotMatch(content, /new body v2/);
    }

    const loaded = await invokeRulesTool(api, ctx, { scopeRef: ref });
    const text = resultText(loaded);

    assert.equal(resultDetails(loaded).status, "current");
    assert.match(text, new RegExp(`Scope-Ref: ${ref}`));
    assert.match(text, /root body v2/);
    assert.match(text, /new body v2/);
    assert.doesNotMatch(text, /local body v1/);
    assert.doesNotMatch(text, new RegExp(`Content-SHA256: ${contentHash}`));
  });

  it("advances one revision per lifecycle refresh and keeps the content hash stable", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const { api, ctx, branch, ref, contentHash } = await activateDeepScope(fixture);
    const scope = path.join("A", "B", "C");

    assert.equal(persistedRuleRevision(api, scope), 1);
    for (const expected of [2, 3]) {
      branch.push(...ruleBranchEntries(api.entries));
      await api.emit("session_compact", { type: "session_compact", reason: "manual" }, ctx);

      assert.equal(persistedRuleRevision(api, scope), expected);
      const text = resultText(await invokeRulesTool(api, ctx, { scopeRef: ref }));
      assert.match(
        text,
        new RegExp(`Content-SHA256: ${contentHash}`),
        "a revision-only refresh must not change the content hash",
      );
    }
  });

  it("restores the branch revision maximum before refreshing on reload", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const first = await activateDeepScope(fixture);
    const scope = path.join("A", "B", "C");

    first.branch.push(...ruleBranchEntries(first.api.entries));
    await first.api.emit(
      "session_compact",
      { type: "session_compact", reason: "manual" },
      first.ctx,
    );
    first.branch.push(...ruleBranchEntries(first.api.entries));
    assert.equal(persistedRuleRevision(first.api, scope), 2);

    const reloadedApi = createRuleFakeApi();
    extension(reloadedApi as unknown as ExtensionAPI);
    const reloadedContext = createRuleFakeContext(
      fixture.cwd,
      ruleBranchEntries(first.api.entries),
    );
    await reloadedApi.emit(
      "session_start",
      { type: "session_start", reason: "reload" },
      reloadedContext,
    );

    assert.equal(persistedRuleRevision(reloadedApi, scope), 3);
  });

  it("re-emits pointers that a compaction dropped from the rebuilt context", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const { api, ctx, branch } = await activateDeepScope(fixture);
    const entries = ruleBranchEntries(api.entries);
    const lastEntry = entries[entries.length - 1];
    branch.push({
      type: "compaction",
      id: "compaction-1",
      firstKeptEntryId: typeof lastEntry?.id === "string" ? lastEntry.id : null,
    });
    const sentBefore = api.sentMessages.length;

    await api.emit("session_compact", { type: "session_compact", reason: "manual" }, ctx);

    assert.equal(api.sentMessages.length, sentBefore + 2);
    for (const message of api.sentMessages.slice(sentBefore)) {
      assert.doesNotMatch(message.content, /root body|local body/);
    }
  });

  it("refreshes active scopes on reload without duplicating visible pointers", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const first = await activateDeepScope(fixture);
    assert.equal(first.api.sentMessages.length, 2);

    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body v2\n");
    await rm(path.join(fixture.cwd, "C", ".agents", "rules", "local.md"));
    await writeRuleFile(path.join(fixture.cwd, "C"), ".claude", "added.md", "added body v2\n");
    const branch = ruleBranchEntries(first.api.entries);

    const reloadedApi = createRuleFakeApi();
    extension(reloadedApi as unknown as ExtensionAPI);
    const reloadedContext = createRuleFakeContext(fixture.cwd, branch);
    await reloadedApi.emit(
      "session_start",
      { type: "session_start", reason: "reload" },
      reloadedContext,
    );

    assert.equal(reloadedApi.sentMessages.length, 0);
    const loaded = await invokeRulesTool(reloadedApi, reloadedContext, { scopeRef: first.ref });
    const text = resultText(loaded);
    assert.equal(resultDetails(loaded).status, "current");
    assert.match(text, /root body v2/);
    assert.match(text, /added body v2/);
    assert.doesNotMatch(text, /root body v1/);
    assert.doesNotMatch(text, /local body v1/);
    assert.match(text, new RegExp(`Scope-Ref: ${first.ref}`));
  });

  it("restores branch-local snapshots on resume without re-reading sources", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const first = await activateDeepScope(fixture);
    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body v2\n");
    const branch = ruleBranchEntries(first.api.entries);

    const resumedApi = createRuleFakeApi();
    extension(resumedApi as unknown as ExtensionAPI);
    const resumedContext = createRuleFakeContext(fixture.cwd, branch);
    await resumedApi.emit(
      "session_start",
      { type: "session_start", reason: "resume" },
      resumedContext,
    );

    assert.equal(resumedApi.sentMessages.length, 0);
    const loaded = await invokeRulesTool(resumedApi, resumedContext, { scopeRef: first.ref });
    const text = resultText(loaded);
    assert.match(text, /root body v1/);
    assert.doesNotMatch(text, /root body v2/);
  });

  it("re-emits a pointer from restored state when the branch lost the pointer message", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeDefaultRules(fixture);
    const first = await activateDeepScope(fixture);
    const persistedOnly: unknown[] = ruleBranchEntries(
      first.api.entries.filter((entry) => entry.type === "custom"),
    );

    const forkedApi = createRuleFakeApi();
    extension(forkedApi as unknown as ExtensionAPI);
    const forkedContext = createRuleFakeContext(fixture.cwd, persistedOnly);
    await forkedApi.emit("session_start", { type: "session_start", reason: "fork" }, forkedContext);

    assert.equal(forkedApi.sentMessages.length, 2);
    for (const message of forkedApi.sentMessages) {
      assert.doesNotMatch(message.content, /root body|local body/);
    }

    // Pi stores sent custom messages in the session branch; the fake harness
    // records them separately, so replay them before the tree navigation.
    persistedOnly.push(
      ...ruleBranchEntries(forkedApi.entries.filter((entry) => entry.type === "custom_message")),
    );
    await forkedApi.emit("session_tree", { type: "session_tree", newLeafId: null }, forkedContext);
    assert.equal(forkedApi.sentMessages.length, 2);
  });
});
