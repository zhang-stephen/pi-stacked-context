import { createHash } from "node:crypto";
import path from "node:path";
import { pathKey } from "../discovery/paths.js";
import type { PersistedStateEntry } from "../shared/persistence.js";

/** One cached instruction source. `revision` counts content captures per branch. */
export interface InstructionSnapshot {
  sourceId: string;
  sourcePath: string;
  scope: string;
  content: string;
  contentSha256: string;
  byteLength: number;
  revision: number;
}

/**
 * `known` caches source content until compaction or reload, `visibleSourceIds`
 * tracks sources whose content is currently model-visible, and `generation`
 * separates context lifetimes.
 */
export interface InstructionState {
  known: Map<string, InstructionSnapshot>;
  visibleSourceIds: Set<string>;
  generation: number;
}

/** The branch-local part of instruction state that is persisted. */
export interface InstructionStateData {
  snapshots: InstructionSnapshot[];
  visible: string[];
  directReads: [string, string][];
}

/**
 * Bookkeeping that is derived from the tool results rather than being prompt
 * content: revision counters per source and the tool-call IDs of instruction
 * files read directly. It lives beside the public state shape.
 */
interface InstructionBookkeeping {
  revisions: Map<string, number>;
  directReads: Map<string, string>;
}

const bookkeepingByState = new WeakMap<InstructionState, InstructionBookkeeping>();

function bookkeeping(state: InstructionState): InstructionBookkeeping {
  const existing = bookkeepingByState.get(state);
  if (existing !== undefined) {
    return existing;
  }
  const created: InstructionBookkeeping = { revisions: new Map(), directReads: new Map() };
  bookkeepingByState.set(state, created);
  return created;
}

export function createInstructionState(): InstructionState {
  return { known: new Map(), visibleSourceIds: new Set(), generation: 0 };
}

/** Content hash format shared by snapshots, instruction blocks, and persisted data. */
export const CONTENT_SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** Stable source identity for a canonical path, insensitive to Windows path case. */
export function instructionSourceId(sourcePath: string): string {
  return createHash("sha256")
    .update(pathKey(path.resolve(sourcePath)))
    .digest("hex");
}

export function hashInstructionContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function nextInstructionRevision(state: InstructionState, sourceId: string): number {
  return (bookkeeping(state).revisions.get(sourceId) ?? 0) + 1;
}

/** Caches accepted snapshots. Ordinary reads never overwrite a known source. */
export function recordInstructionSnapshots(
  state: InstructionState,
  snapshots: readonly InstructionSnapshot[],
): void {
  const local = bookkeeping(state);
  for (const snapshot of snapshots) {
    state.known.set(snapshot.sourceId, snapshot);
    local.revisions.set(
      snapshot.sourceId,
      Math.max(local.revisions.get(snapshot.sourceId) ?? 0, snapshot.revision),
    );
  }
}

export function markInstructionSourceVisible(state: InstructionState, sourceId: string): void {
  state.visibleSourceIds.add(sourceId);
}

/** A direct read of an instruction file is its own model-visible representation. */
export function recordDirectInstructionRead(
  state: InstructionState,
  toolCallId: string,
  sourceId: string,
): void {
  bookkeeping(state).directReads.set(toolCallId, sourceId);
  state.visibleSourceIds.add(sourceId);
}

export function instructionDirectReadEntries(state: InstructionState): [string, string][] {
  return [...bookkeeping(state).directReads.entries()];
}

/** Source IDs of direct instruction reads whose tool results are still visible. */
export function instructionDirectReadSourceIds(
  state: InstructionState,
  visibleToolCallIds: ReadonlySet<string>,
): string[] {
  const sourceIds: string[] = [];
  for (const [toolCallId, sourceId] of bookkeeping(state).directReads) {
    if (visibleToolCallIds.has(toolCallId)) {
      sourceIds.push(sourceId);
    }
  }
  return sourceIds;
}

/** Replaces the visible set with what the transcript actually still contains. */
export function reconcileVisibleInstructions(
  state: InstructionState,
  visibleSourceIds: ReadonlySet<string>,
): void {
  state.visibleSourceIds.clear();
  for (const sourceId of visibleSourceIds) {
    state.visibleSourceIds.add(sourceId);
  }
}

