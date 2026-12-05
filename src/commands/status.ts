import path from "node:path";
import { loadConfigurationDetail, type LoadedConfigurationDetail } from "../config/settings.js";
import type { ConfigurationLayer } from "../config/schema.js";
import { findWorkspaceRoot } from "../discovery/roots.js";
import type { InstructionState } from "../instructions/state.js";
import { hasRulePointerEmitted, type RuleState } from "../rules/state.js";
import {
  latestDiagnosticSnapshot,
  type DiagnosticResource,
  type DiagnosticsState,
} from "../shared/diagnostics.js";
import type { EffectiveConfig } from "../shared/types.js";
import { discoverSkillRoots } from "../skills/discover.js";

/** Resource state that read-only operational commands may inspect. */
export interface OperationsState {
  readonly instructionState: InstructionState;
  readonly ruleState: RuleState;
  readonly diagnosticsState: DiagnosticsState;
}

/** The command and event context subset status and explain need. */
export interface OperationsContext {
  readonly cwd: string;
  isProjectTrusted(): boolean;
}

const DIAGNOSTIC_DISPLAY_LIMIT = 20;

const PROVENANCE_LABELS: Record<string, string> = {
  default: "Default",
  global: "Global",
  project: "Project",
  "disabled-by-global": "Disabled by global policy",
  clamped: "Clamped by budget policy",
  untrusted: "Ignored because project is untrusted",
};

/**
 * A session cwd arrives from Pi, but a missing or blank value must never make a
 * command throw or read an unrelated process directory.
 */
export function resolveSessionCwd(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) {
    return null;
  }
  return path.resolve(value);
}

export function provenanceLabel(provenance: string): string {
  return PROVENANCE_LABELS[provenance] ?? provenance;
}

export async function buildStatusReport(
  ctx: OperationsContext,
  state: OperationsState,
): Promise<string> {
  const lines: string[] = ["Stacked context status"];
  const cwd = resolveSessionCwd(ctx.cwd);
  if (cwd === null) {
    lines.push("Session cwd: unavailable; disk discovery is skipped.");
    return lines.join("\n");
  }

  const trusted = ctx.isProjectTrusted();
  const detail = await loadConfigurationDetail(ctx, cwd);
  const { config } = detail;
  const workspace = await findWorkspaceRoot(cwd, config.discovery.rootPatterns);

  lines.push(`Session cwd: ${cwd}`);
  lines.push(`Project trust: ${trusted ? "trusted" : "untrusted"}`);
  lines.push(
    `Workspace root: ${workspace.root}${
      workspace.matchedPattern === undefined
        ? " (no root marker; cwd is the root)"
        : ` (matched "${workspace.matchedPattern}")`
    }`,
  );
  lines.push(
    `Global settings: ${detail.paths.global} ${
      detail.present.global ? "[loaded]" : "[not present; Default]"
    }`,
  );
  lines.push(
    `Project settings: ${detail.paths.project} [${
      trusted
        ? detail.present.project
          ? "loaded"
          : "not present; Default"
        : provenanceLabel("untrusted")
    }]`,
  );

  lines.push("");
  lines.push("Effective configuration and provenance:");
  for (const field of Object.keys(detail.provenance).sort()) {
    const value = readEffectiveValue(config, field);
    const provenance = detail.provenance[field] ?? "default";
    const clamped = detail.diagnostics.some(
      (diagnostic) => diagnostic.code === "budget-clamped" && diagnostic.field === field,
    );
    const label = clamped
      ? `${provenanceLabel(provenance)}; ${provenanceLabel("clamped")}`
      : provenanceLabel(provenance);
    lines.push(`  ${field}: ${formatValue(value)} [${label}]`);
  }

  lines.push("");
  lines.push(...describeAdapters(detail, config, trusted));
  lines.push("");
  await appendSkillsSection(lines, cwd, workspace, config);
  lines.push("");
  appendInstructionsSection(lines, state.instructionState, config);
  lines.push("");
  appendRulesSection(lines, state.ruleState, config);
  lines.push("");
  appendUiSection(lines, config, detail.provenance);

  const currentDiagnostics = [...detail.diagnostics];
  lines.push("");
  lines.push("Diagnostics:");
  const rendered = appendDiagnostics(lines, currentDiagnostics);
  if (rendered === 0) {
    lines.push("  none in the latest configuration load");
  }
  for (const resource of ["configuration", "skills", "instructions", "rules"] as const) {
    const snapshot = latestDiagnosticSnapshot(state.diagnosticsState, resource);
    if (snapshot === undefined) {
      continue;
    }
    lines.push(
      `  last ${resource} pass ${snapshot.reference} (generation ${snapshot.generation}):`,
    );
    appendDiagnostics(lines, snapshot.diagnostics);
  }
  return lines.join("\n");
}

function describeAdapters(
  detail: LoadedConfigurationDetail,
  config: EffectiveConfig,
  trusted: boolean,
): string[] {
  const lines: string[] = ["Skill adapters:"];
  const rawGlobal = readAdapterValues(detail.layers.global);
  const rawProject = trusted ? readAdapterValues(detail.layers.project) : null;
  for (const name of Object.keys(config.skills.adapters).sort()) {
    const effective = config.skills.adapters[name];
    if (effective === undefined) {
      continue;
    }
    const globalValue = effective.global === null ? "disabled" : effective.global;
    const projectValue = effective.project === null ? "disabled" : effective.project;
    lines.push(`  ${name}:`);
    lines.push(`    global: ${globalValue} [raw ${rawAdapterValue(rawGlobal, name, "global")}]`);
    lines.push(
      `    project: ${projectValue} [${
        rawProject === null
          ? provenanceLabel("untrusted")
          : `raw ${rawAdapterValue(rawProject, name, "project")}`
      }]`,
    );
  }
  return lines;
}

