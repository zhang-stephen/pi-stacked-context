export type ConfigLayer = "default" | "global" | "project";

export type DiagnosticLevel = "info" | "warning" | "error";

export interface Diagnostic {
  level: DiagnosticLevel;
  code: string;
  message: string;
  /** Configuration layer that owns the diagnosed value, when a layer applies. */
  layer?: ConfigLayer;
  sourcePath?: string;
  field?: string;
}

/** One adapter entry. Both channels are independent and may be disabled. */
export interface SkillAdapter {
  global: string | null;
  project: string | null;
}

export interface DiscoveryConfig {
  rootPatterns: string[];
  additionalIgnorePaths: string[];
}

/** The two standard Agent Skills directory switches. */
export interface AgentSkillsConfig {
  global: boolean;
  local: boolean;
}

export interface SkillsConfig {
  enabled: boolean;
  agentSkills: AgentSkillsConfig;
  adapters: Record<string, SkillAdapter>;
}

export interface InstructionsConfig {
  enabled: boolean;
  maxFileBytes: number;
  maxInjectionBytes: number;
  maxVisibleBytes: number;
}

export interface RulesConfig {
  enabled: boolean;
  maxBundleBytes: number;
}

export interface UiConfig {
  showStatus: boolean;
  showWarnings: boolean;
}

export interface EffectiveConfig {
  version: 1;
  discovery: DiscoveryConfig;
  skills: SkillsConfig;
  instructions: InstructionsConfig;
  rules: RulesConfig;
  ui: UiConfig;
}

/** Where an effective value came from, including the policy that overrode it. */
export type ConfigProvenance = ConfigLayer | "disabled-by-global" | "clamped" | "untrusted";

export interface LoadedConfiguration {
  config: EffectiveConfig;
  diagnostics: Diagnostic[];
  provenance: Record<string, ConfigProvenance>;
}

export interface Workspace {
  cwd: string;
  root: string;
  trusted: boolean;
  matchedRootPattern?: string;
}

/**
 * Normative status vocabulary for extension tool results. `budget_exceeded` is
 * the budget failure status: a resource is never truncated into a body that
 * claims to be complete.
 */
export type ResourceToolStatus =
  | "current"
  | "not-active"
  | "budget_exceeded"
  | "invalid-reference"
  | "invalid-input";
