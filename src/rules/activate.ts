import path from "node:path";
import { BUDGET_EXCEEDED_CODE, createDiagnostic } from "../shared/diagnostics.js";
import type { Diagnostic, EffectiveConfig } from "../shared/types.js";
import { buildRuleBundle, formatRulePointer, type RuleBundle } from "./bundles.js";
import { discoverRulePack } from "./discover.js";
import { nextRuleRevision, registerRuleBundle, type RuleState } from "./state.js";

/** Structured tool target that may activate a scope; shell commands never do. */
export interface RuleTarget {
  requestedPath: string | null;
  kind: "file" | "directory";
}

/**
 * Maps a successful structured tool result to its target. `read`, `write`, and
 * `edit` target a file's parent directory; `ls` targets the listed directory
 * itself, defaulting to the session cwd when no path was given.
 */
export function ruleActivationTarget(
  toolName: string,
  input: { readonly path?: unknown },
): RuleTarget | null {
  const requestedPath = typeof input.path === "string" && input.path.length > 0 ? input.path : null;
  switch (toolName) {
    case "read":
    case "write":
    case "edit":
      return requestedPath === null ? null : { requestedPath, kind: "file" };
    case "ls":
      return { requestedPath, kind: "directory" };
    default:
      return null;
  }
}

export interface RuleActivationInput {
  readonly root: string;
  readonly scope: string;
  readonly state: RuleState;
  readonly config: EffectiveConfig;
}

export interface RuleActivation {
  status: "active" | "empty";
  bundle: RuleBundle | null;
  pointer: string | null;
  diagnostics: Diagnostic[];
}

/**
 * Activates one scope. An already active scope is reused unchanged, so ordinary
 * tool activity can never refresh a cached bundle or emit a second pointer.
 */
export async function activateRuleScope(input: RuleActivationInput): Promise<RuleActivation> {
  const existing = input.state.activeByScope.get(input.scope);
  if (existing !== undefined) {
    return { status: "active", bundle: existing, pointer: null, diagnostics: [] };
  }

  const discovery = await discoverRulePack(input.root, input.scope, {
    additionalIgnorePaths: input.config.discovery.additionalIgnorePaths,
  });
  if (discovery.sources.length === 0) {
    return {
      status: "empty",
      bundle: null,
      pointer: null,
      diagnostics: discovery.diagnostics,
    };
  }

  const bundle = buildRuleBundle(
    input.scope,
    discovery.sources,
    nextRuleRevision(input.state, input.scope),
  );
  const stored = registerRuleBundle(input.state, bundle);
  return {
    status: "active",
    bundle: stored,
    pointer: formatRulePointer(stored),
    diagnostics: [
      ...discovery.diagnostics,
      ...bundleDiagnostics(stored, input.config),
      activeDiagnostic(stored),
    ],
  };
}

export interface RuleRefreshInput extends RuleActivationInput {
  readonly previous: RuleBundle;
}

/**
 * Re-reads one active scope for a compaction or reload boundary. The scope
 * reference and full hash are preserved, while sources, content hash, revision,
 * and byte length are recomputed from disk.
 */
export async function refreshRuleScope(input: RuleRefreshInput): Promise<RuleActivation> {
  const discovery = await discoverRulePack(input.root, input.scope, {
    additionalIgnorePaths: input.config.discovery.additionalIgnorePaths,
  });
  input.state.scopeByRef.delete(input.previous.scopeRef);
  input.state.activeByScope.delete(input.scope);

  if (discovery.sources.length === 0) {
    return {
      status: "empty",
      bundle: null,
      pointer: null,
      diagnostics: [
        ...discovery.diagnostics,
        createDiagnostic(
          "info",
          "rule-scope-removed",
          `Scope ${input.scope} no longer has rule sources after refresh, so its bundle was removed.`,
        ),
      ],
    };
  }

  const rebuilt = buildRuleBundle(
    input.scope,
    discovery.sources,
    nextRuleRevision(input.state, input.scope),
  );
  const stored = registerRuleBundle(input.state, {
    ...rebuilt,
    scopeHash: input.previous.scopeHash,
    scopeRef: input.previous.scopeRef,
  });
  return {
    status: "active",
    bundle: stored,
    pointer: null,
    diagnostics: [
      ...discovery.diagnostics,
      ...bundleDiagnostics(stored, input.config),
      activeDiagnostic(stored),
    ],
  };
}

/** Resolves the absolute directory a structured tool target belongs to. */
export function ruleTargetDirectory(target: RuleTarget, resolvedPath: string): string {
  return target.kind === "file" ? path.dirname(resolvedPath) : resolvedPath;
}

function bundleDiagnostics(bundle: RuleBundle, config: EffectiveConfig): Diagnostic[] {
  if (bundle.byteLength <= config.rules.maxBundleBytes) {
    return [];
  }
  return [
    createDiagnostic(
      "error",
      BUDGET_EXCEEDED_CODE,
      `Rule bundle ${bundle.scope} is ${bundle.byteLength} bytes, which exceeds the ${config.rules.maxBundleBytes} byte limit; stacked_context_rules returns budget_exceeded instead of a partial body.`,
      { field: "rules.maxBundleBytes", sourcePath: bundle.sources[0]?.sourcePath },
    ),
  ];
}

function activeDiagnostic(bundle: RuleBundle): Diagnostic {
  return createDiagnostic(
    "info",
    "rule-bundle-active",
    `Rule bundle ${bundle.scope} ${bundle.scopeRef} revision ${bundle.revision} content ${bundle.contentHash} from ${bundle.sources.length} source(s): ${bundle.sources
      .map((source) => source.workspaceRelativePath)
      .join(", ")}.`,
  );
}