function readAdapterValues(
  layer: ConfigurationLayer,
): Record<string, { global?: string | null; project?: string | null }> {
  return layer.skills?.adapters ?? {};
}

function rawAdapterValue(
  values: Record<string, { global?: string | null; project?: string | null }>,
  name: string,
  channel: "global" | "project",
): string {
  const value = values[name]?.[channel];
  if (value === undefined) {
    return "inherited";
  }
  return value === null ? "disabled" : value;
}

async function appendSkillsSection(
  lines: string[],
  cwd: string,
  workspace: { root: string; matchedPattern?: string },
  config: EffectiveConfig,
): Promise<void> {
  const discovery = await discoverSkillRoots({ cwd, config });
  lines.push(`Skills: ${config.skills.enabled ? "enabled" : "disabled"}`);
  lines.push(`  scan root: ${workspace.root}`);
  if (discovery.skillPaths.length === 0) {
    lines.push("  skill roots: none");
  } else {
    lines.push("  skill roots:");
    for (const skillPath of discovery.skillPaths) {
      lines.push(`    ${skillPath}`);
    }
  }
  lines.push(`  discovery time: ${discovery.durationMs.toFixed(1)} ms`);
  appendDiagnostics(lines, discovery.diagnostics);
}

function appendInstructionsSection(
  lines: string[],
  state: InstructionState,
  config: EffectiveConfig,
): void {
  lines.push(`Instructions: ${config.instructions.enabled ? "enabled" : "disabled"}`);
  lines.push(
    `  budgets: file ${config.instructions.maxFileBytes} bytes; addition ${config.instructions.maxInjectionBytes} bytes; visible ${config.instructions.maxVisibleBytes} bytes`,
  );
  lines.push(`  generation: ${state.generation}`);
  let visibleBytes = 0;
  const snapshots = [...state.known.values()].sort((left, right) =>
    left.sourcePath < right.sourcePath ? -1 : left.sourcePath > right.sourcePath ? 1 : 0,
  );
  if (snapshots.length === 0) {
    lines.push("  known snapshots: none");
    return;
  }
  lines.push("  known snapshots:");
  for (const snapshot of snapshots) {
    const visible = state.visibleSourceIds.has(snapshot.sourceId);
    if (visible) {
      visibleBytes += snapshot.byteLength;
    }
    lines.push(
      `    ${snapshot.sourcePath} [scope ${snapshot.scope}; ${snapshot.byteLength} bytes; hash ${snapshot.contentSha256}; revision ${snapshot.revision}; ${
        visible ? "visible" : "pruned or not yet visible"
      }]`,
    );
  }
  lines.push(`  visible extension bytes: ${visibleBytes}`);
}

function appendRulesSection(lines: string[], state: RuleState, config: EffectiveConfig): void {
  lines.push(`Rules: ${config.rules.enabled ? "enabled" : "disabled"}`);
  lines.push(`  bundle budget: ${config.rules.maxBundleBytes} bytes`);
  lines.push(`  generation: ${state.generation}`);
  if (state.activeByScope.size === 0) {
    lines.push("  active scopes: none");
    return;
  }
  lines.push("  active scopes:");
  for (const scope of [...state.activeByScope.keys()].sort()) {
    const bundle = state.activeByScope.get(scope);
    if (bundle === undefined) {
      continue;
    }
    lines.push(
      `    ${scope} [ref ${bundle.scopeRef}; hash ${bundle.contentHash}; ${bundle.byteLength} bytes; ${bundle.sources.length} source(s); revision ${bundle.revision}; pointer ${
        hasRulePointerEmitted(state, scope) ? "emitted" : "pending"
      }]`,
    );
  }
}

function appendUiSection(
  lines: string[],
  config: EffectiveConfig,
  provenance: Record<string, string>,
): void {
  lines.push(
    `UI: showStatus ${formatValue(config.ui.showStatus)} [${provenanceLabel(
      provenance["ui.showStatus"] ?? "default",
    )}]; showWarnings ${formatValue(config.ui.showWarnings)} [${provenanceLabel(
      provenance["ui.showWarnings"] ?? "default",
    )}]`,
  );
}

/** Appends at most the display limit and states how many were omitted. */
function appendDiagnostics(
  lines: string[],
  diagnostics: readonly { level: string; code: string; message: string; sourcePath?: string }[],
): number {
  const shown = diagnostics.slice(0, DIAGNOSTIC_DISPLAY_LIMIT);
  for (const diagnostic of shown) {
    const source = diagnostic.sourcePath === undefined ? "" : ` (${diagnostic.sourcePath})`;
    lines.push(`  [${diagnostic.level}] ${diagnostic.code}: ${diagnostic.message}${source}`);
  }
  const omitted = diagnostics.length - shown.length;
  if (omitted > 0) {
    lines.push(`  ${omitted} more diagnostic(s) omitted from this display.`);
  }
  return diagnostics.length;
}

/** Reads a dotted effective value for the status table. */
function readEffectiveValue(config: EffectiveConfig, dotted: string): unknown {
  let current: unknown = config;
  for (const segment of dotted.split(".")) {
    if (typeof current !== "object" || current === null || !(segment in current)) {
      return "(unset)";
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export function formatValue(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "(unset)";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value) ?? "(unset)";
}

/** Resource names used by explain's recorded-diagnostics section. */
export const EXPLAIN_DIAGNOSTIC_RESOURCES: readonly DiagnosticResource[] = [
  "configuration",
  "instructions",
  "rules",
];
