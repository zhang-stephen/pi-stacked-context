import { stat } from "node:fs/promises";
import path from "node:path";
import { loadConfigurationDetail } from "../config/settings.js";
import { isInside } from "../discovery/paths.js";
import { findWorkspaceRoot } from "../discovery/roots.js";
import {
  discoverInstructionChain,
  isInstructionFileName,
  resolveInstructionPath,
} from "../instructions/discover.js";
import { instructionSourceId } from "../instructions/state.js";
import { defaultScopeRef, scopeHashFor } from "../rules/bundles.js";
import { discoverRulePack, resolveRulePath, ruleScopeForDirectory } from "../rules/discover.js";
import { hasRulePointerEmitted } from "../rules/state.js";
import { latestDiagnosticSnapshot } from "../shared/diagnostics.js";
import type { EffectiveConfig } from "../shared/types.js";
import {
  AGENT_SKILLS_CHANNELS,
  EXPLAIN_DIAGNOSTIC_RESOURCES,
  type OperationsContext,
  type OperationsState,
  formatValue,
  provenanceLabel,
  resolveSessionCwd,
} from "./status.js";
import { discoverSkillRoots } from "../skills/discover.js";

/**
 * Renders read-only diagnostics for one path. It reuses the same configuration,
 * instruction discovery, rule discovery, and in-memory state APIs as normal
 * operation, and never writes state, cache entries, or context messages.
 */
export async function buildExplainReport(
  ctx: OperationsContext,
  state: OperationsState,
  target: string,
): Promise<string> {
  const lines: string[] = ["Stacked context explain"];
  const cwd = resolveSessionCwd(ctx.cwd);
  if (cwd === null) {
    lines.push("Session cwd: unavailable; path explanation is skipped.");
    return lines.join("\n");
  }
  const trimmedTarget = target.trim();
  if (trimmedTarget.length === 0) {
    lines.push("Usage: /stacked-context explain <path>");
    return lines.join("\n");
  }

  const requested = path.resolve(cwd, trimmedTarget);
  const resolvedTarget = await resolveInstructionPath(requested);
  const targetIsDirectory = await isDirectory(resolvedTarget);
  const targetDirectory = targetIsDirectory ? resolvedTarget : path.dirname(resolvedTarget);
  const detail = await loadConfigurationDetail(ctx, cwd);
  const { config } = detail;
  const workspace = await findWorkspaceRoot(cwd, config.discovery.rootPatterns);
  const trusted = ctx.isProjectTrusted();

  lines.push(`Target: ${requested}`);
  lines.push(`Canonical target: ${resolvedTarget}`);
  lines.push(`Target kind: ${targetIsDirectory ? "directory" : "file"}`);
  lines.push(`Session cwd: ${cwd}`);
  lines.push(`Workspace root: ${workspace.root}`);
  lines.push(
    `Root marker: ${workspace.matchedPattern === undefined ? "none (cwd is the root)" : workspace.matchedPattern}`,
  );
  lines.push(
    `Settings: global ${detail.paths.global} [${detail.present.global ? "loaded" : "not present; Default"}]; project ${detail.paths.project} [${
      trusted
        ? detail.present.project
          ? "loaded"
          : "not present; Default"
        : provenanceLabel("untrusted")
    }]`,
  );
  lines.push(
    `Features: skills ${formatValue(config.skills.enabled)} [${provenanceLabel(
      detail.provenance["skills.enabled"] ?? "default",
    )}]; instructions ${formatValue(config.instructions.enabled)} [${provenanceLabel(
      detail.provenance["instructions.enabled"] ?? "default",
    )}]; rules ${formatValue(config.rules.enabled)} [${provenanceLabel(
      detail.provenance["rules.enabled"] ?? "default",
    )}]`,
  );

  const skillDiscovery = config.skills.enabled
    ? await discoverSkillRoots({ cwd, config })
    : undefined;

  lines.push("");
  appendAgentSkillsExplanation(lines, config, detail.provenance, skillDiscovery);
  lines.push("");
  await appendInstructionExplanation(
    lines,
    state,
    cwd,
    targetDirectory,
    config,
    isInstructionFileName(path.basename(resolvedTarget)) ? resolvedTarget : null,
  );
  lines.push("");
  await appendRuleExplanation(lines, state, workspace.root, targetDirectory, config);
  lines.push("");
  appendRecordedDiagnostics(lines, state);
  return lines.join("\n");
}

