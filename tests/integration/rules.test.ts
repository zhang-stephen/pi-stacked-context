import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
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
  writeRuleFile,
} from "./rule-harness.js";

function pointerScopes(messages: readonly { content: string }[]): string[] {
  return messages.map((message) => {
    const match = /^Scope: (.+)$/m.exec(message.content);
    return match?.[1] ?? "";
  });
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanupRuleFixtures();
});

describe("additive rule activation", () => {
  it("activates the cwd scope at session start with one body-free pointer", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(fixture.repo, ".agents", "base.md", "repository rule body\n");
    await writeRuleFile(fixture.cwd, ".agents", "local.md", "module rule body\n");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);

    assert.ok(api.tools.has("stacked_context_rules"));
    assert.equal(api.sentMessages.length, 1);
    const pointer = api.sentMessages[0];
    assert.ok(pointer);
    assert.equal(pointer.customType, RULE_POINTER_CUSTOM_TYPE);
    assert.deepEqual(pointerScopes([pointer]), [path.join("A", "B")]);
    assert.match(pointer.content, /Scope-Ref: scope_[0-9a-f]{16}/);
    assert.match(pointer.content, /Call stacked_context_rules/);
    assert.doesNotMatch(pointer.content, /repository rule body/);
    assert.doesNotMatch(pointer.content, /module rule body/);
  });

  it("activates read targets with ancestor sources and reuses one pointer per scope", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body\n");
    await writeRuleFile(path.join(fixture.repo, "A"), ".agents", "a.md", "a body\n");
    await writeRuleFile(fixture.cwd, ".agents", "b.md", "b body\n");
    await writeRuleFile(path.join(fixture.cwd, "C"), ".claude", "c.md", "c body\n");
    await writeRuleFile(path.join(fixture.cwd, "C", "D"), ".agents", "d.md", "d body\n");
    await writeRuleFile(path.join(fixture.cwd, "X"), ".agents", "sibling.md", "sibling body\n");
    const target = path.join(fixture.cwd, "C", "D", "file.py");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, "print('file')\n");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(api.sentMessages.length, 1);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-1",
        input: { path: target },
      }),
      ctx,
    );
    assert.equal(api.sentMessages.length, 2);
    const deepPointer = api.sentMessages[1];
    assert.ok(deepPointer);
    assert.deepEqual(pointerScopes([deepPointer]), [path.join("A", "B", "C", "D")]);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-2",
        input: { path: path.join(fixture.cwd, "C", "D", "other.py") },
      }),
      ctx,
    );
    assert.equal(api.sentMessages.length, 2);

    const ref = /Scope-Ref: (scope_[0-9a-f]+)/.exec(deepPointer.content)?.[1] ?? "";
    const loaded = await invokeRulesTool(api, ctx, { scopeRef: ref });
    const body = resultText(loaded);
    const sources = body
      .split("Source: ")
      .slice(1)
      .map((entry) => entry.split("\n")[0]);

    assert.equal(resultDetails(loaded).status, "current");
    assert.deepEqual(sources, [
      path.join(".agents", "rules", "root.md"),
      path.join("A", ".agents", "rules", "a.md"),
      path.join("A", "B", ".agents", "rules", "b.md"),
      path.join("A", "B", "C", ".claude", "rules", "c.md"),
      path.join("A", "B", "C", "D", ".agents", "rules", "d.md"),
    ]);
    for (const content of ["root body", "a body", "b body", "c body", "d body"]) {
      assert.equal(body.split(content).length - 1, 1);
    }
    assert.doesNotMatch(body, /sibling body/);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-3",
        input: { path: path.join(fixture.cwd, "X", "file.py") },
      }),
      ctx,
    );
    assert.equal(api.sentMessages.length, 3);
    const siblingPointer = api.sentMessages[2];
    assert.ok(siblingPointer);
    assert.deepEqual(pointerScopes([siblingPointer]), [path.join("A", "B", "X")]);
  });

  it("activates an aliased cwd and a not-yet-created write target under one canonical scope", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(fixture.repo, ".agents", "root.md", "root body\n");
    await writeRuleFile(path.join(fixture.cwd, "C"), ".agents", "c.md", "c body\n");
    const alias = path.join(fixture.root, "alias-repo");
    await symlink(fixture.repo, alias, "junction");
    const aliasCwd = path.join(alias, "A", "B");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(aliasCwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.deepEqual(
      pointerScopes(api.sentMessages),
      [path.join("A", "B")],
      "the aliased cwd resolves to its native workspace-relative scope label",
    );

    // Write results name a file that did not exist before the call, so realpath
    // falls back to the nearest existing ancestor and must still match the
    // canonical cwd instead of the alias form.
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "write",
        toolCallId: "write-call",
        input: { path: path.join(aliasCwd, "C", "new.py"), content: "" },
      }),
      ctx,
    );

    assert.deepEqual(pointerScopes(api.sentMessages), [
      path.join("A", "B"),
      path.join("A", "B", "C"),
    ]);
    const deepPointer = api.sentMessages[1];
    assert.ok(deepPointer);
    const ref = /Scope-Ref: (scope_[0-9a-f]+)/.exec(deepPointer.content)?.[1] ?? "";
    assert.notEqual(ref, "");

    const loaded = await invokeRulesTool(api, ctx, { scopeRef: ref });
    const body = resultText(loaded);
    assert.equal(resultDetails(loaded).status, "current");
    assert.ok(body.includes(`Scope: ${path.join("A", "B", "C")}`));
    assert.match(body, /root body/);
    assert.match(body, /c body/);

    const byDirectory = await invokeRulesTool(api, ctx, { directory: path.join("A", "B", "C") });
    assert.equal(resultDetails(byDirectory).status, "current");
    assert.match(resultText(byDirectory), /c body/);

    // Reload restores branch state by native scope label and preserves the
    // reference even though every restart enters through the alias form.
    const reloadedApi = createRuleFakeApi();
    extension(reloadedApi as unknown as ExtensionAPI);
    const reloadedContext = createRuleFakeContext(aliasCwd, ruleBranchEntries(api.entries));
    await reloadedApi.emit(
      "session_start",
      { type: "session_start", reason: "reload" },
      reloadedContext,
    );
    const restored = await invokeRulesTool(reloadedApi, reloadedContext, { scopeRef: ref });
    assert.equal(resultDetails(restored).status, "current");
    assert.ok(resultText(restored).includes(`Scope-Ref: ${ref}`));
  });

  it("activates successful write, edit, and list targets but not failures, nesting, or bash", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(path.join(fixture.cwd, "C"), ".agents", "c.md", "c body\n");
    await writeRuleFile(path.join(fixture.cwd, "D"), ".agents", "d.md", "d body\n");
    await writeRuleFile(path.join(fixture.cwd, "Z"), ".agents", "z.md", "z body\n");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(api.sentMessages.length, 0);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "failed-read",
        input: { path: path.join(fixture.cwd, "C", "missing.py") },
        isError: true,
      }),
      ctx,
    );
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "nested-read",
        parentToolCallId: "call-0",
        input: { path: path.join(fixture.cwd, "C", "nested.py") },
      }),
      ctx,
    );
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "bash",
        toolCallId: "bash-call",
        input: { command: "cat C/file.py" },
      }),
      ctx,
    );
    assert.equal(api.sentMessages.length, 0);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "write",
        toolCallId: "write-call",
        input: { path: path.join(fixture.cwd, "C", "new.py"), content: "" },
      }),
      ctx,
    );
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "edit",
        toolCallId: "edit-call",
        input: { path: path.join(fixture.cwd, "D", "file.py"), edits: [] },
      }),
      ctx,
    );
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "ls",
        toolCallId: "ls-call",
        input: { path: path.join(fixture.cwd, "Z") },
      }),
      ctx,
    );

    assert.deepEqual(pointerScopes(api.sentMessages), [
      path.join("A", "B", "C"),
      path.join("A", "B", "D"),
      path.join("A", "B", "Z"),
    ]);
  });

  it("does not activate targets outside the session cwd", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(path.join(fixture.repo, "A"), ".agents", "a.md", "a body\n");
    const outside = path.join(fixture.repo, "A", "outside.py");
    await writeFile(outside, "print('outside')\n");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    // The cwd scope includes the repository-level ancestor rule directory.
    assert.equal(api.sentMessages.length, 1);

    await api.emit(
      "tool_result",
      ruleToolResult({ toolName: "read", toolCallId: "read-1", input: { path: outside } }),
      ctx,
    );

    assert.equal(api.sentMessages.length, 1);
    const listing = await invokeRulesTool(api, ctx, { listActive: true });
    assert.ok(resultText(listing).includes(path.join("A", "B")));
    assert.ok(!resultText(listing).includes(`  A  `));
  });

  it("supports exactly one selector and suggests listActive for unknown references", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeRuleFile(path.join(fixture.cwd, "C"), ".agents", "c.md", "c body\n");
    await writeRuleFile(path.join(fixture.cwd, "X"), ".agents", "x.md", "x body\n");
    const target = path.join(fixture.cwd, "C", "file.py");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await api.emit(
      "tool_result",
      ruleToolResult({ toolName: "read", toolCallId: "read-1", input: { path: target } }),
      ctx,
    );
    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-2",
        input: { path: path.join(fixture.cwd, "X", "file.py") },
      }),
      ctx,
    );

    const listing = await invokeRulesTool(api, ctx, { listActive: true });
    const listingText = resultText(listing);
    assert.equal(resultDetails(listing).status, "current");
    assert.ok(listingText.includes(path.join("A", "B", "C")));
    assert.ok(listingText.includes(path.join("A", "B", "X")));
    assert.doesNotMatch(listingText, /c body/);
    assert.doesNotMatch(listingText, /x body/);

    const byDirectory = await invokeRulesTool(api, ctx, { directory: path.join("A", "B", "C") });
    assert.equal(resultDetails(byDirectory).status, "current");
    assert.match(resultText(byDirectory), /c body/);

    const unknown = await invokeRulesTool(api, ctx, { scopeRef: "scope_missing" });
    assert.equal(resultDetails(unknown).status, "invalid-reference");
    assert.match(resultText(unknown), /listActive/);

    const twoModes = await invokeRulesTool(api, ctx, {
      directory: path.join("A", "B", "C"),
      listActive: true,
    });
    assert.equal(resultDetails(twoModes).status, "invalid-input");

    const noMode = await invokeRulesTool(api, ctx, {});
    assert.equal(resultDetails(noMode).status, "invalid-input");

    const inactive = await invokeRulesTool(api, ctx, { directory: path.join("A", "B", "Z") });
    assert.equal(resultDetails(inactive).status, "not-active");
  });

  it("ignores a rule directory symlink that leaves the workspace", async (testContext) => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    const external = path.join(fixture.root, "external");
    await writeRuleFile(external, ".agents", "external.md", "external body\n");
    const target = path.join(fixture.cwd, "file.py");
    await mkdir(path.join(fixture.cwd, ".claude"), { recursive: true });

    try {
      await symlink(
        path.join(external, ".agents", "rules"),
        path.join(fixture.cwd, ".claude", "rules"),
      );
    } catch {
      testContext.skip();
      return;
    }

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await api.emit(
      "tool_result",
      ruleToolResult({ toolName: "read", toolCallId: "read-1", input: { path: target } }),
      ctx,
    );

    assert.equal(api.sentMessages.length, 0);
    const listing = await invokeRulesTool(api, ctx, { listActive: true });
    assert.doesNotMatch(resultText(listing), /external body/);
  });

  it("stays inert when rules are disabled by configuration", async () => {
    const fixture = await createRuleFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await mkdir(path.join(fixture.agentDir, "stacked-context"), { recursive: true });
    await writeFile(
      path.join(fixture.agentDir, "stacked-context", "settings.json"),
      JSON.stringify({ version: 1, rules: { enabled: false } }),
    );
    await writeRuleFile(fixture.cwd, ".agents", "local.md", "local body\n");

    const api = createRuleFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createRuleFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    assert.equal(api.sentMessages.length, 0);

    await api.emit(
      "tool_result",
      ruleToolResult({
        toolName: "read",
        toolCallId: "read-1",
        input: { path: path.join(fixture.cwd, "file.py") },
      }),
      ctx,
    );
    assert.equal(api.sentMessages.length, 0);

    const listing = await invokeRulesTool(api, ctx, { listActive: true });
    assert.equal(resultDetails(listing).status, "not-active");
    assert.match(resultText(listing), /disabled/i);
  });
});
