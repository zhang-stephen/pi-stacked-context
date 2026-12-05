import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  createJsonFileStorageAdapter,
  defineSettings,
  field,
  isPlainRecord,
  openSettingsDialog,
  resolveDefaultAgentDir,
  stripSecretKeys,
  type FieldMap,
  type SettingsScope,
  type SettingsSchema,
  type StorageAdapter,
} from "pi-extension-settings-tui";
import { BUDGET_MAX_BYTES, BUDGET_MIN_BYTES, DEFAULT_ADAPTERS } from "./defaults.js";
import { settingsLayerPaths } from "./settings.js";

const SETTINGS_FILE = "stacked-context/settings.json";

/**
 * The dialog edits flat field keys, while the settings file keeps the documented
 * nested shape. These keys are both the dialog field names and the nested paths
 * the storage bridge reads and writes, so one spelling serves both layers.
 */
const ADAPTER_NAMES = Object.keys(DEFAULT_ADAPTERS).sort();

function budgetField(tab: string, label: string, defaultValue: number) {
  return field.integer({
    tab,
    label,
    description: `Bytes, ${BUDGET_MIN_BYTES} through ${BUDGET_MAX_BYTES}.`,
    default: defaultValue,
    min: BUDGET_MIN_BYTES,
    max: BUDGET_MAX_BYTES,
    unit: "bytes",
  });
}

function adapterFields(tab: string): FieldMap {
  const fields: FieldMap = {};
  for (const name of ADAPTER_NAMES) {
    const adapter = DEFAULT_ADAPTERS[name];
    if (adapter === undefined) {
      continue;
    }
    fields[`skills.adapters.${name}.global`] = field.string({
      tab,
      label: `${name} global directory`,
      description: "User-level harness directory. A blank value disables this channel.",
      default: adapter.global ?? "",
      placeholder: "Blank disables this channel",
      trim: true,
      stripControlChars: true,
    });
    fields[`skills.adapters.${name}.project`] = field.string({
      tab,
      label: `${name} project pattern`,
      description: "Workspace-root glob. A blank value disables this channel.",
      default: adapter.project ?? "",
      placeholder: "Blank disables this channel",
      trim: true,
      stripControlChars: true,
    });
  }
  return fields;
}

const baseFields: FieldMap = {
  "skills.enabled": field.boolean({
    tab: "resources",
    label: "Skill discovery",
    description: "Project can disable this feature, but cannot re-enable a global disable.",
    default: true,
  }),
  "skills.agentSkills.global": field.boolean({
    tab: "resources",
    label: "Agent Skills: user directory (~/.agents/skills)",
    description:
      "Standard cross-client Agent Skills location. Project can disable this channel but cannot re-enable a global disable.",
    default: true,
  }),
  "skills.agentSkills.local": field.boolean({
    tab: "resources",
    label: "Agent Skills: local directories (**/.agents/skills)",
    description:
      "Standard cross-client Agent Skills locations below the workspace root. Project can disable this channel but cannot re-enable a global disable.",
    default: true,
  }),
  ...adapterFields("resources"),
  "instructions.enabled": field.boolean({
    tab: "resources",
    label: "Directory instructions",
    description: "Append AGENTS.override.md, AGENTS.md, or CLAUDE.md to read results.",
    default: true,
  }),
  "instructions.maxFileBytes": budgetField("resources", "Instruction file budget", 32768),
  "instructions.maxInjectionBytes": budgetField("resources", "Instruction addition budget", 65536),
  "instructions.maxVisibleBytes": budgetField("resources", "Visible instruction budget", 65536),
  "rules.enabled": field.boolean({
    tab: "resources",
    label: "Additive rule packs",
    description: "Scoped rule pointers and explicit stacked_context_rules retrieval.",
    default: true,
  }),
  "rules.maxBundleBytes": budgetField("resources", "Rule bundle budget", 65536),
  "discovery.rootPatterns": field.multiSelect({
    tab: "discovery",
    label: "Workspace root markers",
    description:
      "Marker basenames searched from the session cwd upward. Empty keeps the root at cwd.",
    default: [".git", ".repo"],
    options: [
      { value: ".git", label: ".git", description: "Git worktree or submodule marker." },
      { value: ".repo", label: ".repo", description: "Alternate workspace marker." },
    ],
    allowCustom: true,
    minItems: 0,
  }),
  "discovery.additionalIgnorePaths": field.multiSelect({
    tab: "discovery",
    label: "Additional ignore patterns",
    description: "Workspace-relative directory patterns added to the built-in ignores.",
    default: [] as string[],
    options: [],
    allowCustom: true,
    minItems: 0,
  }),
  "ui.showStatus": field.boolean({
    tab: "ui",
    label: "Show status information",
    description: "User-level setting. Project settings cannot change it.",
    default: true,
    scopes: ["global"],
  }),
  "ui.showWarnings": field.boolean({
    tab: "ui",
    label: "Show warnings",
    description: "User-level setting. Project settings cannot change it.",
    default: true,
    scopes: ["global"],
  }),
  "about.additional-adapters": field.view({
    tab: "resources",
    label: "Additional adapters",
    description: "Adapter names beyond the four built-ins are edited in settings.json.",
    value: "JSON only",
    content:
      "This dialog edits the built-in adapters. Additional adapter names are read from settings.json and are preserved when this dialog saves.",
  }),
};

