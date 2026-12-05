/**
 * Branch-local persistence for extension resources. Pi stores these entries in
 * the session tree, so a resume or tree navigation replays only the selected
 * branch and a new session starts empty.
 */
export const STACKED_CONTEXT_CUSTOM_TYPE = "stacked-context";

export const PERSISTED_STATE_VERSION = 1;

export interface PersistedStateEntry<T = unknown> {
  version: typeof PERSISTED_STATE_VERSION;
  kind: string;
  /** Context generation; a higher generation discards older resource state. */
  generation: number;
  /** True when the entry clears resource state instead of extending it. */
  reset: boolean;
  data: T;
}

/** The subset of a session entry that branch-local persistence needs. */
export interface BranchEntryLike {
  readonly type: string;
  readonly customType?: string | undefined;
  readonly data?: unknown;
}

/** The subset of the Pi extension API that appends session entries. */
export interface PersistenceAppender {
  appendEntry<T = unknown>(customType: string, data?: T): void;
}

export function createPersistedStateEntry<T>(
  kind: string,
  generation: number,
  data: T,
  reset = false,
): PersistedStateEntry<T> {
  return { version: PERSISTED_STATE_VERSION, kind, generation, reset, data };
}

export function appendPersistedState<T>(
  appender: PersistenceAppender,
  entry: PersistedStateEntry<T>,
): void {
  appender.appendEntry(STACKED_CONTEXT_CUSTOM_TYPE, entry);
}

/**
 * Reads this extension's entries of one kind from a branch. Malformed or
 * foreign entries are ignored so a hand-edited session cannot corrupt state.
 */
export function readPersistedState<T>(
  entries: readonly BranchEntryLike[],
  kind: string,
): PersistedStateEntry<T>[] {
  const persisted: PersistedStateEntry<T>[] = [];
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== STACKED_CONTEXT_CUSTOM_TYPE) {
      continue;
    }
    if (!isPersistedStateEntry(entry.data, kind)) {
      continue;
    }
    persisted.push(entry.data as PersistedStateEntry<T>);
  }
  return persisted;
}

function isPersistedStateEntry(value: unknown, kind: string): boolean {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<PersistedStateEntry>;
  return (
    candidate.version === PERSISTED_STATE_VERSION &&
    candidate.kind === kind &&
    typeof candidate.generation === "number" &&
    Number.isInteger(candidate.generation) &&
    candidate.generation >= 0 &&
    typeof candidate.reset === "boolean" &&
    "data" in candidate
  );
}
