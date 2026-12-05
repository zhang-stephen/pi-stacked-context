import path from "node:path";
import { pathKey } from "../discovery/paths.js";
import type { PersistedStateEntry } from "../shared/persistence.js";
import {
  RULE_POINTER_CUSTOM_TYPE,
  RULE_SCOPE_REF_HEX_LENGTH,
  RULE_SCOPE_REF_LABEL,
  RULE_SCOPE_REF_PREFIX,
  type RuleBundle,
  type RuleSource,
  sha256Hex,
} from "./bundles.js";

/** Active bundles by normalized scope, plus the reference lookup and generation. */
export interface RuleState {
  activeByScope: Map<string, RuleBundle>;
  scopeByRef: Map<string, string>;
  generation: number;
}

/** The branch-local part of rule state that is persisted. */
export interface RuleStateData {
  bundles: RuleBundle[];
}

/** Derived bookkeeping: capture revisions and emitted pointer scopes. */
interface RuleBookkeeping {
  revisions: Map<string, number>;
  pointerScopes: Set<string>;
}

const bookkeepingByState = new WeakMap<RuleState, RuleBookkeeping>();

const CONTENT_SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SCOPE_REF_PATTERN = new RegExp(`^${RULE_SCOPE_REF_PREFIX}[0-9a-f]{16,64}$`);

/** One branch entry as pointer reconciliation reads it. */
export interface RuleBranchEntryLike {
  readonly type: string;
  readonly id?: string | undefined;
  readonly customType?: string | undefined;
  readonly content?: unknown;
  readonly firstKeptEntryId?: unknown;
}

function bookkeeping(state: RuleState): RuleBookkeeping {
  const existing = bookkeepingByState.get(state);
  if (existing !== undefined) {
    return existing;
  }
  const created: RuleBookkeeping = { revisions: new Map(), pointerScopes: new Set() };
  bookkeepingByState.set(state, created);
  return created;
}

export function createRuleState(): RuleState {
  return { activeByScope: new Map(), scopeByRef: new Map(), generation: 0 };
}

/** Stable source identity for a canonical path, insensitive to Windows path case. */
export function ruleSourceId(sourcePath: string): string {
  return sha256Hex(pathKey(path.resolve(sourcePath)));
}

export function nextRuleRevision(state: RuleState, scope: string): number {
  return (bookkeeping(state).revisions.get(scope) ?? 0) + 1;
}

/**
 * Registers a bundle without ever replacing an existing scope. A truncated
 * reference collision lengthens every colliding reference to its shortest
 * unique prefix instead of overwriting a bundle. Registration also advances
 * the scope's capture counter, so a later refresh cannot reuse a revision.
 */
export function registerRuleBundle(state: RuleState, bundle: RuleBundle): RuleBundle {
  const existing = state.activeByScope.get(bundle.scope);
  if (existing !== undefined) {
    return existing;
  }
  const stored: RuleBundle = {
    ...bundle,
    sources: bundle.sources.map((source) => ({ ...source })),
  };
  state.activeByScope.set(stored.scope, stored);
  state.scopeByRef.set(stored.scopeRef, stored.scope);
  const local = bookkeeping(state);
  local.revisions.set(
    stored.scope,
    Math.max(local.revisions.get(stored.scope) ?? 0, stored.revision),
  );
  resolveScopeReferenceCollisions(state);
  return state.activeByScope.get(stored.scope) ?? stored;
}

/**
 * Clears bundles and pointer bookkeeping for a new context generation.
 * Revision counters survive, so a refresh stays distinguishable from a first
 * capture.
 */
export function resetRuleState(state: RuleState): void {
  state.generation += 1;
  state.activeByScope.clear();
  state.scopeByRef.clear();
  bookkeeping(state).pointerScopes.clear();
}

export function ruleStateData(state: RuleState): RuleStateData {
  return {
    bundles: [...state.activeByScope.values()].filter((bundle) => bundle.active).map(cloneBundle),
  };
}

