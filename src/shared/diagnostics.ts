import type { PersistedStateEntry } from "./persistence.js";
import type { ConfigLayer, Diagnostic, DiagnosticLevel } from "./types.js";

/**
 * Shared diagnostic code for a resource that exceeded its byte budget. It
 * matches the `budget_exceeded` tool-result status so diagnostics and results
 * name the same condition.
 */
export const BUDGET_EXCEEDED_CODE = "budget_exceeded";

export interface DiagnosticDetails {
  readonly layer?: ConfigLayer | undefined;
  readonly sourcePath?: string | undefined;
  readonly field?: string | undefined;
}

export function createDiagnostic(
  level: DiagnosticLevel,
  code: string,
  message: string,
  details?: DiagnosticDetails,
): Diagnostic {
  const diagnostic: Diagnostic = { level, code, message };
  if (details?.layer !== undefined) {
    diagnostic.layer = details.layer;
  }
  if (details?.sourcePath !== undefined) {
    diagnostic.sourcePath = details.sourcePath;
  }
  if (details?.field !== undefined) {
    diagnostic.field = details.field;
  }
  return diagnostic;
}

/**
 * Resource that produced a diagnostic snapshot. Diagnostics are persisted per
 * resource without merging instruction or rule lifecycle state.
 */
export type DiagnosticResource = "configuration" | "skills" | "instructions" | "rules";

/** Bounded history so a long session cannot grow diagnostics without limit. */
export const DIAGNOSTIC_HISTORY_LIMIT = 20;

/** One recorded diagnostic pass with a stable reference. */
export interface DiagnosticSnapshot {
  readonly resource: DiagnosticResource;
  readonly reference: string;
  readonly sequence: number;
  readonly generation: number;
  readonly diagnostics: Diagnostic[];
}

/** Branch-local diagnostics history. It never contains resource state. */
export interface DiagnosticsState {
  snapshots: DiagnosticSnapshot[];
  nextSequence: number;
  /** Context generation; reload and compaction start a new one. */
  generation: number;
}

export interface DiagnosticsStateData {
  snapshots: DiagnosticSnapshot[];
  nextSequence: number;
}

export function createDiagnosticsState(): DiagnosticsState {
  return { snapshots: [], nextSequence: 0, generation: 0 };
}

/**
 * Records a pass only when it differs from the last pass for the same resource
 * in the same context generation. Repeated no-change activity therefore adds no
 * persistence entry.
 */
export function recordDiagnosticSnapshot(
  state: DiagnosticsState,
  resource: DiagnosticResource,
  generation: number,
  diagnostics: readonly Diagnostic[],
): boolean {
  // Informational passes are reproducible from live state, so only actionable
  // warnings and errors become bounded history entries.
  if (!diagnostics.some((diagnostic) => diagnostic.level !== "info")) {
    return false;
  }
  const last = findLastSnapshot(state, resource);
  if (
    last !== undefined &&
    last.generation === generation &&
    sameDiagnostics(last.diagnostics, diagnostics)
  ) {
    return false;
  }
  const sequence = state.nextSequence;
  state.nextSequence += 1;
  state.snapshots.push({
    resource,
    reference: `${resource}#${sequence}`,
    sequence,
    generation,
    diagnostics: diagnostics.map((diagnostic) => ({ ...diagnostic })),
  });
  while (state.snapshots.length > DIAGNOSTIC_HISTORY_LIMIT) {
    state.snapshots.shift();
  }
  return true;
}

export function latestDiagnosticSnapshot(
  state: DiagnosticsState,
  resource: DiagnosticResource,
): DiagnosticSnapshot | undefined {
  return findLastSnapshot(state, resource);
}

export function diagnosticsStateData(state: DiagnosticsState): DiagnosticsStateData {
  return {
    snapshots: state.snapshots.map((snapshot) => ({
      ...snapshot,
      diagnostics: snapshot.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    })),
    nextSequence: state.nextSequence,
  };
}

export function resetDiagnosticsState(state: DiagnosticsState): void {
  state.generation += 1;
  state.snapshots = [];
}

/**
 * Restores only well-formed snapshots and ignores foreign or malformed payloads,
 * so a hand-edited session cannot corrupt diagnostics rendering.
 */
export function restoreDiagnosticsState(
  state: DiagnosticsState,
  entries: readonly PersistedStateEntry<DiagnosticsStateData>[],
): void {
  state.snapshots = [];
  state.nextSequence = 0;
  state.generation = 0;
  let generation = 0;
  for (const entry of entries) {
    generation = Math.max(generation, entry.generation);
  }
  state.generation = generation;
  for (const entry of entries) {
    if (entry.generation !== generation || entry.reset) {
      continue;
    }
    const data = normalizeDiagnosticsStateData(entry.data);
    state.snapshots = data.snapshots.slice(-DIAGNOSTIC_HISTORY_LIMIT);
    state.nextSequence = data.nextSequence;
  }
}

function findLastSnapshot(
  state: DiagnosticsState,
  resource: DiagnosticResource,
): DiagnosticSnapshot | undefined {
  for (let index = state.snapshots.length - 1; index >= 0; index -= 1) {
    const snapshot = state.snapshots[index];
    if (snapshot?.resource === resource) {
      return snapshot;
    }
  }
  return undefined;
}

function sameDiagnostics(left: readonly Diagnostic[], right: readonly Diagnostic[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((diagnostic, index) => {
    const other = right[index];
    return other !== undefined && JSON.stringify(diagnostic) === JSON.stringify(other);
  });
}

const DIAGNOSTIC_RESOURCES: ReadonlySet<string> = new Set([
  "configuration",
  "skills",
  "instructions",
  "rules",
]);

function normalizeDiagnosticsStateData(value: unknown): DiagnosticsStateData {
  if (typeof value !== "object" || value === null) {
    return { snapshots: [], nextSequence: 0 };
  }
  const candidate = value as { snapshots?: unknown; nextSequence?: unknown };
  const snapshots = Array.isArray(candidate.snapshots)
    ? candidate.snapshots.filter(isDiagnosticSnapshot).map((snapshot) => ({
        ...snapshot,
        diagnostics: snapshot.diagnostics.map((diagnostic) => ({ ...diagnostic })),
      }))
    : [];
  const nextSequence =
    typeof candidate.nextSequence === "number" &&
    Number.isInteger(candidate.nextSequence) &&
    candidate.nextSequence >= 0
      ? candidate.nextSequence
      : snapshots.reduce((maximum, snapshot) => Math.max(maximum, snapshot.sequence + 1), 0);
  return { snapshots, nextSequence };
}

function isDiagnosticSnapshot(value: unknown): value is DiagnosticSnapshot {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<DiagnosticSnapshot>;
  return (
    typeof candidate.resource === "string" &&
    DIAGNOSTIC_RESOURCES.has(candidate.resource) &&
    typeof candidate.reference === "string" &&
    candidate.reference.length > 0 &&
    isNonNegativeInteger(candidate.sequence) &&
    isNonNegativeInteger(candidate.generation) &&
    Array.isArray(candidate.diagnostics) &&
    candidate.diagnostics.every(isDiagnostic)
  );
}

function isDiagnostic(value: unknown): value is Diagnostic {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<Diagnostic>;
  return (
    (candidate.level === "info" || candidate.level === "warning" || candidate.level === "error") &&
    typeof candidate.code === "string" &&
    candidate.code.length > 0 &&
    typeof candidate.message === "string"
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Native error code such as `EACCES`, when the thrown value carries one. */
export function nativeErrorCode(error: unknown): string | null {
  if (error instanceof Error && "code" in error) {
    const code: unknown = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}
