import { workspaceRelativePatternProblem } from "../discovery/paths.js";
import { rootPatternProblem } from "../discovery/roots.js";
import { createDiagnostic } from "../shared/diagnostics.js";
import type {
  ConfigLayer,
  ConfigProvenance,
  Diagnostic,
  EffectiveConfig,
  LoadedConfiguration,
  SkillAdapter,
} from "../shared/types.js";
import { BUDGET_MAX_BYTES, BUDGET_MIN_BYTES, CONFIG_VERSION } from "./defaults.js";

const KNOWN_SECTIONS = ["discovery", "skills", "instructions", "rules", "ui"];
const KNOWN_TOP_LEVEL_KEYS = ["version", ...KNOWN_SECTIONS];
const UNSAFE_ADAPTER_NAMES = new Set(["__proto__", "prototype", "constructor"]);
const RESERVED_ADAPTER_NAMES = new Set(["agents", "agentSkills"]);
const CHANNELS = ["global", "local"] as const;

/**
 * Portable adapter name grammar. A name is one literal object key, so dots,
 * brackets, whitespace, control characters, and separators are rejected before
 * they can become nested settings paths.
 */
export const ADAPTER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** True when an adapter name matches the portable literal-key grammar. */
export function isValidAdapterName(name: string): boolean {
  return ADAPTER_NAME_PATTERN.test(name);
}

/** Why a name cannot be declared as an adapter, or null when the name is valid. */
export function adapterNameProblem(name: string): string | null {
  if (name.length === 0) {
    return "Enter an adapter name.";
  }
  if (UNSAFE_ADAPTER_NAMES.has(name)) {
    return `Adapter name "${name}" is not allowed; choose another name.`;
  }
  if (RESERVED_ADAPTER_NAMES.has(name)) {
    return name === "agents"
      ? '"agents" is reserved; use skills.agentSkills for the standard locations or a differently named adapter for a nonstandard location.'
      : '"agentSkills" is reserved; use the skills.agentSkills switches instead.';
  }
  if (!ADAPTER_NAME_PATTERN.test(name)) {
    return "Use ^[A-Za-z0-9][A-Za-z0-9_-]*$ so the name stays one literal settings key.";
  }
  return null;
}

/** True when an adapter name can be declared and edited in the settings dialog. */
export function isDeclarableAdapterName(name: string): boolean {
  return adapterNameProblem(name) === null;
}

export interface AdapterLayer {
  global?: string | null;
  local?: string | null;
}

export interface AgentSkillsLayer {
  global?: boolean;
  local?: boolean;
}

export interface DiscoveryLayer {
  rootPatterns?: string[];
  additionalIgnorePaths?: string[];
}

export interface SkillsLayer {
  enabled?: boolean;
  agentSkills?: AgentSkillsLayer;
  adapters?: Record<string, AdapterLayer>;
}

export interface InstructionsLayer {
  enabled?: boolean;
  maxFileBytes?: number;
  maxInjectionBytes?: number;
  maxVisibleBytes?: number;
}

export interface RulesLayer {
  enabled?: boolean;
  maxBundleBytes?: number;
}

export interface UiLayer {
  showWarnings?: boolean;
}

/** A single validated settings layer. Absent fields mean "inherit". */
export interface ConfigurationLayer {
  version?: 1;
  discovery?: DiscoveryLayer;
  skills?: SkillsLayer;
  instructions?: InstructionsLayer;
  rules?: RulesLayer;
  ui?: UiLayer;
}

export interface ParsedConfigurationLayer {
  readonly layer: ConfigurationLayer;
  readonly diagnostics: Diagnostic[];
}

/** Settings files that produced the merged layers, when they are known. */
export interface ConfigurationSources {
  readonly global?: string | undefined;
  readonly project?: string | undefined;
}

/**
 * Validates one raw settings layer. Field-level isolation matters: an invalid
 * field is dropped with a diagnostic while unrelated valid fields keep their
 * values.
 */
