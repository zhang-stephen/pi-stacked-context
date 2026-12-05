import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import {
  discoverInstructionChain,
  type InstructionStatPort,
} from "../../src/instructions/discover.js";
import {
  applyInstructionPlan,
  type InstructionFileSystem,
  formatInstructionBlock,
  prepareInstructionAddition,
} from "../../src/instructions/inject.js";
import {
  createInstructionState,
  hashInstructionContent,
  instructionDirectReadEntries,
  instructionSourceId,
  instructionStateData,
  recordDirectInstructionRead,
  recordInstructionSnapshots,
  reconcileVisibleInstructions,
  resetInstructionState,
  restoreInstructionState,
  type InstructionSnapshot,
  type InstructionStateData,
} from "../../src/instructions/state.js";
import { visibleInstructionSourceIds } from "../../src/instructions/visibility.js";
import {
  createPersistedStateEntry,
  readPersistedState,
  STACKED_CONTEXT_CUSTOM_TYPE,
} from "../../src/shared/persistence.js";

interface InstructionFixture {
  readonly root: string;
  readonly repo: string;
  readonly cwd: string;
  readonly target: string;
}

const temporaryRoots: string[] = [];

async function createFixture(): Promise<InstructionFixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-instructions-"));
  temporaryRoots.push(root);
  const repository = path.join(root, "repo");
  await mkdir(path.join(repository, ".git"), { recursive: true });
  await mkdir(path.join(repository, "A", "B", "C", "D", "E"), { recursive: true });
  await mkdir(path.join(repository, "A", "B", "C", "X"), { recursive: true });
  await writeFile(path.join(repository, "A", "B", "C", "D", "E", "F.py"), "print('f')\n");
  await writeFile(path.join(repository, "A", "B", "C", "X", "Y.py"), "print('y')\n");
  await writeFile(path.join(repository, "A", "B", "notes.txt"), "notes\n");
  await writeFile(path.join(repository, "A", "outside.txt"), "outside\n");
  const repo = await realpath(repository);
  const cwd = path.join(repo, "A", "B");
  return { root, repo, cwd, target: path.join(cwd, "C", "D", "E", "F.py") };
}

function fixturePath(fixture: InstructionFixture, ...segments: string[]): string {
  return path.join(fixture.cwd, ...segments);
}

function relativeDirectories(
  fixture: InstructionFixture,
  chain: { directory: string }[],
): string[] {
  return chain.map((candidate) => path.relative(fixture.cwd, candidate.directory) || ".");
}