/**
 * Replaces state with the selected branch's persisted bundles. Only the newest
 * generation is restored; malformed payloads are ignored so a hand-edited
 * session entry cannot corrupt the bundle table.
 */
export function restoreRuleState(
  state: RuleState,
  entries: readonly PersistedStateEntry<RuleStateData>[],
): void {
  const local = bookkeeping(state);
  local.revisions.clear();
  local.pointerScopes.clear();
  state.activeByScope.clear();
  state.scopeByRef.clear();
  state.generation = 0;

  const normalized = entries.map((entry) => ({
    entry,
    data: normalizeRuleStateData(entry.data),
  }));

  for (const { entry, data } of normalized) {
    state.generation = Math.max(state.generation, entry.generation);
    for (const bundle of data.bundles) {
      local.revisions.set(
        bundle.scope,
        Math.max(local.revisions.get(bundle.scope) ?? 0, bundle.revision),
      );
    }
  }

  for (const bundle of persistedRuleBundles(entries)) {
    state.activeByScope.set(bundle.scope, bundle);
    state.scopeByRef.set(bundle.scopeRef, bundle.scope);
  }
  resolveScopeReferenceCollisions(state);
}

/**
 * Reads the newest generation's active bundles without mutating a state. Reload
 * uses it before resetting, when it needs the previous active scopes to refresh.
 */
function persistedRuleBundles(
  entries: readonly PersistedStateEntry<RuleStateData>[],
): RuleBundle[] {
  const normalized = entries.map((entry) => ({
    entry,
    data: normalizeRuleStateData(entry.data),
  }));
  const generation = normalized.reduce(
    (newest, { entry }) => Math.max(newest, entry.generation),
    0,
  );
  const bundles = new Map<string, RuleBundle>();
  for (const { entry, data } of normalized) {
    if (entry.generation !== generation) {
      continue;
    }
    if (entry.reset) {
      bundles.clear();
    }
    for (const bundle of data.bundles) {
      if (bundle.active && !bundles.has(bundle.scope)) {
        bundles.set(bundle.scope, bundle);
      }
    }
  }
  return [...bundles.values()];
}

export function hasRulePointerEmitted(state: RuleState, scope: string): boolean {
  return bookkeeping(state).pointerScopes.has(scope);
}

export function markRulePointerEmitted(state: RuleState, scope: string): void {
  bookkeeping(state).pointerScopes.add(scope);
}

/**
 * The branch entries a compaction left model-visible. Entries before the last
 * compaction's `firstKeptEntryId` are summarized, so their pointers are not
 * evidence that the rebuilt context still contains them.
 */
export function retainedRuleBranchEntries(
  entries: readonly RuleBranchEntryLike[],
): RuleBranchEntryLike[] {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry === undefined || entry.type !== "compaction") {
      continue;
    }
    if (typeof entry.firstKeptEntryId !== "string") {
      return [];
    }
    const start = entries.findIndex((candidate) => candidate.id === entry.firstKeptEntryId);
    return start === -1 ? [] : entries.slice(start);
  }
  return [...entries];
}

/**
 * Marks scopes whose body-free pointer is already model-visible on the selected
 * branch. The pointer text is the transcript fact, so a resume, fork, or tree
 * navigation neither duplicates pointers nor assumes they survived compaction.
 */
export function restoreRulePointerScopes(
  state: RuleState,
  entries: readonly RuleBranchEntryLike[],
): void {
  const local = bookkeeping(state);
  const references = new Set<string>();
  for (const entry of entries) {
    if (entry.type !== "custom_message" || entry.customType !== RULE_POINTER_CUSTOM_TYPE) {
      continue;
    }
    const text = pointerText(entry.content);
    if (text === null) {
      continue;
    }
    const reference = new RegExp(`^${RULE_SCOPE_REF_LABEL}(.+)$`, "m").exec(text)?.[1]?.trim();
    if (reference !== undefined && reference.length > 0) {
      references.add(reference);
    }
  }
  for (const reference of references) {
    const scope = state.scopeByRef.get(reference);
    if (scope !== undefined) {
      local.pointerScopes.add(scope);
    }
  }
}