export function parseConfigurationLayer(
  data: Record<string, unknown> | null,
  scope: ConfigLayer,
  sourcePath?: string,
): ParsedConfigurationLayer {
  const diagnostics: Diagnostic[] = [];
  if (data === null) {
    return { layer: {}, diagnostics };
  }
  if ("version" in data && data.version !== CONFIG_VERSION) {
    diagnostics.push(
      createDiagnostic(
        "error",
        "unsupported-version",
        `${scope} settings declare version ${String(data.version)}; only version ${CONFIG_VERSION} is supported, so this layer is ignored.`,
        { sourcePath, field: "version" },
      ),
    );
    return { layer: {}, diagnostics };
  }

  for (const key of Object.keys(data)) {
    if (!KNOWN_TOP_LEVEL_KEYS.includes(key)) {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unknown-field",
          `Unknown ${scope} setting "${key}" was ignored.`,
          {
            sourcePath,
            field: key,
          },
        ),
      );
    }
  }

  const layer: ConfigurationLayer = {};
  const discovery = parseDiscoverySection(data.discovery, scope, sourcePath, diagnostics);
  if (discovery !== undefined) {
    layer.discovery = discovery;
  }
  const skills = parseSkillsSection(data.skills, scope, sourcePath, diagnostics);
  if (skills !== undefined) {
    layer.skills = skills;
  }
  const instructions = parseInstructionsSection(data.instructions, scope, sourcePath, diagnostics);
  if (instructions !== undefined) {
    layer.instructions = instructions;
  }
  const rules = parseRulesSection(data.rules, scope, sourcePath, diagnostics);
  if (rules !== undefined) {
    layer.rules = rules;
  }
  const ui = parseUiSection(data.ui, scope, sourcePath, diagnostics);
  if (ui !== undefined) {
    layer.ui = ui;
  }
  return { layer, diagnostics };
}

/**
 * Merges validated layers into the effective configuration and records where
 * every value came from. Budgets select the smallest value, feature switches
 * require global and project consent, and ui settings stay global-only.
 */
export function mergeConfigurationLayers(
  base: EffectiveConfig,
  globalLayer: ConfigurationLayer,
  projectLayer: ConfigurationLayer,
  trusted: boolean,
  sources: ConfigurationSources = {},
): LoadedConfiguration {
  const diagnostics: Diagnostic[] = [];
  const provenance: Record<string, ConfigProvenance> = {};
  const project = trusted ? projectLayer : {};

  const additionalGlobal = globalLayer.discovery?.additionalIgnorePaths ?? [];
  const additionalProject = project.discovery?.additionalIgnorePaths ?? [];
  const rootPatterns = [
    ...resolveReplacement(
      "discovery.rootPatterns",
      base.discovery.rootPatterns,
      globalLayer.discovery?.rootPatterns,
      project.discovery?.rootPatterns,
      provenance,
    ),
  ];
  provenance["discovery.additionalIgnorePaths"] =
    additionalProject.length > 0 ? "project" : additionalGlobal.length > 0 ? "global" : "default";

  const adapters = mergeAdapters(base, globalLayer, project, provenance);

  const config: EffectiveConfig = {
    version: base.version,
    discovery: {
      rootPatterns,
      additionalIgnorePaths: [
        ...base.discovery.additionalIgnorePaths,
        ...additionalGlobal,
        ...additionalProject,
      ],
    },
    skills: {
      enabled: resolveSwitch(
        "skills.enabled",
        base.skills.enabled,
        globalLayer.skills?.enabled,
        project.skills?.enabled,
        provenance,
      ),
      agentSkills: {
        global: resolveSwitch(
          "skills.agentSkills.global",
          base.skills.agentSkills.global,
          globalLayer.skills?.agentSkills?.global,
          project.skills?.agentSkills?.global,
          provenance,
        ),
        local: resolveSwitch(
          "skills.agentSkills.local",
          base.skills.agentSkills.local,
          globalLayer.skills?.agentSkills?.local,
          project.skills?.agentSkills?.local,
          provenance,
        ),
      },
      adapters,
    },
    instructions: {
      enabled: resolveSwitch(
        "instructions.enabled",
        base.instructions.enabled,
        globalLayer.instructions?.enabled,
        project.instructions?.enabled,
        provenance,
      ),
      maxFileBytes: resolveBudget(
        "instructions.maxFileBytes",
        base.instructions.maxFileBytes,
        globalLayer.instructions?.maxFileBytes,
        project.instructions?.maxFileBytes,
        provenance,
        diagnostics,
        sources,
      ),
      maxInjectionBytes: resolveBudget(
        "instructions.maxInjectionBytes",
        base.instructions.maxInjectionBytes,
        globalLayer.instructions?.maxInjectionBytes,
        project.instructions?.maxInjectionBytes,
        provenance,
        diagnostics,
        sources,
      ),
      maxVisibleBytes: resolveBudget(
        "instructions.maxVisibleBytes",
        base.instructions.maxVisibleBytes,
        globalLayer.instructions?.maxVisibleBytes,
        project.instructions?.maxVisibleBytes,
        provenance,
        diagnostics,
        sources,
      ),
    },
    rules: {
      enabled: resolveSwitch(
        "rules.enabled",
        base.rules.enabled,
        globalLayer.rules?.enabled,
        project.rules?.enabled,
        provenance,
      ),
      maxBundleBytes: resolveBudget(
        "rules.maxBundleBytes",
        base.rules.maxBundleBytes,
        globalLayer.rules?.maxBundleBytes,
        project.rules?.maxBundleBytes,
        provenance,
        diagnostics,
        sources,
      ),
    },
    ui: {
      showWarnings: resolveGlobalOnlyBoolean(
        "ui.showWarnings",
        base.ui.showWarnings,
        globalLayer.ui?.showWarnings,
        project.ui?.showWarnings,
        provenance,
        diagnostics,
        sources,
      ),
    },
  };

  return { config, diagnostics, provenance };
}

