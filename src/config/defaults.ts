import type { EffectiveConfig, SkillAdapter } from "../shared/types.js";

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

export const DEFAULT_AGENT_SKILLS = { global: true, local: true };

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

/**
 * Raw adapter defaults. `global` values keep their documented `$HOME` and
 * `${VAR:-default}` forms; they are expanded during discovery, not here.
 */
export const DEFAULT_ADAPTERS: Record<string, SkillAdapter> = {
  agents: { global: "$HOME/.agents", project: "**/.agents" },
  claude: { global: "$HOME/.claude", project: "**/.claude" },
  opencode: { global: "$HOME/.config/opencode", project: "**/.opencode" },
  // biome-ignore lint/suspicious/noTemplateCurlyInString: raw default keeps the documented environment form.
  dsh: { global: "${DSH_HOME:-~/.dsh}", project: "**/.dsh" },
};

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
      adapters: cloneAdapters(DEFAULT_ADAPTERS),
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
      showStatus: true,
      showWarnings: true,
    },
  };
}

function cloneAdapters(adapters: Record<string, SkillAdapter>): Record<string, SkillAdapter> {
  const cloned: Record<string, SkillAdapter> = {};
  for (const [name, adapter] of Object.entries(adapters)) {
    cloned[name] = { global: adapter.global, project: adapter.project };
  }
  return cloned;
}

/** The zero-configuration effective settings, used as the merge base. */
export const defaults: EffectiveConfig = createDefaultConfig();
