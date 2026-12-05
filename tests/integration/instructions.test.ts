import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import { discoverInstructionChain } from "../../src/instructions/discover.js";
import {
  applyInstructionPlan,
  type InstructionFileSystem,
  formatInstructionBlock,
  prepareInstructionAddition,
} from "../../src/instructions/inject.js";
import {
  createInstructionState,
  type InstructionSnapshot,
  reconcileVisibleInstructions,
  resetInstructionState,
} from "../../src/instructions/state.js";
import { visibleInstructionSourceIds } from "../../src/instructions/visibility.js";

interface InstructionRepository {
  readonly root: string;
  readonly cwd: string;
  readonly deepFile: string;
  readonly siblingFile: string;
}

const temporaryRoots: string[] = [];

async function createRepository(): Promise<InstructionRepository> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-instruction-reads-"));
  temporaryRoots.push(root);
  const repository = path.join(root, "repo");
  await mkdir(path.join(repository, ".git"), { recursive: true });
  await mkdir(path.join(repository, "service", "api", "handlers", "v2"), { recursive: true });
  await mkdir(path.join(repository, "service", "api", "internal"), { recursive: true });
  await writeFile(
    path.join(repository, "service", "api", "handlers", "v2", "read.py"),
    "print('read')\n",
  );
  await writeFile(
    path.join(repository, "service", "api", "internal", "hidden.py"),
    "print('hidden')\n",
  );
  const cwd = await realpath(path.join(repository, "service"));
  return {
    root,
    cwd,
    deepFile: path.join(cwd, "api", "handlers", "v2", "read.py"),
    siblingFile: path.join(cwd, "api", "internal", "hidden.py"),
  };
}

function repositoryPath(repository: InstructionRepository, ...segments: string[]): string {
  return path.join(repository.cwd, ...segments);
}

function readCounting(): { fileSystem: InstructionFileSystem; reads: () => number } {
  let reads = 0;
  return {
    fileSystem: {
      stat: (target) => stat(target),
      readFile: async (target) => {
        reads += 1;
        return readFile(target, "utf8");
      },
    },
    reads: () => reads,
  };
}