function parseDiscoverySection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): DiscoveryLayer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} discovery must be an object.`, {
        sourcePath,
        field: "discovery",
      }),
    );
    return undefined;
  }
  const section: DiscoveryLayer = {};
  for (const key of Object.keys(raw)) {
    if (key !== "rootPatterns" && key !== "additionalIgnorePaths") {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unknown-field",
          `Unknown ${scope} setting "discovery.${key}".`,
          {
            sourcePath,
            field: `discovery.${key}`,
          },
        ),
      );
    }
  }
  if ("rootPatterns" in raw) {
    const patterns = readStringArray(raw.rootPatterns);
    if (patterns === null) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "invalid-type",
          `discovery.rootPatterns must be an array of strings.`,
          {
            sourcePath,
            field: "discovery.rootPatterns",
          },
        ),
      );
    } else {
      const problem = patterns.find((pattern) => rootPatternProblem(pattern) !== null);
      if (problem === undefined) {
        section.rootPatterns = patterns;
      } else {
        diagnostics.push(
          createDiagnostic(
            "error",
            "unsafe-pattern",
            `discovery.rootPatterns entry "${problem}" is not a safe workspace marker; the inherited list is used.`,
            { sourcePath, field: "discovery.rootPatterns" },
          ),
        );
      }
    }
  }
  if ("additionalIgnorePaths" in raw) {
    const patterns = readStringArray(raw.additionalIgnorePaths);
    if (patterns === null) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "invalid-type",
          `discovery.additionalIgnorePaths must be an array of strings.`,
          { sourcePath, field: "discovery.additionalIgnorePaths" },
        ),
      );
    } else {
      const problem = patterns.find((pattern) => workspaceRelativePatternProblem(pattern) !== null);
      if (problem === undefined) {
        section.additionalIgnorePaths = patterns;
      } else {
        diagnostics.push(
          createDiagnostic(
            "error",
            "unsafe-pattern",
            `discovery.additionalIgnorePaths entry "${problem}" must be workspace relative; the field is ignored.`,
            { sourcePath, field: "discovery.additionalIgnorePaths" },
          ),
        );
      }
    }
  }
  return section;
}

function parseSkillsSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): SkillsLayer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} skills must be an object.`, {
        sourcePath,
        field: "skills",
      }),
    );
    return undefined;
  }
  const section: SkillsLayer = {};
  for (const key of Object.keys(raw)) {
    if (key !== "enabled" && key !== "agentSkills" && key !== "adapters") {
      diagnostics.push(
        createDiagnostic("warning", "unknown-field", `Unknown ${scope} setting "skills.${key}".`, {
          sourcePath,
          field: `skills.${key}`,
        }),
      );
    }
  }
  const enabled = readBoolean(raw, "enabled", "skills.enabled", scope, sourcePath, diagnostics);
  if (enabled !== undefined) {
    section.enabled = enabled;
  }
  if ("agentSkills" in raw) {
    const agentSkills = parseAgentSkillsSection(raw.agentSkills, scope, sourcePath, diagnostics);
    if (agentSkills !== undefined) {
      section.agentSkills = agentSkills;
    }
  }
  if ("adapters" in raw) {
    const adapters = parseAdaptersSection(raw.adapters, scope, sourcePath, diagnostics);
    if (adapters !== undefined) {
      section.adapters = adapters;
    }
  }
  return section;
}

function parseAgentSkillsSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): AgentSkillsLayer | undefined {
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} skills.agentSkills must be an object.`, {
        sourcePath,
        field: "skills.agentSkills",
      }),
    );
    return undefined;
  }
  const section: AgentSkillsLayer = {};
  for (const key of Object.keys(raw)) {
    if (key !== "global" && key !== "local") {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unknown-field",
          `Unknown ${scope} setting "skills.agentSkills.${key}".`,
          { sourcePath, field: `skills.agentSkills.${key}` },
        ),
      );
    }
  }
  for (const channel of CHANNELS) {
    const enabled = readBoolean(
      raw,
      channel,
      `skills.agentSkills.${channel}`,
      scope,
      sourcePath,
      diagnostics,
    );
    if (enabled !== undefined) {
      section[channel] = enabled;
    }
  }
  return section;
}

function parseAdaptersSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): Record<string, AdapterLayer> | undefined {
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} skills.adapters must be an object.`, {
        sourcePath,
        field: "skills.adapters",
      }),
    );
    return undefined;
  }
  const adapters: Record<string, AdapterLayer> = {};
  for (const [name, rawAdapter] of Object.entries(raw)) {
    if (UNSAFE_ADAPTER_NAMES.has(name)) {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unsafe-adapter-name",
          `Adapter name "${name}" is reserved and was ignored.`,
          { sourcePath, field: `skills.adapters.${name}` },
        ),
      );
      continue;
    }
    if (RESERVED_ADAPTER_NAMES.has(name)) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "reserved-adapter-name",
          name === "agents"
            ? `${scope} adapter name "agents" is reserved; use skills.agentSkills for the standard locations or a differently named adapter for a nonstandard location.`
            : `${scope} adapter name "agentSkills" is reserved; use the skills.agentSkills switches instead.`,
          { sourcePath, field: `skills.adapters.${name}` },
        ),
      );
      continue;
    }
    if (!isValidAdapterName(name)) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "invalid-adapter-name",
          `${scope} adapter name "${name}" is invalid; use ^[A-Za-z0-9][A-Za-z0-9_-]*$ so the name stays one literal settings key.`,
          { sourcePath, field: `skills.adapters.${name}` },
        ),
      );
      continue;
    }
    if (rawAdapter === null) {
      adapters[name] = { global: null, local: null };
      continue;
    }
    if (!isPlainRecord(rawAdapter)) {
      diagnostics.push(
        createDiagnostic(
          "error",
          "invalid-adapter",
          `${scope} adapter "${name}" must be an object or null.`,
          {
            sourcePath,
            field: `skills.adapters.${name}`,
          },
        ),
      );
      continue;
    }
    for (const key of Object.keys(rawAdapter)) {
      if (key === "global" || key === "local") {
        continue;
      }
      if (key === "project") {
        diagnostics.push(
          createDiagnostic(
            "error",
            "unsupported-field",
            `${scope} setting "skills.adapters.${name}.project" is no longer supported; use "local" for workspace-relative patterns.`,
            { sourcePath, field: `skills.adapters.${name}.project` },
          ),
        );
        continue;
      }
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unknown-field",
          `Unknown ${scope} setting "skills.adapters.${name}.${key}".`,
          { sourcePath, field: `skills.adapters.${name}.${key}` },
        ),
      );
    }
    const adapter: AdapterLayer = {};
    for (const channel of CHANNELS) {
      if (!(channel in rawAdapter)) {
        continue;
      }
      const field = `skills.adapters.${name}.${channel}`;
      const value = rawAdapter[channel];
      if (value === null) {
        adapter[channel] = null;
        continue;
      }
      if (typeof value !== "string") {
        diagnostics.push(
          createDiagnostic("error", "invalid-type", `${field} must be a string or null.`, {
            sourcePath,
            field,
          }),
        );
        continue;
      }
      const trimmed = value.trim();
      if (trimmed.length === 0) {
        adapter[channel] = null;
        continue;
      }
      if (trimmed.includes("\0")) {
        diagnostics.push(
          createDiagnostic("error", "unsafe-pattern", `${field} must not contain NUL bytes.`, {
            sourcePath,
            field,
          }),
        );
        continue;
      }
      if (channel === "local") {
        const problem = workspaceRelativePatternProblem(trimmed);
        if (problem !== null) {
          diagnostics.push(
            createDiagnostic(
              "error",
              "unsafe-pattern",
              `${field} "${trimmed}" must be a workspace-relative glob: ${problem}.`,
              { sourcePath, field },
            ),
          );
          continue;
        }
      }
      adapter[channel] = trimmed;
    }
    if (Object.keys(adapter).length > 0) {
      adapters[name] = adapter;
    }
  }
  return adapters;
}

function parseInstructionsSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): InstructionsLayer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} instructions must be an object.`, {
        sourcePath,
        field: "instructions",
      }),
    );
    return undefined;
  }
  const section: InstructionsLayer = {};
  for (const key of Object.keys(raw)) {
    if (!["enabled", "maxFileBytes", "maxInjectionBytes", "maxVisibleBytes"].includes(key)) {
      diagnostics.push(
        createDiagnostic(
          "warning",
          "unknown-field",
          `Unknown ${scope} setting "instructions.${key}".`,
          { sourcePath, field: `instructions.${key}` },
        ),
      );
    }
  }
  const enabled = readBoolean(
    raw,
    "enabled",
    "instructions.enabled",
    scope,
    sourcePath,
    diagnostics,
  );
  if (enabled !== undefined) {
    section.enabled = enabled;
  }
  const maxFileBytes = readBudget(
    raw,
    "maxFileBytes",
    "instructions",
    scope,
    sourcePath,
    diagnostics,
  );
  if (maxFileBytes !== undefined) {
    section.maxFileBytes = maxFileBytes;
  }
  const maxInjectionBytes = readBudget(
    raw,
    "maxInjectionBytes",
    "instructions",
    scope,
    sourcePath,
    diagnostics,
  );
  if (maxInjectionBytes !== undefined) {
    section.maxInjectionBytes = maxInjectionBytes;
  }
  const maxVisibleBytes = readBudget(
    raw,
    "maxVisibleBytes",
    "instructions",
    scope,
    sourcePath,
    diagnostics,
  );
  if (maxVisibleBytes !== undefined) {
    section.maxVisibleBytes = maxVisibleBytes;
  }
  return section;
}

function parseRulesSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): RulesLayer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} rules must be an object.`, {
        sourcePath,
        field: "rules",
      }),
    );
    return undefined;
  }
  const section: RulesLayer = {};
  for (const key of Object.keys(raw)) {
    if (key !== "enabled" && key !== "maxBundleBytes") {
      diagnostics.push(
        createDiagnostic("warning", "unknown-field", `Unknown ${scope} setting "rules.${key}".`, {
          sourcePath,
          field: `rules.${key}`,
        }),
      );
    }
  }
  const enabled = readBoolean(raw, "enabled", "rules.enabled", scope, sourcePath, diagnostics);
  if (enabled !== undefined) {
    section.enabled = enabled;
  }
  const maxBundleBytes = readBudget(raw, "maxBundleBytes", "rules", scope, sourcePath, diagnostics);
  if (maxBundleBytes !== undefined) {
    section.maxBundleBytes = maxBundleBytes;
  }
  return section;
}

