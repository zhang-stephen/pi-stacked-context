import path from "node:path";
import { loadConfigurationDetail } from "../config/settings.js";
import { findWorkspaceRoot } from "../discovery/roots.js";
import type { InstructionState } from "../instructions/state.js";
import type { RuleState } from "../rules/state.js";
import {
  latestDiagnosticSnapshot,
  type DiagnosticResource,
  type DiagnosticsState,
} from "../shared/diagnostics.js";
import type { Diagnostic, EffectiveConfig } from "../shared/types.js";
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

/** Declared adapter names named before status switches to a remaining count. */
const STATUS_ADAPTER_NAME_LIMIT = 5;

/** Diagnostics shown per recorded pass in the compact status summary. */
const DIAGNOSTIC_SECTION_LIMIT = 3;

/** Diagnostics shown across every pass in the compact status summary. */
const DIAGNOSTIC_TOTAL_LIMIT = 9;

/** Fixed standard Agent Skills channels and their display labels. */
export const AGENT_SKILLS_CHANNELS = [
  { key: "global", label: "user directory (~/.agents/skills)" },
  { key: "local", label: "local directories (**/.agents/skills)" },
] as const;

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

/**
 * Compact operational summary. Effective values, raw layer values, and the
 * per-adapter channel table belong to explain, so status stays a short view of
 * workspace, trust, enablement, source counts, and bounded diagnostics.
 */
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
  lines.push(
    `Workspace: ${workspace.root}${
      workspace.matchedPattern === undefined
        ? " (no root marker; cwd is the root)"
        : ` (matched "${workspace.matchedPattern}")`
    }`,
  );
  lines.push(`Project trust: ${trusted ? "trusted" : "untrusted; project settings are ignored"}`);
  lines.push(
    `Resources: skills ${enabledLabel(config.skills.enabled)}; instructions ${enabledLabel(
      config.instructions.enabled,
    )}; rules ${enabledLabel(config.rules.enabled)}`,
  );

  const discovery = config.skills.enabled ? await discoverSkillRoots({ cwd, config }) : undefined;
  lines.push(
    `Agent Skills: ${
      config.skills.enabled
        ? AGENT_SKILLS_CHANNELS.map(
            (channel) =>
              `${channel.label} ${config.skills.agentSkills[channel.key] ? "on" : "off"}`,
          ).join("; ")
        : "not evaluated (skills discovery disabled)"
    }`,
  );
  lines.push(`Adapters: ${describeDeclaredAdapters(config)}`);
  lines.push(
    `Skills: ${
      discovery === undefined ? "disabled" : `${discovery.skillPaths.length} root(s) discovered`
    }`,
  );
  lines.push(
    `Instructions: ${state.instructionState.known.size} known source(s), ${state.instructionState.visibleSourceIds.size} visible`,
  );
  lines.push(
    `Rules: ${state.ruleState.activeByScope.size} active scope(s), ${activeRuleSourceCount(
      state.ruleState,
    )} source(s)`,
  );
  lines.push(`Notifications: showWarnings ${enabledLabel(config.ui.showWarnings)}`);

  lines.push("");
  appendDiagnosticSummaries(lines, {
    configuration: detail.diagnostics,
    skills: discovery?.diagnostics ?? [],
    skillsEnabled: discovery !== undefined,
    state,
  });
  return lines.join("\n");
}

function enabledLabel(enabled: boolean): string {
  return enabled ? "on" : "off";
}

function describeDeclaredAdapters(config: EffectiveConfig): string {
  const names = Object.keys(config.skills.adapters).sort();
  if (names.length === 0) {
    return "none declared";
  }
  const shown = names.slice(0, STATUS_ADAPTER_NAME_LIMIT);
  const remaining = names.length - shown.length;
  return `${shown.join(", ")}${remaining > 0 ? `, +${remaining} more` : ""} (${
    names.length
  } declared)`;
}

function activeRuleSourceCount(state: RuleState): number {
  let sources = 0;
  for (const bundle of state.activeByScope.values()) {
    sources += bundle.sources.length;
  }
  return sources;
}

interface DiagnosticSummaryInput {
  readonly configuration: readonly Diagnostic[];
  readonly skills: readonly Diagnostic[];
  readonly skillsEnabled: boolean;
  readonly state: OperationsState;
}

/**
 * Renders only actionable diagnostics, at most three per pass and nine in
 * total. Informational passes are reproducible from live state, so they are
 * omitted instead of becoming status noise.
 */
function appendDiagnosticSummaries(lines: string[], input: DiagnosticSummaryInput): void {
  const sections: { label: string; diagnostics: Diagnostic[] }[] = [
    { label: "configuration (current load)", diagnostics: actionable(input.configuration) },
  ];
  if (input.skillsEnabled) {
    sections.push({ label: "skills (current discovery)", diagnostics: actionable(input.skills) });
  }
  for (const resource of ["instructions", "rules"] as const) {
    const snapshot = latestDiagnosticSnapshot(input.state.diagnosticsState, resource);
    if (snapshot === undefined) {
      continue;
    }
    sections.push({
      label: `${resource} ${snapshot.reference} (generation ${snapshot.generation})`,
      diagnostics: actionable(snapshot.diagnostics),
    });
  }

  lines.push("Diagnostics:");
  const populated = sections.filter((section) => section.diagnostics.length > 0);
  if (populated.length === 0) {
    lines.push("  none actionable on this branch");
    return;
  }

  let shown = 0;
  let omitted = 0;
  for (const section of populated) {
    if (shown >= DIAGNOSTIC_TOTAL_LIMIT) {
      omitted += section.diagnostics.length;
      continue;
    }
    const budget = Math.min(DIAGNOSTIC_SECTION_LIMIT, DIAGNOSTIC_TOTAL_LIMIT - shown);
    const visible = section.diagnostics.slice(0, budget);
    lines.push(`  ${section.label}:`);
    for (const diagnostic of visible) {
      lines.push(formatDiagnostic(diagnostic, "    "));
      shown += 1;
    }
    omitted += section.diagnostics.length - visible.length;
  }
  if (omitted > 0) {
    lines.push(`  ${omitted} more diagnostic(s) omitted from this summary.`);
  }
  lines.push("  Run /stacked-context explain <path> for recorded detail.");
}

function actionable(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.level !== "info");
}

function formatDiagnostic(diagnostic: Diagnostic, indent: string): string {
  const source = diagnostic.sourcePath === undefined ? "" : ` (${diagnostic.sourcePath})`;
  return `${indent}[${diagnostic.level}] ${diagnostic.code}: ${diagnostic.message}${source}`;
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
  "skills",
  "instructions",
  "rules",
];
