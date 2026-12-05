import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";
import { STACKED_CONTEXT_CUSTOM_TYPE } from "../../src/shared/persistence.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

interface FakeApi {
  readonly registered: string[];
  readonly entries: { customType: string; data: unknown }[];
  readonly sentMessages: unknown[];
  emit(event: string, payload: unknown, ctx: FakeContext): Promise<unknown>;
  on(event: string, handler: Handler): () => void;
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(message: unknown): void;
  registerTool(tool: { name: string }): void;
  registerCommand(): void;
}

interface FakeContext {
  readonly cwd: string;
  readonly hasUI: boolean;
  readonly ui: { notify(message: string, type?: string): void };
  readonly notifications: { message: string; type: string | undefined }[];
  readonly branch: readonly unknown[];
  isProjectTrusted(): boolean;
  readonly sessionManager: { getBranch(): readonly unknown[] };
}

interface Fixture {
  readonly root: string;
  readonly cwd: string;
  readonly target: string;
  readonly agentDir: string;
}

const temporaryRoots: string[] = [];

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-prune-"));
  temporaryRoots.push(root);
  const repository = path.join(root, "repo");
  await mkdir(path.join(repository, ".git"), { recursive: true });
  await mkdir(path.join(repository, "A", "B", "C", "D"), { recursive: true });
  await writeFile(path.join(repository, "A", "B", "C", "D", "file.py"), "print('file')\n");
  const agentDir = path.join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  const cwd = await realpath(path.join(repository, "A", "B"));
  return { root, cwd, target: path.join(cwd, "C", "D", "file.py"), agentDir };
}

function createFakeApi(): FakeApi {
  const handlers = new Map<string, Handler[]>();
  const registered: string[] = [];
  const entries: { customType: string; data: unknown }[] = [];
  const sentMessages: unknown[] = [];

  async function emit(event: string, payload: unknown, ctx: FakeContext): Promise<unknown> {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) {
      const value = await handler(payload, ctx);
      if (value !== undefined) {
        result = value;
      }
    }
    return result;
  }

  return {
    registered,
    entries,
    sentMessages,
    emit,
    on(event: string, handler: Handler) {
      registered.push(event);
      const existing = handlers.get(event) ?? [];
      existing.push(handler);
      handlers.set(event, existing);
      return () => undefined;
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push({ customType, data });
    },
    sendMessage(message: unknown) {
      sentMessages.push(message);
    },
    registerTool() {
      return undefined;
    },
    registerCommand() {
      return undefined;
    },
  };
}

function createFakeContext(cwd: string, branch: readonly unknown[] = []): FakeContext {
  const notifications: { message: string; type: string | undefined }[] = [];
  return {
    cwd,
    hasUI: false,
    notifications,
    branch,
    ui: {
      notify(message: string, type?: string) {
        notifications.push({ message, type });
      },
    },
    isProjectTrusted: () => true,
    sessionManager: { getBranch: () => branch },
  };
}

function readEvent(targetPath: string, toolCallId: string): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "read",
    toolCallId,
    input: { path: targetPath },
    content: [{ type: "text", text: "print('file')\n" }],
    isError: false,
    details: undefined,
  };
}

function resultText(result: unknown): string {
  const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content;
  return (content ?? []).map((block) => block.text ?? "").join("\n");
}

function instructionBlocks(result: unknown): { type?: string; text?: string }[] {
  const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content;
  return (content ?? []).slice(1);
}

function readResultMessage(toolCallId: string, result: unknown): Record<string, unknown> {
  const content = (result as { content?: unknown[] } | undefined)?.content ?? [];
  return { role: "toolResult", toolName: "read", toolCallId, content };
}