async function appendInstructionExplanation(
  lines: string[],
  state: OperationsState,
  cwd: string,
  targetDirectory: string,
  config: EffectiveConfig,
  instructionTarget: string | null,
): Promise<void> {
  lines.push("Instructions:");
  lines.push(
    `  budgets: file ${config.instructions.maxFileBytes} bytes; addition ${config.instructions.maxInjectionBytes} bytes; visible ${config.instructions.maxVisibleBytes} bytes`,
  );
  lines.push("  native range: the session cwd and its ancestors stay Pi-native");
  // Containment and the instruction chain compare physical identity, so a
  // session cwd that was started through an alias form such as a Windows 8.3
  // temp root still contains its real path. The reported cwd above keeps the
  // form the session was started with.
  const canonicalCwd = await resolveInstructionPath(cwd);
  if (!isInside(canonicalCwd, targetDirectory)) {
    lines.push("  target directory is outside the session cwd: no extension-managed instructions");
    return;
  }
  if (!config.instructions.enabled) {
    lines.push("  instructions are disabled by configuration");
  }

  // Discovery reads candidate paths from the parent chain. A directory target is
  // represented by a child path because the chain always starts at its parent;
  // an instruction-file target uses its real path so it is excluded from its own
  // chain, matching the read path.
  const chainTarget = instructionTarget ?? path.join(targetDirectory, "stacked-context-explain");
  const candidates = await discoverInstructionChain(chainTarget, canonicalCwd);
  if (candidates.length === 0) {
    lines.push("  candidates: none");
    return;
  }
  lines.push("  candidates (outer to inner):");
  for (const candidate of candidates) {
    lines.push(
      `    ${candidate.native ? "native (excluded)" : "extension"}: ${candidate.selectedPath}`,
    );
    if (candidate.native) {
      continue;
    }
    lines.push(`      scope: ${candidate.scope}`);
    const snapshot = state.instructionState.known.get(instructionSourceId(candidate.selectedPath));
    if (snapshot === undefined) {
      lines.push("      snapshot: not captured yet; a successful read captures current content");
      continue;
    }
    lines.push(
      `      snapshot: hash ${snapshot.contentSha256}; ${snapshot.byteLength} bytes; revision ${snapshot.revision}; ${
        state.instructionState.visibleSourceIds.has(snapshot.sourceId)
          ? "visible"
          : "known but not visible (pruned or re-adds on the next relevant read)"
      }`,
    );
  }
  if (instructionTarget !== null) {
    lines.push("  direct instruction read: its own result is the visible representation");
  }
  lines.push(`  instruction generation: ${state.instructionState.generation}`);
}

async function appendRuleExplanation(
  lines: string[],
  state: OperationsState,
  workspaceRoot: string,
  targetDirectory: string,
  config: EffectiveConfig,
): Promise<void> {
  lines.push("Rules:");
  lines.push(`  bundle budget: ${config.rules.maxBundleBytes} bytes`);
  if (!config.rules.enabled) {
    lines.push("  rules are disabled by configuration");
  }
  const canonicalTarget = await resolveRulePath(targetDirectory);
  const scope = await ruleScopeForDirectory(workspaceRoot, canonicalTarget);
  if (scope === null) {
    lines.push("  target directory is outside the workspace: no rule scope");
    return;
  }
  const derivedRef = defaultScopeRef(scopeHashFor(scope));
  lines.push(`  scope: ${scope}`);
  lines.push(`  reference: ${derivedRef}`);
  lines.push(`  rule generation: ${state.ruleState.generation}`);

  const bundle = state.ruleState.activeByScope.get(scope);
  if (bundle === undefined) {
    lines.push("  activation: not active");
    lines.push(
      "  a successful read, write, edit, or ls target in this scope activates it; the cwd scope activates at session start",
    );
    const discovery = await discoverRulePack(workspaceRoot, scope, {
      additionalIgnorePaths: config.discovery.additionalIgnorePaths,
    });
    appendRuleSources(lines, discovery.sources);
    appendDiagnostics(lines, discovery.diagnostics);
    lines.push(
      `  recovery: after activation, pruned bodies are recoverable with stacked_context_rules scopeRef ${derivedRef}`,
    );
    return;
  }

  lines.push(
    `  activation: active; pointer ${hasRulePointerEmitted(state.ruleState, scope) ? "emitted" : "pending"}`,
  );
  lines.push(`  reference: ${bundle.scopeRef}`);
  lines.push(`  content hash: ${bundle.contentHash}`);
  lines.push(`  size: ${bundle.byteLength} bytes; revision ${bundle.revision}`);
  appendRuleSources(lines, bundle.sources);
  lines.push(
    `  recovery: pruned bodies are recoverable with stacked_context_rules scopeRef ${bundle.scopeRef}`,
  );
}