function resolveScopeReferenceCollisions(state: RuleState): void {
  const hashes = new Map<string, string>();
  const byReference = new Map<string, string[]>();
  for (const [scope, bundle] of state.activeByScope) {
    hashes.set(scope, bundle.scopeHash);
    const scopes = byReference.get(bundle.scopeRef) ?? [];
    scopes.push(scope);
    byReference.set(bundle.scopeRef, scopes);
  }

  const colliding: string[] = [];
  for (const scopes of byReference.values()) {
    if (scopes.length > 1) {
      colliding.push(...scopes);
    }
  }
  if (colliding.length === 0) {
    return;
  }

  for (const scope of colliding) {
    const scopeHash = hashes.get(scope);
    const bundle = state.activeByScope.get(scope);
    if (scopeHash === undefined || bundle === undefined) {
      continue;
    }
    const reference = uniqueScopeReference(scopeHash, scope, hashes);
    if (reference !== null) {
      bundle.scopeRef = reference;
    }
  }
  state.scopeByRef.clear();
  for (const [scope, bundle] of state.activeByScope) {
    state.scopeByRef.set(bundle.scopeRef, scope);
  }
}

function uniqueScopeReference(
  scopeHash: string,
  scope: string,
  hashes: ReadonlyMap<string, string>,
): string | null {
  for (let length = RULE_SCOPE_REF_HEX_LENGTH + 1; length <= scopeHash.length; length++) {
    const prefix = scopeHash.slice(0, length);
    let unique = true;
    for (const [otherScope, otherHash] of hashes) {
      if (otherScope !== scope && otherHash.startsWith(prefix)) {
        unique = false;
        break;
      }
    }
    if (unique) {
      return `${RULE_SCOPE_REF_PREFIX}${prefix}`;
    }
  }
  // A full-hash prefix is unique unless stored hashes are corrupt, in which case
  // the bundle keeps its existing reference and is never overwritten.
  return null;
}

function normalizeRuleStateData(value: unknown): RuleStateData {
  if (typeof value !== "object" || value === null) {
    return { bundles: [] };
  }
  const candidate = value as { bundles?: unknown };
  return {
    bundles: Array.isArray(candidate.bundles)
      ? candidate.bundles.filter(isRuleBundle).map(cloneBundle)
      : [],
  };
}

function isRuleBundle(value: unknown): value is RuleBundle {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<RuleBundle>;
  return (
    typeof candidate.scope === "string" &&
    candidate.scope.length > 0 &&
    typeof candidate.scopeHash === "string" &&
    CONTENT_SHA256_PATTERN.test(candidate.scopeHash) &&
    typeof candidate.scopeRef === "string" &&
    SCOPE_REF_PATTERN.test(candidate.scopeRef) &&
    typeof candidate.contentHash === "string" &&
    CONTENT_SHA256_PATTERN.test(candidate.contentHash) &&
    Array.isArray(candidate.sources) &&
    candidate.sources.every(isRuleSource) &&
    isNonNegativeInteger(candidate.byteLength) &&
    isNonNegativeInteger(candidate.revision) &&
    typeof candidate.active === "boolean"
  );
}

function isRuleSource(value: unknown): value is RuleSource {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<RuleSource>;
  return (
    typeof candidate.sourceId === "string" &&
    candidate.sourceId.length > 0 &&
    typeof candidate.sourcePath === "string" &&
    candidate.sourcePath.length > 0 &&
    typeof candidate.workspaceRelativePath === "string" &&
    candidate.workspaceRelativePath.length > 0 &&
    typeof candidate.content === "string"
  );
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function cloneBundle(bundle: RuleBundle): RuleBundle {
  return { ...bundle, sources: bundle.sources.map((source) => ({ ...source })) };
}

function pointerText(content: unknown): string | null {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return null;
  }
  const texts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const candidate = block as { type?: unknown; text?: unknown };
    if (candidate.type === "text" && typeof candidate.text === "string") {
      texts.push(candidate.text);
    }
  }
  return texts.length === 0 ? null : texts.join("\n");
}