/**
 * Settings schema shared by the dialog and the read/write path. It keeps the
 * documented file locations so `pi-extension-settings-tui` owns atomic
 * persistence, size limits, symlink refusal, and concurrency checks.
 */
export const stackedContextSettingsSchema: SettingsSchema<FieldMap> = defineSettings({
  id: "stacked-context",
  title: "Stacked Context",
  description: "Layered configuration for the pi-stacked-context extension.",
  settingsFile: SETTINGS_FILE,
  scopes: ["global", "project"],
  defaultScope: "global",
  tabs: [
    {
      id: "resources",
      label: "Resources",
      description: "Feature switches, adapters, and budgets.",
    },
    { id: "discovery", label: "Discovery", description: "Workspace roots and scan ignores." },
    { id: "ui", label: "UI", description: "User-level display settings." },
  ],
  fields: baseFields,
});

/** Only persisted fields take part in the nested/flat bridge. */
function persistedFieldPaths(): string[] {
  return Object.entries(baseFields)
    .filter(([, definition]) => definition.kind !== "view" && definition.kind !== "external")
    .map(([key]) => key);
}

function readNested(target: Record<string, unknown>, dotted: string): unknown {
  let current: unknown = target;
  for (const segment of dotted.split(".")) {
    if (!isPlainRecord(current) || !(segment in current)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

function flattenLayer(data: Record<string, unknown>): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const dotted of persistedFieldPaths()) {
    const value = readNested(data, dotted);
    if (value !== undefined) {
      flat[dotted] = structuredClone(value);
    }
  }
  return flat;
}

function deleteNested(target: Record<string, unknown>, dotted: string): void {
  const segments = dotted.split(".");
  let current: Record<string, unknown> | undefined = target;
  const ancestors: Array<{ parent: Record<string, unknown>; key: string }> = [];
  for (const segment of segments.slice(0, -1)) {
    const next: unknown = current?.[segment];
    if (!isPlainRecord(next)) {
      return;
    }
    ancestors.push({ parent: current, key: segment });
    current = next;
  }
  const leaf = segments[segments.length - 1];
  if (current !== undefined && leaf !== undefined) {
    delete current[leaf];
  }
  // Leave no empty section objects behind when every field in a section resets.
  for (const { parent, key } of ancestors.reverse()) {
    const child = parent[key];
    if (isPlainRecord(child) && Object.keys(child).length === 0) {
      delete parent[key];
    }
  }
}

function writeNested(target: Record<string, unknown>, dotted: string, value: unknown): void {
  const segments = dotted.split(".");
  let current: Record<string, unknown> = target;
  for (const segment of segments.slice(0, -1)) {
    const next: unknown = current[segment];
    if (!isPlainRecord(next)) {
      const created: Record<string, unknown> = {};
      current[segment] = created;
      current = created;
    } else {
      current = next;
    }
  }
  const leaf = segments[segments.length - 1];
  if (leaf !== undefined) {
    current[leaf] = structuredClone(value);
  }
}

/**
 * Applies the library's flat diff to the nested layer. Known dialog fields are
 * replaced or removed from the previous layer, while unknown keys such as
 * custom adapter names are preserved verbatim.
 */
export function applySettingsLayer(
  previous: Record<string, unknown> | null,
  flatLayer: Record<string, unknown>,
): Record<string, unknown> {
  const nested: Record<string, unknown> = isPlainRecord(previous) ? structuredClone(previous) : {};
  for (const dotted of persistedFieldPaths()) {
    deleteNested(nested, dotted);
  }
  for (const [dotted, value] of Object.entries(flatLayer)) {
    writeNested(nested, dotted, value);
  }
  return nested;
}

/** Converts a nested settings layer into the flat shape the dialog schema uses. */
export function flattenSettingsLayer(
  layer: Record<string, unknown> | null,
): Record<string, unknown> | null {
  return layer === null ? null : flattenLayer(layer);
}

/**
 * Bridges the nested settings file to the flat dialog schema. The library's
 * JSON adapter still performs every read and write, so atomic replacement,
 * `0o600` permissions, symlink refusal, the size cap, and concurrency checks are
 * unchanged.
 */
export function createStackedContextSettingsAdapter(options: {
  readonly cwd: string;
  readonly agentDir?: string;
}): StorageAdapter {
  const agentDir = options.agentDir ?? resolveDefaultAgentDir();
  const jsonAdapter = createJsonFileStorageAdapter(stackedContextSettingsSchema, {
    agentDir,
    cwd: options.cwd,
  });
  const lastLayer = new Map<SettingsScope, Record<string, unknown> | null>();

  return {
    getPaths() {
      return jsonAdapter.getPaths?.() ?? {};
    },
    async readLayer(scope) {
      const result = await jsonAdapter.readLayer(scope);
      const nested = isPlainRecord(result.data) ? stripSecretKeys(result.data).cleaned : null;
      lastLayer.set(scope, nested);
      return {
        data: flattenSettingsLayer(nested),
        hash: result.hash,
        exists: result.exists,
      };
    },
    async writeLayer(scope, data, writeOptions) {
      const previous = lastLayer.get(scope) ?? null;
      const nested = applySettingsLayer(previous, data);
      const result = await jsonAdapter.writeLayer(scope, nested, writeOptions);
      lastLayer.set(scope, nested);
      return result;
    },
    async deleteLayer(scope, deleteOptions) {
      lastLayer.delete(scope);
      await jsonAdapter.deleteLayer?.(scope, deleteOptions);
    },
  };
}

/** Paths the dialog reads and writes, for status and troubleshooting output. */
export function stackedContextSettingsPaths(options: {
  readonly cwd: string;
  readonly agentDir?: string;
}): Record<"global" | "project", string> {
  return settingsLayerPaths(options);
}

/** Result shape the command needs from the library's editor. */
export interface StackedContextSettingsResult {
  readonly mode: string;
  readonly saved: boolean;
  readonly scope: SettingsScope;
  readonly warnings: readonly string[];
  readonly closedBy: string;
}

export interface OpenStackedContextSettingsOptions {
  readonly cwd: string;
  readonly trustedProject: boolean;
}

export type StackedContextSettingsOpener = (
  ctx: ExtensionCommandContext,
  options: OpenStackedContextSettingsOptions,
) => Promise<StackedContextSettingsResult>;

/**
 * Delegates the dialog, project-trust lock, provenance display, and save path to
 * `pi-extension-settings-tui`. No extension-owned dialog or persistence layer is
 * introduced.
 */
export const openStackedContextSettings: StackedContextSettingsOpener = async (ctx, options) => {
  const result = await openSettingsDialog(ctx, {
    schema: stackedContextSettingsSchema,
    adapter: createStackedContextSettingsAdapter({ cwd: options.cwd }),
    cwd: options.cwd,
    trustedProject: options.trustedProject,
  });
  return {
    mode: result.mode,
    saved: result.saved,
    scope: result.scope,
    warnings: result.warnings,
    closedBy: result.closedBy,
  };
};
