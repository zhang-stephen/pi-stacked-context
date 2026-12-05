import { Type } from "typebox";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { loadConfiguration } from "../config/settings.js";
import { comparePaths } from "../discovery/paths.js";
import { BUDGET_EXCEEDED_CODE, createDiagnostic } from "../shared/diagnostics.js";
import type { Diagnostic, EffectiveConfig, ResourceToolStatus } from "../shared/types.js";
import {
  formatRuleBody,
  normalizeScopeLabel,
  RULE_CONTENT_HASH_LABEL,
  RULE_SCOPE_LABEL,
  RULE_SCOPE_REF_LABEL,
  type RuleBundle,
} from "./bundles.js";
import type { RuleState } from "./state.js";

export const STACKED_CONTEXT_RULES_TOOL = "stacked_context_rules";

export interface RuleToolInput {
  scopeRef?: string | undefined;
  directory?: string | undefined;
  listActive?: boolean | undefined;
}

export interface RuleToolResult {
  status: ResourceToolStatus;
  text: string;
  diagnostics: Diagnostic[];
}

export interface RuleToolDetails {
  status: ResourceToolStatus;
  diagnostics: Diagnostic[];
}

const ruleToolSchema = Type.Object(
  {
    scopeRef: Type.Optional(
      Type.String({
        description: "Stable Scope-Ref from a scoped additive rule pack pointer.",
      }),
    ),
    directory: Type.Optional(
      Type.String({
        description: "Workspace-relative scope label shown by listActive, for example A/B/C or .",
      }),
    ),
    listActive: Type.Optional(
      Type.Boolean({ description: "List active scope references without rule bodies." }),
    ),
  },
  { additionalProperties: false },
);

/**
 * Resolves exactly one explicit rule request. Explicit calls always return the
 * complete current bundle for an active scope, so a pruned tool result is
 * recoverable from the unchanged pointer and call arguments.
 */
export function resolveRuleRequest(
  input: RuleToolInput,
  state: RuleState,
  config: EffectiveConfig,
): RuleToolResult {
  const selectors: string[] = [];
  if (input.scopeRef !== undefined) {
    selectors.push("scopeRef");
  }
  if (input.directory !== undefined) {
    selectors.push("directory");
  }
  if (input.listActive === true) {
    selectors.push("listActive");
  }
  if (selectors.length === 0) {
    return invalidInput("Provide exactly one selector: scopeRef, directory, or listActive.");
  }
  if (selectors.length > 1) {
    return invalidInput(
      `Exactly one selector may be provided, but ${selectors.join(", ")} were given.`,
    );
  }

  if (!config.rules.enabled) {
    return {
      status: "not-active",
      text: "Additive rule packs are disabled by configuration; no rule bundle is returned.",
      diagnostics: [
        createDiagnostic(
          "info",
          "rule-disabled",
          "Additive rule packs are disabled, so no bundle is returned.",
        ),
      ],
    };
  }

  if (selectors[0] === "listActive") {
    return listActiveResult(state);
  }
  if (selectors[0] === "scopeRef") {
    return resolveByReference(input.scopeRef ?? "", state, config);
  }
  return resolveByDirectory(input.directory ?? "", state, config);
}

function resolveByReference(
  rawReference: string,
  state: RuleState,
  config: EffectiveConfig,
): RuleToolResult {
  const reference = rawReference.trim();
  if (reference.length === 0) {
    return invalidInput("scopeRef must be a non-empty Scope-Ref string.");
  }
  const scope = state.scopeByRef.get(reference);
  if (scope === undefined) {
    return invalidReference(reference);
  }
  return resolveActiveScope(scope, state, config);
}

function resolveByDirectory(
  rawDirectory: string,
  state: RuleState,
  config: EffectiveConfig,
): RuleToolResult {
  const scope = normalizeScopeLabel(rawDirectory);
  if (scope === null) {
    return invalidInput(
      "directory must be a workspace-relative scope label such as A/B/C or ., not an absolute path or a parent escape.",
    );
  }
  return resolveActiveScope(scope, state, config);
}

function resolveActiveScope(
  scope: string,
  state: RuleState,
  config: EffectiveConfig,
): RuleToolResult {
  const bundle = state.activeByScope.get(scope);
  if (bundle === undefined || !bundle.active) {
    return {
      status: "not-active",
      text: [
        `${RULE_SCOPE_LABEL}${scope}`,
        "Status: not-active",
        `No additive rule pack is active for ${scope}.`,
        'Call stacked_context_rules with {"listActive": true} to list active scopes.',
      ].join("\n"),
      diagnostics: [
        createDiagnostic(
          "info",
          "rule-not-active",
          `Scope ${scope} has no active rule bundle, so no source was read.`,
        ),
      ],
    };
  }

  if (bundle.byteLength > config.rules.maxBundleBytes) {
    return budgetExceeded(bundle, config.rules.maxBundleBytes);
  }

  return {
    status: "current",
    text: formatRuleBody(bundle),
    diagnostics: [
      createDiagnostic(
        "info",
        "rule-bundle",
        `Rule bundle ${bundle.scope} ${bundle.scopeRef} revision ${bundle.revision} content ${bundle.contentHash} with ${bundle.sources.length} source(s) and ${bundle.byteLength} bytes.`,
      ),
    ],
  };
}

