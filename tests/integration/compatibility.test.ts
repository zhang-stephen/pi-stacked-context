import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { afterEach, describe, it, vi } from "vitest";
import { discoverInstructionChain } from "../../src/instructions/discover.js";

interface ToolCallBlock {
  type: "toolCall";
  id: string;
  name: string;
  input: Record<string, unknown>;
}

interface PruneMessage {
  role: string;
  content?: unknown;
  toolCallId?: string;
  customType?: string;
}

interface CapturedBatch {
  toolCalls: { toolCallId: string; toolName: string; resultText: string }[];
}

interface SessionBranchEntry {
  type: "message";
  message: {
    role: string;
    content?: unknown;
    toolCallId?: string;
  };
}

const temporaryRoots: string[] = [];

const require = createRequire(import.meta.url);
const prunePackagePath = require.resolve("pi-context-prune/package.json");
const pruneRoot = path.dirname(prunePackagePath);

async function loadPruneModule<T>(relativePath: string): Promise<T> {
  return (await import(pathToFileURL(path.join(pruneRoot, relativePath)).href)) as T;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("pi-context-prune 3.2.0 compatibility", () => {
  it("uses the verified package version and extension entry", async () => {
    const manifest = JSON.parse(await readFile(prunePackagePath, "utf8")) as {
      version: string;
      pi?: { extensions?: string[] };
    };
    assert.equal(manifest.version, "3.2.0");
    assert.deepEqual(manifest.pi?.extensions, ["./dist/index.js"]);
  });

  it("prunes only summarized tool results and keeps pointer messages and tool calls", async () => {
    const pruner = await loadPruneModule<{
      pruneMessages(
        messages: readonly PruneMessage[],
        indexer: { isSummarized(toolCallId: string): boolean },
      ): PruneMessage[];
    }>("dist/src/pruner.js");

    const call: ToolCallBlock = { type: "toolCall", id: "call-1", name: "read", input: {} };
    const messages: PruneMessage[] = [
      { role: "user", content: "question" },
      { role: "assistant", content: [{ type: "text", text: "final" }, call] },
      { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "body" }] },
      {
        role: "custom",
        customType: "stacked-context-rule-pointer",
        content: "Scope-Ref: scope_0123456789abcdef",
      },
    ];

    const pruned = pruner.pruneMessages(messages, { isSummarized: (id) => id === "call-1" });
    assert.deepEqual(
      pruned.map((message) => message.role),
      ["user", "assistant", "custom"],
    );
    const assistant = pruned.at(1);
    assert.ok(assistant);
    const assistantContent = assistant.content as unknown[];
    assert.deepEqual(
      assistantContent[1],
      call,
      "assistant tool-call arguments remain after pruning",
    );
    assert.equal(
      (pruned[2] as { customType?: string }).customType,
      "stacked-context-rule-pointer",
      "the rule pointer message remains visible",
    );
  });

  it("captures and groups agent-message batches from the real branch scanner", async () => {
    const capture = await loadPruneModule<{
      captureUnindexedBatchesFromSession(
        branch: readonly SessionBranchEntry[],
        indexer: { isSummarized(toolCallId: string): boolean },
      ): CapturedBatch[];
      groupBatchesByMode(
        batches: readonly CapturedBatch[],
        mode: "agent-message" | "turn",
      ): CapturedBatch[];
    }>("dist/src/batch-capture.js");

    const call = (id: string): ToolCallBlock => ({
      type: "toolCall",
      id,
      name: "read",
      input: { path: "file.py" },
    });
    const branch: SessionBranchEntry[] = [
      { type: "message", message: { role: "user", content: "question" } },
      {
        type: "message",
        message: { role: "assistant", content: [call("call-1")] },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "call-1",
          content: [{ type: "text", text: "first result" }],
        },
      },
      {
        type: "message",
        message: { role: "assistant", content: [call("call-2")] },
      },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolCallId: "call-2",
          content: [{ type: "text", text: "second result" }],
        },
      },
    ];

    const batches = capture.captureUnindexedBatchesFromSession(branch, {
      isSummarized: () => false,
    });
    assert.equal(batches.length, 2);
    assert.equal(batches[0]?.toolCalls[0]?.resultText, "first result");
    const grouped = capture.groupBatchesByMode(batches, "agent-message");
    assert.equal(grouped.length, 1, "one agent-message span produces one summary batch");
    assert.deepEqual(
      grouped[0]?.toolCalls.map((toolCall) => toolCall.toolCallId),
      ["call-1", "call-2"],
    );
  });
});

describe("pi-subdir-context 1.1.7 native boundary", () => {
  it("keeps the cwd and ancestor instruction files Pi-native", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "stacked-context-native-"));
    temporaryRoots.push(root);
    const repo = path.join(root, "repo");
    const cwd = path.join(repo, "A", "B");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(cwd, "C", "D"), { recursive: true });
    await writeFile(path.join(repo, "AGENTS.md"), "# root\n");
    await writeFile(path.join(cwd, "AGENTS.md"), "# cwd\n");
    await writeFile(path.join(cwd, "C", "AGENTS.md"), "# deep\n");
    const target = path.join(cwd, "C", "D", "file.py");
    await writeFile(target, "print('file')\n");

    // pi-subdir-context 1.1.7 excludes the session cwd's own file and stops at
    // cwd; this extension additionally never visits ancestors above cwd.
    // Discovery reports realpath canonical files, so both sides are compared in
    // canonical form; a Windows 8.3 temporary root makes the fixture cwd a
    // short alias of the same directories.
    const chain = await discoverInstructionChain(target, cwd);
    assert.deepEqual(
      await Promise.all(chain.map((candidate) => realpath(candidate.selectedPath))),
      await Promise.all([
        realpath(path.join(cwd, "AGENTS.md")),
        realpath(path.join(cwd, "C", "AGENTS.md")),
      ]),
    );
    assert.deepEqual(
      chain.map((candidate) => candidate.native),
      [true, false],
      "the cwd is marked native and only descendants are extension-managed",
    );

    const directRead = await discoverInstructionChain(path.join(cwd, "C", "AGENTS.md"), cwd);
    assert.deepEqual(
      await Promise.all(directRead.map((candidate) => realpath(candidate.selectedPath))),
      await Promise.all([realpath(path.join(cwd, "AGENTS.md"))]),
      "a direct instruction read is excluded from its own chain",
    );
  });
});