/** Replays persisted entries as one branch, the way a resume or tree look-up sees them. */
function branchEntries(
  entries: readonly { customType: string; data: unknown }[],
): Record<string, unknown>[] {
  return entries.map((entry, index) => ({
    type: "custom",
    id: `entry-${index}`,
    parentId: index === 0 ? null : `entry-${index - 1}`,
    timestamp: new Date(0).toISOString(),
    customType: entry.customType,
    data: entry.data,
  }));
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("instruction prune recovery", () => {
  it("re-attaches the cached snapshot after the augmented read result leaves model context", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v1\n");
    const api = createFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);

    const first = await api.emit("tool_result", readEvent(fixture.target, "call-1"), ctx);
    const firstBlocks = instructionBlocks(first);
    assert.equal(firstBlocks.length, 1);
    assert.match(firstBlocks[0]?.text ?? "", /c-scope v1/);
    assert.equal(resultText(first).startsWith("print('file')\n"), true);

    const visible = [
      { role: "user", content: "read the file" },
      readResultMessage("call-1", first),
    ];
    assert.equal(await api.emit("context", { type: "context", messages: visible }, ctx), undefined);
    assert.equal(visible.length, 2);

    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v2\n");
    const pruned = [
      { role: "user", content: "read the file" },
      { role: "assistant", content: [{ type: "text", text: "pruned read result t1" }] },
    ];
    assert.equal(await api.emit("context", { type: "context", messages: pruned }, ctx), undefined);
    assert.equal(pruned.length, 2);

    const second = await api.emit("tool_result", readEvent(fixture.target, "call-2"), ctx);
    const secondBlocks = instructionBlocks(second);

    assert.equal(secondBlocks.length, 1);
    assert.match(secondBlocks[0]?.text ?? "", /c-scope v1/);
    assert.doesNotMatch(secondBlocks[0]?.text ?? "", /c-scope v2/);
    assert.equal(api.sentMessages.length, 0);
    assert.ok(!api.registered.includes("before_agent_start"));
    assert.ok(!api.registered.includes("context_with_system"));
    assert.deepEqual(api.registered, [
      "resources_discover",
      "session_start",
      "session_compact",
      "session_tree",
      "context",
      "tool_result",
    ]);
  });

  it("does not reinsert instruction content by itself when a read result is pruned", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope\n");
    const api = createFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    const first = await api.emit("tool_result", readEvent(fixture.target, "call-1"), ctx);
    await api.emit(
      "context",
      {
        type: "context",
        messages: [readResultMessage("call-1", first)],
      },
      ctx,
    );

    const pruned = [{ role: "user", content: "pruned" }];
    const result = await api.emit("context", { type: "context", messages: pruned }, ctx);

    assert.equal(result, undefined);
    assert.deepEqual(pruned, [{ role: "user", content: "pruned" }]);
    assert.equal(api.entries.length > 0, true);
    assert.equal(api.sentMessages.length, 0);
  });

  it("clears known snapshots on compaction so the next read uses current content", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v1\n");
    const api = createFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
    await api.emit("tool_result", readEvent(fixture.target, "call-1"), ctx);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v2\n");
    await api.emit("session_compact", { type: "session_compact", reason: "manual" }, ctx);

    const refreshed = await api.emit("tool_result", readEvent(fixture.target, "call-2"), ctx);
    const blocks = instructionBlocks(refreshed);

    assert.equal(blocks.length, 1);
    assert.match(blocks[0]?.text ?? "", /c-scope v2/);
    assert.doesNotMatch(blocks[0]?.text ?? "", /c-scope v1/);
  });

  it("restores branch-local snapshots on resume without rereading the source", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v1\n");
    const firstApi = createFakeApi();
    extension(firstApi as unknown as ExtensionAPI);
    const firstContext = createFakeContext(fixture.cwd);
    await firstApi.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      firstContext,
    );
    await firstApi.emit("tool_result", readEvent(fixture.target, "call-1"), firstContext);

    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v2\n");
    const branch = branchEntries(
      firstApi.entries.filter((entry) => entry.customType === STACKED_CONTEXT_CUSTOM_TYPE),
    );
    assert.equal(branch.length, 1);

    const resumedApi = createFakeApi();
    extension(resumedApi as unknown as ExtensionAPI);
    const resumedContext = createFakeContext(fixture.cwd, branch);
    await resumedApi.emit(
      "session_start",
      { type: "session_start", reason: "resume" },
      resumedContext,
    );
    await resumedApi.emit(
      "context",
      {
        type: "context",
        messages: [{ role: "user", content: "pruned" }],
      },
      resumedContext,
    );

    const restored = await resumedApi.emit(
      "tool_result",
      readEvent(fixture.target, "call-3"),
      resumedContext,
    );
    const blocks = instructionBlocks(restored);

    assert.equal(blocks.length, 1);
    assert.match(blocks[0]?.text ?? "", /c-scope v1/);
    assert.doesNotMatch(blocks[0]?.text ?? "", /c-scope v2/);

    await resumedApi.emit(
      "session_tree",
      { type: "session_tree", newLeafId: "entry-0" },
      resumedContext,
    );
    await resumedApi.emit(
      "context",
      {
        type: "context",
        messages: [{ role: "user", content: "pruned" }],
      },
      resumedContext,
    );
    const afterTree = await resumedApi.emit(
      "tool_result",
      readEvent(fixture.target, "call-4"),
      resumedContext,
    );
    assert.match(resultText(afterTree), /c-scope v1/);
  });

  it("persists a reload generation reset so a later resume cannot restore stale snapshots", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v1\n");
    const firstApi = createFakeApi();
    extension(firstApi as unknown as ExtensionAPI);
    const firstContext = createFakeContext(fixture.cwd);
    await firstApi.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      firstContext,
    );
    await firstApi.emit("tool_result", readEvent(fixture.target, "call-1"), firstContext);
    const beforeReload = firstApi.entries.filter(
      (entry) => entry.customType === STACKED_CONTEXT_CUSTOM_TYPE,
    );
    assert.equal(beforeReload.length, 1);

    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope v2\n");
    const reloadedApi = createFakeApi();
    extension(reloadedApi as unknown as ExtensionAPI);
    const reloadedContext = createFakeContext(fixture.cwd, branchEntries(beforeReload));
    await reloadedApi.emit(
      "session_start",
      { type: "session_start", reason: "reload" },
      reloadedContext,
    );

    assert.equal(reloadedApi.entries.length, 1);
    const resetEntry = reloadedApi.entries[0];
    assert.equal((resetEntry?.data as { reset?: boolean } | undefined)?.reset, true);

    const resumedBranch = branchEntries([
      ...beforeReload,
      ...reloadedApi.entries.filter((entry) => entry.customType === STACKED_CONTEXT_CUSTOM_TYPE),
    ]);
    const resumedApi = createFakeApi();
    extension(resumedApi as unknown as ExtensionAPI);
    const resumedContext = createFakeContext(fixture.cwd, resumedBranch);
    await resumedApi.emit(
      "session_start",
      { type: "session_start", reason: "resume" },
      resumedContext,
    );
    await resumedApi.emit(
      "context",
      { type: "context", messages: [{ role: "user", content: "reloaded" }] },
      resumedContext,
    );
    const restored = await resumedApi.emit(
      "tool_result",
      readEvent(fixture.target, "call-2"),
      resumedContext,
    );
    const blocks = instructionBlocks(restored);

    assert.equal(blocks.length, 1);
    assert.match(blocks[0]?.text ?? "", /c-scope v2/);
    assert.doesNotMatch(blocks[0]?.text ?? "", /c-scope v1/);
  });

  it("does not augment nested read results that never reach the transcript", async () => {
    const fixture = await createFixture();
    vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "c-scope\n");
    const api = createFakeApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd);
    await api.emit("session_start", { type: "session_start", reason: "startup" }, ctx);

    const result = await api.emit(
      "tool_result",
      { ...readEvent(fixture.target, "call-1"), parentToolCallId: "call-0" },
      ctx,
    );

    assert.equal(result, undefined);
    assert.equal(api.entries.length, 0);
  });
});
