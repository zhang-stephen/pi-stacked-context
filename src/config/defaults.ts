import type { AgentSkillsConfig, EffectiveConfig } from "../shared/types.js";

export const CONFIG_VERSION = 1;

/** Schema-level budget bounds. Values outside this range are rejected or clamped. */
export const BUDGET_MIN_BYTES = 1;
export const BUDGET_MAX_BYTES = 1048576;

export const DEFAULT_ROOT_PATTERNS = [".git", ".repo"];

/**
 * Fixed standard Agent Skills locations. The Agent Skills convention defines
 * skill contents, not a mandatory installation directory; these two paths are
 * the cross-client conventions documented by its client guidance.
 */
export const AGENT_SKILLS_GLOBAL_DIRECTORY = "$HOME/.agents";
export const AGENT_SKILLS_LOCAL_PATTERN = "**/.agents";

export const DEFAULT_AGENT_SKILLS: AgentSkillsConfig = { global: true, local: true };

/**
 * Built-in scan ignores. Additional ignore settings are appended and cannot
 * remove these entries.
 */
export const BUILT_IN_IGNORE_PATHS = [
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "coverage",
  ".next",
  ".turbo",
];

export function createDefaultConfig(): EffectiveConfig {
  return {
    version: CONFIG_VERSION,
    discovery: {
      rootPatterns: [...DEFAULT_ROOT_PATTERNS],
      additionalIgnorePaths: [],
    },
    skills: {
      enabled: true,
      agentSkills: { ...DEFAULT_AGENT_SKILLS },
      adapters: {},
    },
    instructions: {
      enabled: true,
      maxFileBytes: 32768,
      maxInjectionBytes: 65536,
      maxVisibleBytes: 65536,
    },
    rules: {
      enabled: true,
      maxBundleBytes: 65536,
    },
    ui: {
      showWarnings: true,
    },
  };
}

/** The zero-configuration effective settings, used as the merge base. */
export const defaults: EffectiveConfig = createDefaultConfig();