function appendRuleSources(
  lines: string[],
  sources: readonly { workspaceRelativePath: string; sourcePath: string }[],
): void {
  if (sources.length === 0) {
    lines.push("  effective sources: none");
    return;
  }
  lines.push("  effective sources:");
  for (const source of sources) {
    lines.push(`    ${source.workspaceRelativePath} (${source.sourcePath})`);
  }
}

function appendRecordedDiagnostics(lines: string[], state: OperationsState): void {
  lines.push("Recorded diagnostics:");
  let recorded = false;
  for (const resource of EXPLAIN_DIAGNOSTIC_RESOURCES) {
    const snapshot = latestDiagnosticSnapshot(state.diagnosticsState, resource);
    if (snapshot === undefined) {
      continue;
    }
    recorded = true;
    lines.push(`  ${resource} pass ${snapshot.reference} (generation ${snapshot.generation}):`);
    appendDiagnostics(lines, snapshot.diagnostics);
  }
  if (!recorded) {
    lines.push("  none recorded on this branch");
  }
}

function appendDiagnostics(
  lines: string[],
  diagnostics: readonly { level: string; code: string; message: string; sourcePath?: string }[],
): void {
  const shown = diagnostics.slice(0, 10);
  for (const diagnostic of shown) {
    const source = diagnostic.sourcePath === undefined ? "" : ` (${diagnostic.sourcePath})`;
    lines.push(`    [${diagnostic.level}] ${diagnostic.code}: ${diagnostic.message}${source}`);
  }
  const omitted = diagnostics.length - shown.length;
  if (omitted > 0) {
    lines.push(`    ${omitted} more diagnostic(s) omitted from this display.`);
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory();
  } catch {
    // A target that cannot be inspected is explained as a file path; the
    // command stays read-only and reports no filesystem failure of its own.
    return false;
  }
}

/**
 * Per-target detail that status deliberately summarizes: the standard Agent
 * Skills channels, the discovered skill roots, and every declared adapter
 * channel with its provenance. No raw layer value is printed here either.
 */
function appendAgentSkillsExplanation(
  lines: string[],
  config: EffectiveConfig,
  provenance: Record<string, string>,
  discovery: Awaited<ReturnType<typeof discoverSkillRoots>> | undefined,
): void {
  lines.push("Agent Skills and adapters:");
  for (const channel of AGENT_SKILLS_CHANNELS) {
    const field = `skills.agentSkills.${channel.key}`;
    const state = config.skills.agentSkills[channel.key] ? "on" : "off";
    lines.push(`  ${channel.label}: ${state} [${provenanceLabel(provenance[field] ?? "default")}]`);
  }
  if (discovery === undefined) {
    lines.push("  discovered roots: skipped (skills disabled)");
  } else if (discovery.skillPaths.length === 0) {
    lines.push("  discovered roots: none");
  } else {
    lines.push(`  discovered roots: ${discovery.skillPaths.length}`);
    for (const skillPath of discovery.skillPaths) {
      lines.push(`    ${skillPath}`);
    }
  }
  if (discovery !== undefined && discovery.diagnostics.length > 0) {
    // This pass is explain's own discovery, so its diagnostics must be visible
    // even when nothing recorded them on the branch yet.
    lines.push("  discovery diagnostics:");
    appendDiagnostics(lines, discovery.diagnostics);
  }

  const names = Object.keys(config.skills.adapters).sort();
  if (names.length === 0) {
    lines.push("  adapters: none declared");
    return;
  }
  for (const name of names) {
    const adapter = config.skills.adapters[name];
    if (adapter === undefined) {
      continue;
    }
    const global = describeAdapterChannel(
      adapter.global,
      `skills.adapters.${name}.global`,
      provenance,
    );
    const local = describeAdapterChannel(
      adapter.local,
      `skills.adapters.${name}.local`,
      provenance,
    );
    lines.push(`  adapter "${name}": global ${global}; local ${local}`);
  }
}

function describeAdapterChannel(
  value: string | null,
  field: string,
  provenance: Record<string, string>,
): string {
  const label = provenanceLabel(provenance[field] ?? "default");
  return `${value === null ? "disabled" : value} [${label}]`;
}