function fileSystemError(code: string): NodeJS.ErrnoException {
  const error = new Error(`simulated ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}

function countingFileSystem(counter: { reads: number }): InstructionFileSystem {
  return {
    stat: (target) => stat(target),
    readFile: async (target) => {
      counter.reads += 1;
      return readFile(target, "utf8");
    },
  };
}

type ContextMessage = Parameters<typeof visibleInstructionSourceIds>[0][number];

function readResultMessage(toolCallId: string, content: ContextMessage["content"]): ContextMessage {
  return { role: "toolResult", toolName: "read", toolCallId, content };
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("instruction discovery", () => {
  it("selects the documented fallback file in each directory in cwd-to-target order", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");
    await writeFile(fixturePath(fixture, "C", "CLAUDE.md"), "c-claude\n");
    await writeFile(fixturePath(fixture, "C", "AGENTS.override.md"), "c-override\n");
    await writeFile(fixturePath(fixture, "C", "D", "AGENTS.md"), "d-agents\n");
    await writeFile(fixturePath(fixture, "C", "D", "CLAUDE.md"), "d-claude\n");
    await writeFile(fixturePath(fixture, "C", "D", "E", "CLAUDE.md"), "e-claude\n");

    const chain = await discoverInstructionChain(fixture.target, fixture.cwd);

    assert.deepEqual(
      chain.map((candidate) => path.basename(candidate.selectedPath)),
      ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"],
    );
    assert.deepEqual(relativeDirectories(fixture, chain), [
      "C",
      path.join("C", "D"),
      path.join("C", "D", "E"),
    ]);
    assert.deepEqual(
      chain.map((candidate) => candidate.scope),
      [path.join("C", "**"), path.join("C", "D", "**"), path.join("C", "D", "E", "**")],
    );
    assert.deepEqual(
      chain.map((candidate) => candidate.native),
      [false, false, false],
    );
  });

  it("keeps the cwd instruction file native and never walks above cwd", async () => {
    const fixture = await createFixture();
    await writeFile(path.join(fixture.repo, "A", "AGENTS.md"), "ancestor-a\n");
    await writeFile(fixturePath(fixture, "AGENTS.md"), "native-b\n");
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");

    const chain = await discoverInstructionChain(fixture.target, fixture.cwd);

    assert.deepEqual(relativeDirectories(fixture, chain), [".", "C"]);
    assert.deepEqual(
      chain.map((candidate) => candidate.native),
      [true, false],
    );
    assert.ok(
      chain.every(
        (candidate) => candidate.selectedPath !== path.join(fixture.repo, "A", "AGENTS.md"),
      ),
    );
  });

  it("does not treat the read file as an instruction directory", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "D", "E", "AGENTS.md"), "e-agents\n");

    const chain = await discoverInstructionChain(fixture.target, fixture.cwd);

    assert.deepEqual(relativeDirectories(fixture, chain), [path.join("C", "D", "E")]);
    assert.ok(chain.every((candidate) => candidate.selectedPath !== fixture.target));
  });

  it("excludes the directly read instruction file from its own chain", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");
    await writeFile(fixturePath(fixture, "C", "D", "AGENTS.md"), "d-agents\n");
    await writeFile(fixturePath(fixture, "C", "D", "E", "AGENTS.md"), "e-agents\n");

    const chain = await discoverInstructionChain(
      fixturePath(fixture, "C", "D", "E", "AGENTS.md"),
      fixture.cwd,
    );

    assert.deepEqual(relativeDirectories(fixture, chain), ["C", path.join("C", "D")]);
  });

  it("excludes instructions from sibling branches", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer-c\n");
    await writeFile(fixturePath(fixture, "C", "X", "AGENTS.md"), "sibling-x\n");

    const chain = await discoverInstructionChain(fixture.target, fixture.cwd);
    const state = createInstructionState();
    const plan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config: createDefaultConfig(),
      state,
    });

    assert.deepEqual(relativeDirectories(fixture, chain), ["C"]);
    assert.doesNotMatch(plan.text, /sibling-x/);
    assert.match(plan.text, /outer-c/);
  });

  it("returns no candidates for reads outside cwd or directly inside cwd", async () => {
    const fixture = await createFixture();

    assert.deepEqual(
      await discoverInstructionChain(path.join(fixture.repo, "A", "outside.txt"), fixture.cwd),
      [],
    );
    assert.deepEqual(
      await discoverInstructionChain(fixturePath(fixture, "notes.txt"), fixture.cwd),
      [],
    );
  });

  it("keeps an unreadable candidate selected instead of falling back to the next filename", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");
    const overridePath = fixturePath(fixture, "C", "AGENTS.override.md");
    const probe: InstructionStatPort = {
      stat: async (target) => {
        if (target === overridePath) {
          throw fileSystemError("EACCES");
        }
        return stat(target);
      },
    };

    const chain = await discoverInstructionChain(fixture.target, fixture.cwd, probe);

    assert.deepEqual(
      chain.map((candidate) => path.basename(candidate.selectedPath)),
      ["AGENTS.override.md"],
    );
  });

  it("falls back only when the candidate path is absent", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");
    const overridePath = fixturePath(fixture, "C", "AGENTS.override.md");

    for (const code of ["ENOENT", "ENOTDIR"]) {
      const probe: InstructionStatPort = {
        stat: async (target) => {
          if (target === overridePath) {
            throw fileSystemError(code);
          }
          return stat(target);
        },
      };
      const chain = await discoverInstructionChain(fixture.target, fixture.cwd, probe);

      assert.deepEqual(
        chain.map((candidate) => path.basename(candidate.selectedPath)),
        ["AGENTS.md"],
      );
    }
  });

  it("rejects the atomic addition when the selected candidate cannot be read", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "c-agents\n");
    const overridePath = fixturePath(fixture, "C", "AGENTS.override.md");
    const counter = { reads: 0 };
    const fileSystem: InstructionFileSystem = {
      stat: async (target) => {
        if (target === overridePath) {
          throw fileSystemError("EACCES");
        }
        return stat(target);
      },
      readFile: async (target) => {
        counter.reads += 1;
        return readFile(target, "utf8");
      },
    };

    const plan = await prepareInstructionAddition(
      {
        targetPath: fixture.target,
        cwd: fixture.cwd,
        config: createDefaultConfig(),
        state: createInstructionState(),
      },
      fileSystem,
    );

    assert.equal(plan.accepted, false);
    assert.equal(plan.text, "");
    assert.equal(counter.reads, 0);
    assert.ok(
      plan.diagnostics.some((diagnostic) => diagnostic.code === "instruction-source-unreadable"),
    );
  });

  it("describes scopes without semantic priority statements", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer-c\n");
    await writeFile(fixturePath(fixture, "C", "D", "E", "AGENTS.md"), "inner-e\n");

    const plan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config: createDefaultConfig(),
      state: createInstructionState(),
    });

    assert.ok(plan.accepted);
    assert.equal(plan.snapshots.length, 2);
    assert.match(plan.text, /Scope: /);
    assert.match(plan.text, /Content-SHA256: [0-9a-f]{64}/);
    assert.doesNotMatch(plan.text, /priority|precedence|supersed/i);
  });
});

describe("instruction visibility and lifecycle", () => {
  it("does not repeat a visible source and reuses the cached snapshot after pruning", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content\n");
    await writeFile(fixturePath(fixture, "C", "D", "AGENTS.md"), "middle D content\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counter = { reads: 0 };
    const fileSystem = countingFileSystem(counter);

    const firstPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );
    assert.ok(firstPlan.accepted);
    assert.equal(firstPlan.snapshots.length, 2);
    assert.equal(counter.reads, 2);
    applyInstructionPlan(state, firstPlan);
    const firstHashes = firstPlan.snapshots.map((snapshot) => snapshot.contentSha256);

    const secondPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );
    assert.equal(secondPlan.accepted, true);
    assert.deepEqual(secondPlan.snapshots, []);
    assert.equal(secondPlan.text, "");
    assert.equal(counter.reads, 2);

    reconcileVisibleInstructions(state, new Set());
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "rewritten outer C\n");
    const thirdPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );

    assert.ok(thirdPlan.accepted);
    assert.deepEqual(
      thirdPlan.snapshots.map((snapshot) => snapshot.contentSha256),
      firstHashes,
    );
    assert.equal(counter.reads, 2);
    assert.match(thirdPlan.text, /outer C content/);
    assert.doesNotMatch(thirdPlan.text, /rewritten/);
  });

  it("recognizes appended instruction blocks in visible read results", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer-c\n");
    const state = createInstructionState();
    const plan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config: createDefaultConfig(),
      state,
    });
    applyInstructionPlan(state, plan);
    const blocks = plan.snapshots.map((snapshot) => ({
      type: "text" as const,
      text: formatInstructionBlock(snapshot),
    }));
    const expected = plan.snapshots.map((snapshot) => snapshot.sourceId);

    assert.deepEqual(
      [...visibleInstructionSourceIds([readResultMessage("call-1", blocks)], state)].sort(),
      [...expected].sort(),
    );
    assert.deepEqual(
      [...visibleInstructionSourceIds([{ role: "user", content: "hello" }], state)],
      [],
    );
  });

  it("treats a direct instruction read as a visible representation", () => {
    const state = createInstructionState();
    const sourcePath = path.join(path.sep, "workspace", "AGENTS.md");
    const sourceId = instructionSourceId(sourcePath);

    recordDirectInstructionRead(state, "call-1", sourceId);

    assert.equal(state.visibleSourceIds.has(sourceId), true);
    assert.deepEqual(
      [
        ...visibleInstructionSourceIds(
          [readResultMessage("call-1", [{ type: "text", text: "AGENTS body" }])],
          state,
        ),
      ],
      [sourceId],
    );
    assert.deepEqual(
      [...visibleInstructionSourceIds([{ role: "user", content: "hello" }], state)],
      [],
    );
  });

  it("does not let a visible block from another content snapshot suppress the required source", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content\n");
    const state = createInstructionState();
    const plan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config: createDefaultConfig(),
      state,
    });
    applyInstructionPlan(state, plan);
    const snapshot = plan.snapshots[0];
    assert.ok(snapshot);
    const foreignBlock = {
      type: "text" as const,
      text: formatInstructionBlock({ ...snapshot, contentSha256: "b".repeat(64) }),
    };
    const currentBlock = { type: "text" as const, text: formatInstructionBlock(snapshot) };

    assert.deepEqual(
      [...visibleInstructionSourceIds([readResultMessage("call-1", [foreignBlock])], state)],
      [],
    );
    assert.deepEqual(
      [...visibleInstructionSourceIds([readResultMessage("call-2", [currentBlock])], state)],
      [snapshot.sourceId],
    );
  });

  it("does not let a block from an older generation suppress the refreshed snapshot", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content v1\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counter = { reads: 0 };
    const fileSystem = countingFileSystem(counter);

    const firstPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );
    applyInstructionPlan(state, firstPlan);
    const staleBlocks = firstPlan.snapshots.map((snapshot) => ({
      type: "text" as const,
      text: formatInstructionBlock(snapshot),
    }));
    reconcileVisibleInstructions(
      state,
      visibleInstructionSourceIds([readResultMessage("call-1", staleBlocks)], state),
    );
    assert.equal(state.visibleSourceIds.size, 1);

    resetInstructionState(state);
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content v2\n");
    const refreshedPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );
    applyInstructionPlan(state, refreshedPlan);
    const refreshedSnapshot = refreshedPlan.snapshots[0];
    assert.ok(refreshedSnapshot);

    reconcileVisibleInstructions(
      state,
      visibleInstructionSourceIds([readResultMessage("call-1", staleBlocks)], state),
    );
    assert.equal(state.visibleSourceIds.size, 0);

    const recoveryPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      fileSystem,
    );

    assert.ok(recoveryPlan.accepted);
    assert.equal(recoveryPlan.snapshots[0]?.contentSha256, refreshedSnapshot.contentSha256);
    assert.match(recoveryPlan.text, /outer C content v2/);
    assert.equal(counter.reads, 2);
  });

  it("clears known and visible state on compact or reload and reads current content afterwards", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content\n");
    await writeFile(fixturePath(fixture, "C", "D", "AGENTS.md"), "middle D content\n");
    const state = createInstructionState();
    const config = createDefaultConfig();
    const counter = { reads: 0 };

    const firstPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      countingFileSystem(counter),
    );
    applyInstructionPlan(state, firstPlan);
    const firstSnapshot = firstPlan.snapshots[0];
    assert.ok(firstSnapshot);
    assert.equal(counter.reads, 2);

    resetInstructionState(state);

    assert.equal(state.generation, 1);
    assert.equal(state.known.size, 0);
    assert.equal(state.visibleSourceIds.size, 0);

    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "rewritten outer C\n");
    const nextPlan = await prepareInstructionAddition(
      { targetPath: fixture.target, cwd: fixture.cwd, config, state },
      countingFileSystem(counter),
    );
    const nextSnapshot = nextPlan.snapshots[0];
    assert.ok(nextSnapshot);

    assert.equal(counter.reads, 4);
    assert.notEqual(nextSnapshot.contentSha256, firstSnapshot.contentSha256);
    assert.match(nextPlan.text, /rewritten outer C/);
  });

  it("restores branch-local snapshots and visible bookkeeping from persisted entries", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer-c\n");
    const state = createInstructionState();
    const plan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config: createDefaultConfig(),
      state,
    });
    applyInstructionPlan(state, plan);
    recordDirectInstructionRead(
      state,
      "call-9",
      instructionSourceId(fixturePath(fixture, "C", "D", "AGENTS.md")),
    );

    const entries = [
      { type: "message" },
      {
        type: "custom",
        customType: STACKED_CONTEXT_CUSTOM_TYPE,
        data: createPersistedStateEntry(
          "instructions",
          state.generation,
          instructionStateData(state, plan.snapshots),
        ),
      },
      { type: "custom", customType: "another-extension", data: { version: 1 } },
    ];
    const restored = createInstructionState();
    restoreInstructionState(restored, readPersistedState(entries, "instructions"));

    assert.equal(restored.generation, state.generation);
    assert.deepEqual([...restored.known.keys()], [...state.known.keys()]);
    assert.deepEqual([...restored.visibleSourceIds].sort(), [...state.visibleSourceIds].sort());
    assert.deepEqual(
      [...visibleInstructionSourceIds([readResultMessage("call-9", [])], restored)],
      [instructionSourceId(fixturePath(fixture, "C", "D", "AGENTS.md"))],
    );
  });

  it("ignores malformed persisted instruction data without throwing", () => {
    const sourcePath = path.join(path.sep, "workspace", "AGENTS.md");
    const valid: InstructionSnapshot = {
      sourceId: instructionSourceId(sourcePath),
      sourcePath,
      scope: "**",
      content: "body\n",
      contentSha256: hashInstructionContent("body\n"),
      byteLength: 5,
      revision: 1,
    };
    const entries = [
      {
        type: "custom",
        customType: STACKED_CONTEXT_CUSTOM_TYPE,
        data: createPersistedStateEntry("instructions", 0, null),
      },
      {
        type: "custom",
        customType: STACKED_CONTEXT_CUSTOM_TYPE,
        data: createPersistedStateEntry("instructions", 1, { visible: [valid.sourceId] }),
      },
      {
        type: "custom",
        customType: STACKED_CONTEXT_CUSTOM_TYPE,
        data: createPersistedStateEntry("instructions", 2, {
          snapshots: [valid, null, 7, { sourceId: "half-written" }],
          visible: "everything",
          directReads: [["only-one"], ["call-2", 9], ["call-3", valid.sourceId]],
        }),
      },
    ];
    const state = createInstructionState();

    restoreInstructionState(state, readPersistedState(entries, "instructions"));

    assert.equal(state.generation, 2);
    assert.deepEqual([...state.known.keys()], [valid.sourceId]);
    assert.deepEqual([...state.visibleSourceIds], []);
    assert.deepEqual(instructionDirectReadEntries(state), [["call-3", valid.sourceId]]);
  });

  it("keeps the generation boundary of a malformed reset entry", () => {
    const sourcePath = path.join(path.sep, "workspace", "AGENTS.md");
    const snapshot: InstructionSnapshot = {
      sourceId: instructionSourceId(sourcePath),
      sourcePath,
      scope: "**",
      content: "stale\n",
      contentSha256: hashInstructionContent("stale\n"),
      byteLength: 6,
      revision: 1,
    };
    const state = createInstructionState();

    restoreInstructionState(state, [
      createPersistedStateEntry("instructions", 0, {
        snapshots: [snapshot],
        visible: [snapshot.sourceId],
        directReads: [["call-1", snapshot.sourceId]],
      }),
      createPersistedStateEntry("instructions", 1, {} as unknown as InstructionStateData, true),
    ]);

    assert.equal(state.generation, 1);
    assert.equal(state.known.size, 0);
    assert.equal(state.visibleSourceIds.size, 0);
    assert.deepEqual(instructionDirectReadEntries(state), []);
  });

  it("lets a reset entry clear the same-generation snapshots it replaced", () => {
    const sourcePath = path.join(path.sep, "workspace", "AGENTS.md");
    const snapshot: InstructionSnapshot = {
      sourceId: instructionSourceId(sourcePath),
      sourcePath,
      scope: "**",
      content: "stale\n",
      contentSha256: hashInstructionContent("stale\n"),
      byteLength: 6,
      revision: 1,
    };
    const state = createInstructionState();

    restoreInstructionState(state, [
      createPersistedStateEntry("instructions", 1, {
        snapshots: [snapshot],
        visible: [snapshot.sourceId],
        directReads: [],
      }),
      createPersistedStateEntry(
        "instructions",
        1,
        { snapshots: [], visible: [], directReads: [] },
        true,
      ),
    ]);

    assert.equal(state.generation, 1);
    assert.equal(state.known.size, 0);
    assert.equal(state.visibleSourceIds.size, 0);
  });

  it("drops restored snapshots that a newer generation reset superseded", () => {
    const snapshot: InstructionSnapshot = {
      sourceId: instructionSourceId(path.join(path.sep, "workspace", "AGENTS.md")),
      sourcePath: path.join(path.sep, "workspace", "AGENTS.md"),
      scope: "**",
      content: "stale\n",
      contentSha256: "a".repeat(64),
      byteLength: 6,
      revision: 1,
    };
    const state = createInstructionState();

    restoreInstructionState(state, [
      createPersistedStateEntry("instructions", 0, {
        snapshots: [snapshot],
        visible: [snapshot.sourceId],
        directReads: [],
      }),
      createPersistedStateEntry(
        "instructions",
        1,
        { snapshots: [], visible: [], directReads: [] },
        true,
      ),
    ]);

    assert.equal(state.generation, 1);
    assert.equal(state.known.size, 0);
    assert.equal(state.visibleSourceIds.size, 0);
  });

  it("records a snapshot once per source and bumps its revision on rediscovery", async () => {
    const fixture = await createFixture();
    await writeFile(fixturePath(fixture, "C", "AGENTS.md"), "outer C content\n");
    const state = createInstructionState();
    const config = createDefaultConfig();

    const firstPlan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config,
      state,
    });
    applyInstructionPlan(state, firstPlan);
    resetInstructionState(state);
    const secondPlan = await prepareInstructionAddition({
      targetPath: fixture.target,
      cwd: fixture.cwd,
      config,
      state,
    });
    applyInstructionPlan(state, secondPlan);

    assert.equal(firstPlan.snapshots.length, 1);
    assert.equal(secondPlan.snapshots.length, 1);
    assert.equal(firstPlan.snapshots[0]?.revision, 1);
    assert.equal(secondPlan.snapshots[0]?.revision, 2);
    assert.equal(state.known.size, 1);
    recordInstructionSnapshots(state, secondPlan.snapshots);
    assert.equal(state.known.size, 1);
  });
});