function listActiveResult(state: RuleState): RuleToolResult {
  const bundles = [...state.activeByScope.values()]
    .filter((bundle) => bundle.active)
    .sort((left, right) => comparePaths(left.scope, right.scope));
  const text =
    bundles.length === 0
      ? "No additive rule packs are active."
      : bundles
          .map(
            (bundle) =>
              `${bundle.scopeRef}  ${bundle.scope}  content:${bundle.contentHash.slice(0, 12)}`,
          )
          .join("\n");
  return {
    status: "current",
    text,
    diagnostics: [
      createDiagnostic(
        "info",
        "rule-list-active",
        `Listed ${bundles.length} active rule scope(s) without bodies.`,
      ),
    ],
  };
}

function budgetExceeded(bundle: RuleBundle, limit: number): RuleToolResult {
  return {
    status: "budget_exceeded",
    text: [
      `${RULE_SCOPE_LABEL}${bundle.scope}`,
      `${RULE_SCOPE_REF_LABEL}${bundle.scopeRef}`,
      `${RULE_CONTENT_HASH_LABEL}${bundle.contentHash}`,
      "Status: budget_exceeded",
      `Bundle-Size: ${bundle.byteLength} bytes`,
      `Limit: ${limit} bytes`,
      "Sources:",
      ...bundle.sources.map((source) => `- ${source.workspaceRelativePath}`),
      "",
      "No rule body is returned. Adjust rules.maxBundleBytes or the ignore configuration, then reload.",
    ].join("\n"),
    diagnostics: [
      createDiagnostic(
        "error",
        BUDGET_EXCEEDED_CODE,
        `Rule bundle ${bundle.scope} is ${bundle.byteLength} bytes, which exceeds the ${limit} byte limit; no partial body is returned.`,
        { field: "rules.maxBundleBytes" },
      ),
    ],
  };
}

function invalidReference(reference: string): RuleToolResult {
  return {
    status: "invalid-reference",
    text: [
      `${RULE_SCOPE_REF_LABEL}${reference}`,
      "Status: invalid-reference",
      "No active additive rule pack uses this reference.",
      'Call stacked_context_rules with {"listActive": true} to list active scopes.',
    ].join("\n"),
    diagnostics: [
      createDiagnostic(
        "warning",
        "rule-invalid-reference",
        `Scope reference ${reference} is not active.`,
      ),
    ],
  };
}

function invalidInput(message: string): RuleToolResult {
  return {
    status: "invalid-input",
    text: ["Status: invalid-input", message].join("\n"),
    diagnostics: [createDiagnostic("warning", "rule-invalid-input", message)],
  };
}

/**
 * Registers `stacked_context_rules`. The tool body is a normal tool result, so a
 * pruner may summarize and remove it while the pointer and call arguments stay
 * visible and an identical call returns the complete bundle again.
 */
export function createRulesTool(
  state: RuleState,
): ToolDefinition<typeof ruleToolSchema, RuleToolDetails> {
  return {
    name: STACKED_CONTEXT_RULES_TOOL,
    label: "Stacked Context Rules",
    description:
      "Return the complete additive rule pack for one active scope. Provide exactly one of scopeRef, directory, or listActive. Repeat the same call with the unchanged Scope-Ref when a pruned summary is not enough.",
    promptSnippet: "Load a scoped additive rule pack",
    promptGuidelines: [
      "Use stacked_context_rules with the Scope-Ref from a scoped additive rule pack pointer before relying on that rule pack; a pruner summary is not a substitute for the complete bundle.",
      "Use stacked_context_rules with listActive to rediscover active scopes when a Scope-Ref is missing.",
    ],
    parameters: ruleToolSchema,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const configuration = await loadConfiguration(ctx, ctx.cwd);
      const result = resolveRuleRequest(params, state, configuration.config);
      return {
        content: [{ type: "text", text: result.text }],
        details: { status: result.status, diagnostics: result.diagnostics },
        isError:
          result.status === "invalid-input" ||
          result.status === "invalid-reference" ||
          result.status === "budget_exceeded",
      };
    },
  };
}