function parseUiSection(
  raw: unknown,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): UiLayer | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!isPlainRecord(raw)) {
    diagnostics.push(
      createDiagnostic("error", "invalid-type", `${scope} ui must be an object.`, {
        sourcePath,
        field: "ui",
      }),
    );
    return undefined;
  }
  const section: UiLayer = {};
  for (const key of Object.keys(raw)) {
    if (key !== "showWarnings") {
      diagnostics.push(
        createDiagnostic("warning", "unknown-field", `Unknown ${scope} setting "ui.${key}".`, {
          sourcePath,
          field: `ui.${key}`,
        }),
      );
    }
  }
  const showWarnings = readBoolean(
    raw,
    "showWarnings",
    "ui.showWarnings",
    scope,
    sourcePath,
    diagnostics,
  );
  if (showWarnings !== undefined) {
    section.showWarnings = showWarnings;
  }
  return section;
}

function mergeAdapters(
  base: EffectiveConfig,
  globalLayer: ConfigurationLayer,
  projectLayer: ConfigurationLayer,
  provenance: Record<string, ConfigProvenance>,
): Record<string, SkillAdapter> {
  const names = new Set([
    ...Object.keys(base.skills.adapters),
    ...Object.keys(globalLayer.skills?.adapters ?? {}),
    ...Object.keys(projectLayer.skills?.adapters ?? {}),
  ]);
  const adapters: Record<string, SkillAdapter> = {};
  for (const name of [...names].sort()) {
    const baseAdapter = base.skills.adapters[name];
    const globalAdapter = globalLayer.skills?.adapters?.[name];
    const projectAdapter = projectLayer.skills?.adapters?.[name];
    adapters[name] = {
      global: resolveAdapterField(
        `skills.adapters.${name}.global`,
        baseAdapter?.global ?? null,
        globalAdapter?.global,
        projectAdapter?.global,
        provenance,
      ),
      local: resolveAdapterField(
        `skills.adapters.${name}.local`,
        baseAdapter?.local ?? null,
        globalAdapter?.local,
        projectAdapter?.local,
        provenance,
      ),
    };
  }
  return adapters;
}

function resolveAdapterField(
  field: string,
  baseValue: string | null,
  globalValue: string | null | undefined,
  projectValue: string | null | undefined,
  provenance: Record<string, ConfigProvenance>,
): string | null {
  const global = normalizeAdapterValue(globalValue);
  const project = normalizeAdapterValue(projectValue);
  if (project !== undefined) {
    provenance[field] = "project";
    return project;
  }
  if (global !== undefined) {
    provenance[field] = "global";
    return global;
  }
  provenance[field] = "default";
  return baseValue;
}

/** A null or whitespace-only adapter value disables that channel. */
function normalizeAdapterValue(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function resolveReplacement<T>(
  field: string,
  baseValue: T,
  globalValue: T | undefined,
  projectValue: T | undefined,
  provenance: Record<string, ConfigProvenance>,
): T {
  if (projectValue !== undefined) {
    provenance[field] = "project";
    return projectValue;
  }
  if (globalValue !== undefined) {
    provenance[field] = "global";
    return globalValue;
  }
  provenance[field] = "default";
  return baseValue;
}

function resolveSwitch(
  field: string,
  baseValue: boolean,
  globalValue: boolean | undefined,
  projectValue: boolean | undefined,
  provenance: Record<string, ConfigProvenance>,
): boolean {
  const globalEnabled = globalValue ?? baseValue;
  const projectEnabled = projectValue ?? true;
  const effective = globalEnabled && projectEnabled;
  if (!globalEnabled && projectValue === true) {
    provenance[field] = "disabled-by-global";
  } else if (projectValue !== undefined) {
    provenance[field] = "project";
  } else if (globalValue !== undefined) {
    provenance[field] = "global";
  } else {
    provenance[field] = "default";
  }
  return effective;
}

function resolveGlobalOnlyBoolean(
  field: string,
  baseValue: boolean,
  globalValue: boolean | undefined,
  projectValue: boolean | undefined,
  provenance: Record<string, ConfigProvenance>,
  diagnostics: Diagnostic[],
  sources: ConfigurationSources,
): boolean {
  if (projectValue !== undefined) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "ui-project-ignored",
        `Project ${field} (${String(projectValue)}) is a user-level setting and was ignored.`,
        { field, layer: "project", sourcePath: sources.project },
      ),
    );
  }
  if (globalValue !== undefined) {
    provenance[field] = "global";
    return globalValue;
  }
  provenance[field] = "default";
  return baseValue;
}

