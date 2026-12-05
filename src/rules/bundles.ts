import { createHash } from "node:crypto";
import path from "node:path";
import { comparePaths } from "../discovery/paths.js";

/** One Markdown rule file that contributes to a bundle. */
export interface RuleSource {
  /** Canonical-path identity, stable for the lifetime of the file. */
  sourceId: string;
  sourcePath: string;
  workspaceRelativePath: string;
  content: string;
}

/** The complete additive rule pack for one scope. */
export interface RuleBundle {
  scope: string;
  scopeHash: string;
  scopeRef: string;
  contentHash: string;
  sources: RuleSource[];
  byteLength: number;
  revision: number;
  active: boolean;
}

/** Hash port so reference-collision handling is testable without real collisions. */
export type RuleHashFunction = (value: string) => string;

export const RULE_SCOPE_REF_PREFIX = "scope_";

/** Normal reference prefix length; collisions are resolved with longer prefixes. */
export const RULE_SCOPE_REF_HEX_LENGTH = 16;

export const RULE_POINTER_CUSTOM_TYPE = "stacked-context-rule-pointer";

export const RULE_SCOPE_LABEL = "Scope: ";
export const RULE_SCOPE_REF_LABEL = "Scope-Ref: ";
export const RULE_CONTENT_HASH_LABEL = "Content-SHA256: ";
export const RULE_SOURCE_LABEL = "Source: ";

const DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** Full lowercase SHA-256 of the normalized workspace-relative scope. */
export function scopeHashFor(scope: string, hash: RuleHashFunction = sha256Hex): string {
  return hash(scope);
}

/** Normal scope reference; allocation lengthens it only when prefixes collide. */
export function defaultScopeRef(scopeHash: string): string {
  return `${RULE_SCOPE_REF_PREFIX}${scopeHash.slice(0, RULE_SCOPE_REF_HEX_LENGTH)}`;
}

/**
 * Normalizes a workspace-relative scope label. Absolute paths and parent
 * escapes are rejected because the reference is derived from a scope inside
 * the workspace, never from a caller-supplied location.
 */
export function normalizeScopeLabel(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    return null;
  }
  if (path.isAbsolute(trimmed) || DRIVE_PREFIX_PATTERN.test(trimmed)) {
    return null;
  }
  let normalized = path.normalize(trimmed);
  if (normalized === ".") {
    return ".";
  }
  if (normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    return null;
  }
  if (normalized.length > 1 && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized.length === 0 ? null : normalized;
}

/**
 * Canonical bundle text. Source identity and content are the only inputs, so
 * the content hash changes for a content or source-set change and never for a
 * revision-only refresh.
 */
export function canonicalBundleText(sources: readonly RuleSource[]): string {
  return sources
    .map((source) => `${RULE_SOURCE_LABEL}${source.workspaceRelativePath}\n${source.content}`)
    .join("\n\n");
}

/** Builds the deterministic bundle for one scope; sources are never merged or ranked. */
export function buildRuleBundle(
  scope: string,
  sources: readonly RuleSource[],
  revision: number,
  hash: RuleHashFunction = sha256Hex,
): RuleBundle {
  const ordered = [...sources].sort((left, right) =>
    comparePaths(
      path.normalize(left.workspaceRelativePath),
      path.normalize(right.workspaceRelativePath),
    ),
  );
  const canonical = canonicalBundleText(ordered);
  const scopeHash = scopeHashFor(scope, hash);
  return {
    scope,
    scopeHash,
    scopeRef: defaultScopeRef(scopeHash),
    contentHash: hash(canonical),
    sources: ordered,
    byteLength: Buffer.byteLength(canonical, "utf8"),
    revision,
    active: true,
  };
}

/**
 * Body-free pointer. It names the stable reference and the tool, so a pruned
 * tool result can be recovered without keeping rule content in messages.
 */
export function formatRulePointer(bundle: RuleBundle): string {
  return [
    "# Scoped additive rule pack available",
    "",
    `${RULE_SCOPE_LABEL}${bundle.scope}`,
    `${RULE_SCOPE_REF_LABEL}${bundle.scopeRef}`,
    "",
    "Call stacked_context_rules with this Scope-Ref before relying on this",
    "rule pack. A pruner summary is not a substitute for the complete bundle.",
  ].join("\n");
}

/** Complete tool-result body for one active bundle. */
export function formatRuleBody(bundle: RuleBundle): string {
  const header = [
    `${RULE_SCOPE_LABEL}${bundle.scope}`,
    `${RULE_SCOPE_REF_LABEL}${bundle.scopeRef}`,
    `${RULE_CONTENT_HASH_LABEL}${bundle.contentHash}`,
    "Status: current",
  ].join("\n");
  return [header, ...bundle.sources.map((source) => sourceSection(source))].join("\n\n");
}

/** One labeled source section. Labels describe scope, never priority. */
export function sourceSection(source: RuleSource): string {
  return `${RULE_SOURCE_LABEL}${source.workspaceRelativePath}\n${source.content}`;
}
