import { readFile, stat } from "node:fs/promises";
import { createDiagnostic, nativeErrorCode } from "../shared/diagnostics.js";
import type { Diagnostic, EffectiveConfig } from "../shared/types.js";
import {
  type InstructionCandidate,
  discoverInstructionChain,
  type InstructionStatPort,
} from "./discover.js";
import {
  hashInstructionContent,
  instructionSourceId,
  type InstructionSnapshot,
  type InstructionState,
  nextInstructionRevision,
  recordInstructionSnapshots,
} from "./state.js";

export const INSTRUCTION_BLOCK_HEADER = "Loaded subdirectory context from ";
export const INSTRUCTION_SCOPE_LABEL = "Scope: ";
export const INSTRUCTION_HASH_LABEL = "Content-SHA256: ";

export interface InstructionAdditionPlan {
  accepted: boolean;
  snapshots: InstructionSnapshot[];
  text: string;
  addedBytes: number;
  diagnostics: Diagnostic[];
}

/** Read-result text for one snapshot, in the documented block format. */
export function formatInstructionBlock(snapshot: InstructionSnapshot): string {
  return [
    `${INSTRUCTION_BLOCK_HEADER}${snapshot.sourcePath}`,
    `${INSTRUCTION_SCOPE_LABEL}${snapshot.scope}`,
    `${INSTRUCTION_HASH_LABEL}${snapshot.contentSha256}`,
    "",
    snapshot.content,
  ].join("\n");
}

/**
 * Decides the complete chain for one read result. Native sources, currently
 * visible sources, and known cached sources are resolved first, then every
 * budget is validated for the whole addition: a chain is accepted or rejected
 * as one unit and is never truncated.
 *
 * Budgets are measured in instruction content bytes. The three header lines
 * that frame a block carry a path, soft scope, and content hash, so they are
 * diagnostics rather than instruction content.
 */
export function planInstructionAddition(
  candidates: readonly InstructionCandidate[],
  snapshots: readonly InstructionSnapshot[],
  state: InstructionState,
  config: EffectiveConfig,
): InstructionAdditionPlan {
  const diagnostics: Diagnostic[] = [];
  const available = new Map<string, InstructionSnapshot>();
  for (const snapshot of state.known.values()) {
    available.set(snapshot.sourceId, snapshot);
  }
  for (const snapshot of snapshots) {
    if (!available.has(snapshot.sourceId)) {
      available.set(snapshot.sourceId, snapshot);
    }
  }

  const required: InstructionSnapshot[] = [];
  const unavailable: InstructionCandidate[] = [];
  const reinjected: InstructionSnapshot[] = [];
  for (const candidate of candidates) {
    if (candidate.native) {
      diagnostics.push(
        createDiagnostic(
          "info",
          "instruction-native-source",
          `${candidate.directory} belongs to the Pi-native instruction range, so ${candidate.selectedPath} is not added by the extension.`,
          { sourcePath: candidate.selectedPath },
        ),
      );
      continue;
    }
    const sourceId = instructionSourceId(candidate.selectedPath);
    if (state.visibleSourceIds.has(sourceId)) {
      continue;
    }
    const snapshot = available.get(sourceId);
    if (snapshot === undefined) {
      unavailable.push(candidate);
      continue;
    }
    if (snapshot.byteLength > config.instructions.maxFileBytes) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "instruction-file-too-large",
          `Instruction source ${snapshot.sourcePath} is ${snapshot.byteLength} bytes, which exceeds the ${config.instructions.maxFileBytes} byte single-file limit; the instruction addition for this read was rejected.`,
          { sourcePath: snapshot.sourcePath, field: "instructions.maxFileBytes" },
        ),
      );
      return rejectedAddition(diagnostics);
    }
    if (state.known.has(sourceId)) {
      reinjected.push(snapshot);
    }
    required.push(snapshot);
  }

  if (unavailable.length > 0) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "instruction-source-unavailable",
        `The instruction addition for this read was rejected because ${unavailable
          .map((candidate) => candidate.selectedPath)
          .join(", ")} could not be read.`,
        { sourcePath: unavailable[0]?.selectedPath },
      ),
    );
    return rejectedAddition(diagnostics);
  }

  if (required.length === 0) {
    return { accepted: true, snapshots: [], text: "", addedBytes: 0, diagnostics };
  }

  const addedBytes = required.reduce((total, snapshot) => total + snapshot.byteLength, 0);
  if (addedBytes > config.instructions.maxInjectionBytes) {
    diagnostics.push(
      createDiagnostic(
        "error",
        "instruction-addition-too-large",
        `The instruction addition for this read is ${addedBytes} bytes, which exceeds the ${config.instructions.maxInjectionBytes} byte per-read limit; no instruction source was added.`,
        { field: "instructions.maxInjectionBytes" },
      ),
    );
    return rejectedAddition(diagnostics);
  }

  const visibleBytes = [...state.visibleSourceIds].reduce(
    (total, sourceId) => total + (state.known.get(sourceId)?.byteLength ?? 0),
    0,
  );
  if (visibleBytes + addedBytes > config.instructions.maxVisibleBytes) {
    diagnostics.push(
      createDiagnostic(
        "error",
        "instruction-visible-budget-exceeded",
        `Model-visible instruction content would reach ${visibleBytes + addedBytes} bytes, which exceeds the ${config.instructions.maxVisibleBytes} byte visible limit; no instruction source was added.`,
        { field: "instructions.maxVisibleBytes" },
      ),
    );
    return rejectedAddition(diagnostics);
  }

  diagnostics.push(
    createDiagnostic(
      "info",
      "instruction-addition",
      `Added ${required.length} instruction source(s) in cwd-to-target order at generation ${state.generation}: ${required
        .map((snapshot) => `${snapshot.sourcePath} ${snapshot.contentSha256.slice(0, 12)}`)
        .join(", ")}.`,
    ),
  );
  if (reinjected.length > 0) {
    diagnostics.push(
      createDiagnostic(
        "info",
        "instruction-reinjection",
        `Re-added cached instruction source(s) that are no longer model-visible: ${reinjected
          .map((snapshot) => snapshot.sourcePath)
          .join(", ")}.`,
        { sourcePath: reinjected[0]?.sourcePath },
      ),
    );
  }

  return {
    accepted: true,
    snapshots: required,
    text: required.map(formatInstructionBlock).join("\n\n"),
    addedBytes,
    diagnostics,
  };
}