function blocksFor(snapshots: readonly InstructionSnapshot[]): { type: "text"; text: string }[] {
  return snapshots.map((snapshot) => ({ type: "text", text: formatInstructionBlock(snapshot) }));
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("directory instruction injection", () => {
  it("appends every applicable instruction file from cwd to the read file in outer-to-inner order", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "AGENTS.md"), "service-wide\n");
    await writeFile(path.join(repository.root, "repo", "AGENTS.md"), "repository-wide native\n");
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope\n");
    await writeFile(repositoryPath(repository, "api", "handlers", "AGENTS.md"), "handler-scope\n");
    await writeFile(repositoryPath(repository, "api", "handlers", "v2", "CLAUDE.md"), "v2-scope\n");

    const state = createInstructionState();
    const plan = await prepareInstructionAddition({
      targetPath: repository.deepFile,
      cwd: repository.cwd,
      config: createDefaultConfig(),
      state,
    });

    assert.ok(plan.accepted);
    assert.deepEqual(
      plan.snapshots.map((snapshot) => path.basename(snapshot.sourcePath)),
      ["AGENTS.md", "AGENTS.md", "CLAUDE.md"],
    );
    assert.match(plan.text, /api-scope[\s\S]*handler-scope[\s\S]*v2-scope/);
    assert.doesNotMatch(plan.text, /repository-wide native/);
    assert.doesNotMatch(plan.text, /service-wide/);
  });

  it("does not append the same source twice while its read result stays visible", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counting = readCounting();

    const firstPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );
    applyInstructionPlan(state, firstPlan);
    const visibleMessages = [
      { role: "user", content: "read it" },
      {
        role: "toolResult",
        toolName: "read",
        toolCallId: "call-1",
        content: blocksFor(firstPlan.snapshots),
      },
    ];
    reconcileVisibleInstructions(state, visibleInstructionSourceIds(visibleMessages, state));

    const secondPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );

    assert.deepEqual(secondPlan.snapshots, []);
    assert.equal(secondPlan.text, "");
    assert.equal(counting.reads(), 1);
  });

  it("keeps sibling branches separate and re-reads a different branch", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "api", "handlers", "AGENTS.md"), "handler-scope\n");
    await writeFile(repositoryPath(repository, "api", "internal", "AGENTS.md"), "internal-scope\n");
    const state = createInstructionState();
    const config = createDefaultConfig();

    const deepPlan = await prepareInstructionAddition({
      targetPath: repository.deepFile,
      cwd: repository.cwd,
      config,
      state,
    });
    applyInstructionPlan(state, deepPlan);
    const siblingPlan = await prepareInstructionAddition({
      targetPath: repository.siblingFile,
      cwd: repository.cwd,
      config,
      state,
    });

    assert.deepEqual(
      deepPlan.snapshots.map((snapshot) => snapshot.scope),
      [path.join("api", "handlers", "**")],
    );
    assert.deepEqual(
      siblingPlan.snapshots.map((snapshot) => snapshot.scope),
      [path.join("api", "internal", "**")],
    );
    assert.match(siblingPlan.text, /internal-scope/);
    assert.doesNotMatch(siblingPlan.text, /handler-scope/);
  });

  it("does not append the instruction file that was read directly", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope\n");
    await writeFile(repositoryPath(repository, "api", "handlers", "AGENTS.md"), "handler-scope\n");

    const chain = await discoverInstructionChain(
      repositoryPath(repository, "api", "handlers", "AGENTS.md"),
      repository.cwd,
    );
    const plan = await prepareInstructionAddition({
      targetPath: repositoryPath(repository, "api", "handlers", "AGENTS.md"),
      cwd: repository.cwd,
      config: createDefaultConfig(),
      state: createInstructionState(),
    });

    assert.deepEqual(
      chain.map((candidate) => path.relative(repository.cwd, candidate.directory)),
      [path.join("api")],
    );
    assert.deepEqual(
      plan.snapshots.map((snapshot) => snapshot.sourcePath),
      [repositoryPath(repository, "api", "AGENTS.md")],
    );
    assert.doesNotMatch(plan.text, /handler-scope/);
  });

  it("recovers the cached snapshot after the augmented read result leaves model context", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope v1\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counting = readCounting();

    const firstPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );
    applyInstructionPlan(state, firstPlan);
    const firstSnapshot = firstPlan.snapshots[0];
    assert.ok(firstSnapshot);

    reconcileVisibleInstructions(state, new Set());
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope v2\n");
    const reattachedPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );

    assert.ok(reattachedPlan.accepted);
    assert.equal(reattachedPlan.snapshots[0]?.contentSha256, firstSnapshot.contentSha256);
    assert.match(reattachedPlan.text, /api-scope v1/);
    assert.doesNotMatch(reattachedPlan.text, /api-scope v2/);
    assert.equal(counting.reads(), 1);
  });

  it("refreshes content only after compaction or reload", async () => {
    const repository = await createRepository();
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope v1\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counting = readCounting();

    const firstPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );
    applyInstructionPlan(state, firstPlan);
    await writeFile(repositoryPath(repository, "api", "AGENTS.md"), "api-scope v2\n");

    const stalePlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );
    assert.deepEqual(stalePlan.snapshots, []);

    resetInstructionState(state);
    const refreshedPlan = await prepareInstructionAddition(
      { targetPath: repository.deepFile, cwd: repository.cwd, config, state },
      counting.fileSystem,
    );

    assert.match(refreshedPlan.text, /api-scope v2/);
    assert.equal(counting.reads(), 2);
    assert.equal(refreshedPlan.snapshots[0]?.revision, 2);
  });
});
