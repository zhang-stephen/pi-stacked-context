import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import type { InstructionCandidate } from "../../src/instructions/discover.js";
import { applyInstructionPlan, planInstructionAddition } from "../../src/instructions/inject.js";
import {
  createInstructionState,
  instructionSourceId,
  markInstructionSourceVisible,
  recordInstructionSnapshots,
  reconcileVisibleInstructions,
  type InstructionSnapshot,
  type InstructionState,
} from "../../src/instructions/state.js";
import type { EffectiveConfig } from "../../src/shared/types.js";

let sequence = 0;

function candidateIn(name: string): InstructionCandidate {
  const directory = path.join(path.sep, "workspace", name);
  return {
    directory,
    selectedPath: path.join(directory, "AGENTS.md"),
    scope: path.join(name, "**"),
    native: false,
  };
}

function snapshotFor(candidate: InstructionCandidate, byteLength: number): InstructionSnapshot {
  sequence += 1;
  return {
    sourceId: instructionSourceId(candidate.selectedPath),
    sourcePath: candidate.selectedPath,
    scope: candidate.scope,
    content: "a".repeat(byteLength),
    contentSha256: String(sequence).padStart(64, "0"),
    byteLength,
    revision: 1,
  };
}

function configWith(instructions: Partial<EffectiveConfig["instructions"]>): EffectiveConfig {
  const base = createDefaultConfig();
  return { ...base, instructions: { ...base.instructions, ...instructions } };
}

function accept(
  candidate: InstructionCandidate,
  snapshot: InstructionSnapshot,
  state: InstructionState = createInstructionState(),
  config: EffectiveConfig = createDefaultConfig(),
) {
  return planInstructionAddition([candidate], [snapshot], state, config);
}

describe("instruction byte budgets", () => {
  it("accepts exactly 32768 bytes and rejects 32769 bytes for one file", () => {
    const atCandidate = candidateIn("a");
    const overCandidate = candidateIn("b");
    const atLimit = accept(atCandidate, snapshotFor(atCandidate, 32768));
    const overLimit = accept(overCandidate, snapshotFor(overCandidate, 32769));

    assert.equal(atLimit.accepted, true);
    assert.equal(atLimit.addedBytes, 32768);
    assert.equal(overLimit.accepted, false);
    assert.deepEqual(overLimit.snapshots, []);
    assert.equal(overLimit.text, "");
    assert.equal(overLimit.addedBytes, 0);
  });

  it("accepts exactly 65536 bytes and rejects 65537 bytes for one addition", () => {
    const config = configWith({ maxFileBytes: 1048576, maxInjectionBytes: 65536 });
    const outer = candidateIn("c");
    const inner = candidateIn("d");
    const atLimit = planInstructionAddition(
      [outer, inner],
      [snapshotFor(outer, 32768), snapshotFor(inner, 32768)],
      createInstructionState(),
      config,
    );
    const overLimit = planInstructionAddition(
      [outer, inner],
      [snapshotFor(outer, 32768), snapshotFor(inner, 32769)],
      createInstructionState(),
      config,
    );

    assert.equal(atLimit.accepted, true);
    assert.equal(atLimit.addedBytes, 65536);
    assert.equal(overLimit.accepted, false);
    assert.deepEqual(overLimit.snapshots, []);
    assert.equal(overLimit.addedBytes, 0);
  });

  it("accepts exactly 65536 visible bytes and rejects 65537 visible bytes", () => {
    const config = configWith({ maxFileBytes: 1048576 });
    const state = createInstructionState();
    const visibleCandidate = candidateIn("e");
    const visible = snapshotFor(visibleCandidate, 32768);
    recordInstructionSnapshots(state, [visible]);
    markInstructionSourceVisible(state, visible.sourceId);
    const additionCandidate = candidateIn("f");
    const atLimit = planInstructionAddition(
      [additionCandidate],
      [snapshotFor(additionCandidate, 32768)],
      state,
      config,
    );
    const overCandidate = candidateIn("g");
    const overLimit = planInstructionAddition(
      [overCandidate],
      [snapshotFor(overCandidate, 32769)],
      state,
      config,
    );

    assert.equal(atLimit.accepted, true);
    assert.equal(overLimit.accepted, false);
    assert.equal(overLimit.addedBytes, 0);
  });

  it("rejects an oversized ancestor chain without a partial block and reports the source, limit, and actual bytes", () => {
    const config = createDefaultConfig();
    const outer = candidateIn("i");
    const inner = candidateIn(path.join("i", "j"));
    const small = snapshotFor(outer, 120);
    const oversized = snapshotFor(inner, 32769);

    const plan = planInstructionAddition(
      [outer, inner],
      [small, oversized],
      createInstructionState(),
      config,
    );

    assert.equal(plan.accepted, false);
    assert.deepEqual(plan.snapshots, []);
    assert.equal(plan.text, "");
    const diagnostic = plan.diagnostics.find(
      (entry) => entry.code === "instruction-file-too-large",
    );
    assert.ok(diagnostic);
    assert.equal(diagnostic.level, "error");
    assert.match(diagnostic.message, /32769/);
    assert.match(diagnostic.message, /32768/);
    assert.equal(diagnostic.sourcePath, oversized.sourcePath);
  });

  it("stops counting pruned bytes toward the visible total while keeping known snapshots", () => {
    const config = configWith({ maxFileBytes: 1048576, maxVisibleBytes: 32768 });
    const state = createInstructionState();
    const prunedCandidate = candidateIn("j");
    const nextCandidate = candidateIn("k");
    const prunedSnapshot = snapshotFor(prunedCandidate, 32768);
    const first = planInstructionAddition([prunedCandidate], [prunedSnapshot], state, config);
    assert.equal(first.accepted, true);
    recordInstructionSnapshots(state, first.snapshots);
    markInstructionSourceVisible(state, prunedSnapshot.sourceId);

    const whileVisible = planInstructionAddition(
      [nextCandidate],
      [snapshotFor(nextCandidate, 32768)],
      state,
      config,
    );
    assert.equal(whileVisible.accepted, false);

    reconcileVisibleInstructions(state, new Set());
    const afterPrune = planInstructionAddition(
      [nextCandidate],
      [snapshotFor(nextCandidate, 32768)],
      state,
      config,
    );

    assert.equal(afterPrune.accepted, true);
    applyInstructionPlan(state, afterPrune);
    assert.equal(state.known.size, 2);
    assert.equal(state.known.get(prunedSnapshot.sourceId)?.content, prunedSnapshot.content);
    assert.equal(state.visibleSourceIds.size, 1);
  });

  it("excludes a native candidate from the addition", () => {
    const nativeCandidate: InstructionCandidate = {
      directory: path.join(path.sep, "workspace"),
      selectedPath: path.join(path.sep, "workspace", "AGENTS.md"),
      scope: "**",
      native: true,
    };
    const plan = planInstructionAddition(
      [nativeCandidate],
      [snapshotFor(nativeCandidate, 10)],
      createInstructionState(),
      createDefaultConfig(),
    );

    assert.equal(plan.accepted, true);
    assert.deepEqual(plan.snapshots, []);
    assert.equal(plan.text, "");
  });
});