/** Applies an accepted plan to cached and visible state. */
export function applyInstructionPlan(state: InstructionState, plan: InstructionAdditionPlan): void {
  if (!plan.accepted || plan.snapshots.length === 0) {
    return;
  }
  recordInstructionSnapshots(state, plan.snapshots);
  for (const snapshot of plan.snapshots) {
    state.visibleSourceIds.add(snapshot.sourceId);
  }
}

/**
 * Filesystem port for discovery and snapshot reads. Production callers use the
 * platform defaults; tests inject failures and count reads to prove ordinary
 * reads never refresh a snapshot.
 */
export interface InstructionFileSystem extends InstructionStatPort {
  stat(target: string): Promise<{ isFile(): boolean; size: number }>;
  readFile(target: string): Promise<string>;
}

export interface InstructionReadInput {
  readonly targetPath: string;
  readonly cwd: string;
  readonly config: EffectiveConfig;
  readonly state: InstructionState;
}

const defaultFileSystem: InstructionFileSystem = {
  stat: (target) => stat(target),
  readFile: (target) => readFile(target, "utf8"),
};

/**
 * Reads only the snapshots that are neither known nor visible, then plans the
 * complete addition. Known snapshots are reused even when the source changed.
 */
export async function prepareInstructionAddition(
  input: InstructionReadInput,
  fileSystem: InstructionFileSystem = defaultFileSystem,
): Promise<InstructionAdditionPlan> {
  const candidates = await discoverInstructionChain(input.targetPath, input.cwd, fileSystem);
  const missing = candidates.filter((candidate) => {
    if (candidate.native) {
      return false;
    }
    const sourceId = instructionSourceId(candidate.selectedPath);
    return !input.state.visibleSourceIds.has(sourceId) && !input.state.known.has(sourceId);
  });

  const diagnostics: Diagnostic[] = [];
  const snapshots: InstructionSnapshot[] = [];
  for (const candidate of missing) {
    const snapshot = await readCandidateSnapshot(candidate, input, fileSystem, diagnostics);
    if (snapshot !== null) {
      snapshots.push(snapshot);
    }
  }

  const plan = planInstructionAddition(candidates, snapshots, input.state, input.config);
  return { ...plan, diagnostics: [...diagnostics, ...plan.diagnostics] };
}

async function readCandidateSnapshot(
  candidate: InstructionCandidate,
  input: InstructionReadInput,
  fileSystem: InstructionFileSystem,
  diagnostics: Diagnostic[],
): Promise<InstructionSnapshot | null> {
  const sourceId = instructionSourceId(candidate.selectedPath);
  const revision = nextInstructionRevision(input.state, sourceId);
  try {
    const stats = await fileSystem.stat(candidate.selectedPath);
    if (!stats.isFile()) {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "instruction-source-unavailable",
          `Instruction source ${candidate.selectedPath} is not a regular file, so the instruction addition for this read was rejected.`,
          { sourcePath: candidate.selectedPath },
        ),
      );
      return null;
    }
    if (stats.size > input.config.instructions.maxFileBytes) {
      // The size alone exceeds a file budget, so the plan rejects this source
      // with the actual byte count and no content is ever read or injected.
      return {
        sourceId,
        sourcePath: candidate.selectedPath,
        scope: candidate.scope,
        content: "",
        contentSha256: "",
        byteLength: stats.size,
        revision,
      };
    }
    const content = await fileSystem.readFile(candidate.selectedPath);
    return {
      sourceId,
      sourcePath: candidate.selectedPath,
      scope: candidate.scope,
      content,
      contentSha256: hashInstructionContent(content),
      byteLength: Buffer.byteLength(content, "utf8"),
      revision,
    };
  } catch (error) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "instruction-source-unreadable",
        `Instruction source ${candidate.selectedPath} could not be read (${nativeErrorCode(error) ?? "unknown error"}), so the instruction addition for this read was rejected.`,
        { sourcePath: candidate.selectedPath },
      ),
    );
    return null;
  }
}

function rejectedAddition(diagnostics: Diagnostic[]): InstructionAdditionPlan {
  return { accepted: false, snapshots: [], text: "", addedBytes: 0, diagnostics };
}