function resolveBudget(
  field: string,
  baseValue: number,
  globalValue: number | undefined,
  projectValue: number | undefined,
  provenance: Record<string, ConfigProvenance>,
  diagnostics: Diagnostic[],
  sources: ConfigurationSources,
): number {
  const globalCandidate = clampBudget("global", field, globalValue, diagnostics, sources.global);
  const projectCandidate = clampBudget(
    "project",
    field,
    projectValue,
    diagnostics,
    sources.project,
  );

  const candidates: ReadonlyArray<{ layer: ConfigLayer; value: number; clamped: boolean }> = [
    { layer: "default", value: baseValue, clamped: false },
    ...(globalCandidate === undefined
      ? []
      : [
          {
            layer: "global" as const,
            value: globalCandidate.value,
            clamped: globalCandidate.clamped,
          },
        ]),
    ...(projectCandidate === undefined
      ? []
      : [
          {
            layer: "project" as const,
            value: projectCandidate.value,
            clamped: projectCandidate.clamped,
          },
        ]),
  ];
  let best = candidates[0];
  if (best === undefined) {
    return baseValue;
  }
  for (const candidate of candidates.slice(1)) {
    if (candidate.value < best.value) {
      best = candidate;
    }
  }

  const inheritedCeiling = Math.min(baseValue, globalCandidate?.value ?? baseValue);
  if (projectCandidate !== undefined && projectCandidate.value > inheritedCeiling) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "budget-exceeds-global",
        `Project ${field} (${projectCandidate.value}) exceeds the inherited budget (${inheritedCeiling}); the smaller value is used.`,
        { field, layer: "project", sourcePath: sources.project },
      ),
    );
  }

  provenance[field] = best.clamped ? "clamped" : best.layer;
  return best.value;
}

interface BudgetCandidate {
  readonly value: number;
  readonly clamped: boolean;
}

function clampBudget(
  layer: ConfigLayer,
  field: string,
  value: number | undefined,
  diagnostics: Diagnostic[],
  sourcePath: string | undefined,
): BudgetCandidate | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value > BUDGET_MAX_BYTES) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "budget-clamped",
        `${layer} ${field} (${value}) exceeds the maximum of ${BUDGET_MAX_BYTES} bytes and is clamped.`,
        { field, layer, sourcePath },
      ),
    );
    return { value: BUDGET_MAX_BYTES, clamped: true };
  }
  return { value, clamped: false };
}

function readBoolean(
  source: Record<string, unknown>,
  key: string,
  field: string,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): boolean | undefined {
  if (!(key in source)) {
    return undefined;
  }
  const value = source[key];
  if (typeof value === "boolean") {
    return value;
  }
  diagnostics.push(
    createDiagnostic(
      "error",
      "invalid-type",
      `${scope} setting ${field} must be a boolean; the inherited value is used.`,
      { sourcePath, field },
    ),
  );
  return undefined;
}

function readBudget(
  source: Record<string, unknown>,
  key: string,
  section: string,
  scope: ConfigLayer,
  sourcePath: string | undefined,
  diagnostics: Diagnostic[],
): number | undefined {
  if (!(key in source)) {
    return undefined;
  }
  const field = `${section}.${key}`;
  const value = source[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < BUDGET_MIN_BYTES) {
    diagnostics.push(
      createDiagnostic(
        "error",
        "invalid-type",
        `${scope} setting ${field} must be an integer of at least ${BUDGET_MIN_BYTES} bytes; the inherited value is used.`,
        { sourcePath, field },
      ),
    );
    return undefined;
  }
  return value;
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const entries: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") {
      return null;
    }
    entries.push(entry);
  }
  return entries;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