/**
 * Clears cached content and visible bookkeeping for a new context generation.
 * Revision counters survive so a refresh is distinguishable from first capture.
 */
export function resetInstructionState(state: InstructionState): void {
  state.generation += 1;
  state.known.clear();
  state.visibleSourceIds.clear();
  bookkeeping(state).directReads.clear();
}

/**
 * Replaces state with the selected branch's persisted entries. Only the newest
 * generation is restored; older generations are superseded. Each payload is
 * normalized first, so a hand-edited session entry with null, missing arrays,
 * or malformed entries is ignored instead of throwing or restoring junk. A
 * reset entry also clears what earlier same-generation entries added, so a
 * reload reset always wins over the snapshots it replaced.
 */
export function restoreInstructionState(
  state: InstructionState,
  entries: readonly PersistedStateEntry<InstructionStateData>[],
): void {
  const local = bookkeeping(state);
  local.revisions.clear();
  local.directReads.clear();
  state.known.clear();
  state.visibleSourceIds.clear();
  state.generation = 0;

  const restored = entries.map((entry) => ({
    entry,
    data: normalizeInstructionStateData(entry.data),
  }));

  for (const { entry, data } of restored) {
    state.generation = Math.max(state.generation, entry.generation);
    for (const snapshot of data.snapshots) {
      local.revisions.set(
        snapshot.sourceId,
        Math.max(local.revisions.get(snapshot.sourceId) ?? 0, snapshot.revision),
      );
    }
  }

  for (const { entry, data } of restored) {
    if (entry.generation !== state.generation) {
      continue;
    }
    if (entry.reset) {
      state.known.clear();
      local.directReads.clear();
    }
    for (const snapshot of data.snapshots) {
      state.known.set(snapshot.sourceId, snapshot);
    }
    state.visibleSourceIds.clear();
    for (const sourceId of data.visible) {
      state.visibleSourceIds.add(sourceId);
    }
    for (const [toolCallId, sourceId] of data.directReads) {
      local.directReads.set(toolCallId, sourceId);
    }
  }
}

/**
 * Reads one persisted payload defensively. Only well-formed snapshots, source
 * IDs, and direct-read pairs survive; a malformed field becomes empty rather
 * than aborting the restore.
 */
function normalizeInstructionStateData(value: unknown): InstructionStateData {
  if (typeof value !== "object" || value === null) {
    return { snapshots: [], visible: [], directReads: [] };
  }
  const candidate = value as { snapshots?: unknown; visible?: unknown; directReads?: unknown };
  return {
    snapshots: Array.isArray(candidate.snapshots)
      ? candidate.snapshots.filter(isInstructionSnapshot)
      : [],
    visible: Array.isArray(candidate.visible) ? candidate.visible.filter(isSourceId) : [],
    directReads: Array.isArray(candidate.directReads)
      ? candidate.directReads.filter(isDirectReadPair)
      : [],
  };
}

function isInstructionSnapshot(value: unknown): value is InstructionSnapshot {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<InstructionSnapshot>;
  return (
    isSourceId(candidate.sourceId) &&
    typeof candidate.sourcePath === "string" &&
    candidate.sourcePath.length > 0 &&
    typeof candidate.scope === "string" &&
    typeof candidate.content === "string" &&
    typeof candidate.contentSha256 === "string" &&
    CONTENT_SHA256_PATTERN.test(candidate.contentSha256) &&
    isNonNegativeInteger(candidate.byteLength) &&
    isNonNegativeInteger(candidate.revision)
  );
}

function isSourceId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isDirectReadPair(value: unknown): value is [string, string] {
  return Array.isArray(value) && value.length === 2 && value.every(isSourceId);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function instructionStateData(
  state: InstructionState,
  snapshots: readonly InstructionSnapshot[],
): InstructionStateData {
  return {
    snapshots: [...snapshots],
    visible: [...state.visibleSourceIds],
    directReads: instructionDirectReadEntries(state),
  };
}
