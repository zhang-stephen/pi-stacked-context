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
import { BUDGET_MAX_BYTES, BUDGET_MIN_BYTES } from "./defaults.js";
import { isDeclarableAdapterName } from "./schema.js";
import { createSettingsPort, settingsLayerPaths } from "./settings.js";

const SETTINGS_FILE = "stacked-context/settings.json";

/**
 * The dialog edits flat field keys, while the settings file keeps the documented
 * nested shape. These keys are both the dialog field names and the nested paths
 * the storage bridge reads and writes, so one spelling serves both layers.
 */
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

/**
 * Adapter fields exist only for adapters the user already declared. The first
 * adapter is still added by editing `settings.json`.
 */
function adapterFields(tab: string, adapterNames: readonly string[]): FieldMap {
  const fields: FieldMap = {};
  for (const name of adapterNames.filter(isDeclarableAdapterName)) {
    fields[`skills.adapters.${name}.global`] = field.string({
      tab,
      label: `${name} global directory`,
      description:
        "User-level directory. Supports native absolute paths, ~, and environment expansion. Blank disables this channel.",
      default: "",
      placeholder: "Blank disables this channel",
      trim: true,
      stripControlChars: true,
    });
    fields[`skills.adapters.${name}.local`] = field.string({
      tab,
      label: `${name} local pattern`,
      description:
        "Workspace-root glob. A blank value disables this channel; use JSON for a null disable.",
      default: "",
      placeholder: "Blank disables this channel",
      trim: true,
      stripControlChars: true,
    });
  }
  return fields;
}

function createBaseFields(adapterNames: readonly string[]): FieldMap {
  return {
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
    ...adapterFields("resources", adapterNames),
    "instructions.enabled": field.boolean({
      tab: "resources",
      label: "Directory instructions",
      description: "Append AGENTS.override.md, AGENTS.md, or CLAUDE.md to read results.",
      default: true,
    }),
    "instructions.maxFileBytes": budgetField("resources", "Instruction file budget", 32768),
    "instructions.maxInjectionBytes": budgetField(
      "resources",
      "Instruction addition budget",
      65536,
    ),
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
    "ui.showWarnings": field.boolean({
      tab: "ui",
      label: "Show warnings",
      description: "User-level setting. Project settings cannot change it.",
      default: true,
      scopes: ["global"],
    }),
  };
}

/** Settings schema shared by the dialog and the read/write path. */
export function createStackedContextSettingsSchema(
  adapterNames: readonly string[] = [],
): SettingsSchema<FieldMap> {
  return defineSettings({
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
        description: "Feature switches, Agent Skills sources, declared adapters, and budgets.",
      },
      { id: "discovery", label: "Discovery", description: "Workspace roots and scan ignores." },
      { id: "ui", label: "UI", description: "User-level display settings." },
    ],
    fields: createBaseFields(adapterNames),
  });
}

/** Schema without adapter fields, used as the default for read and write paths. */
export const stackedContextSettingsSchema = createStackedContextSettingsSchema();

function persistedFieldPaths(schema: SettingsSchema<FieldMap>): readonly string[] {
  return schema.persistedFieldKeys;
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

function flattenLayer(
  data: Record<string, unknown>,
  schema: SettingsSchema<FieldMap>,
): Record<string, unknown> {
  const flat: Record<string, unknown> = {};
  for (const dotted of persistedFieldPaths(schema)) {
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
 * undeclared adapter names are preserved verbatim.
 */
export function applySettingsLayer(
  previous: Record<string, unknown> | null,
  flatLayer: Record<string, unknown>,
  schema: SettingsSchema<FieldMap> = stackedContextSettingsSchema,
): Record<string, unknown> {
  const nested: Record<string, unknown> = isPlainRecord(previous) ? structuredClone(previous) : {};
  for (const dotted of persistedFieldPaths(schema)) {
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
  schema: SettingsSchema<FieldMap> = stackedContextSettingsSchema,
): Record<string, unknown> | null {
  return layer === null ? null : flattenLayer(layer, schema);
}

/**
 * Names of adapters the user already declared in a readable settings layer.
 * Untrusted project settings are never read.
 */
export async function declaredAdapterNames(options: {
  readonly cwd: string;
  readonly trustedProject: boolean;
}): Promise<string[]> {
  const port = createSettingsPort({ cwd: options.cwd });
  const scopes: readonly ("global" | "project")[] = options.trustedProject
    ? ["global", "project"]
    : ["global"];
  const names = new Set<string>();
  for (const scope of scopes) {
    const snapshot = await port.readLayer(scope);
    const adapters = readNested(snapshot.data ?? {}, "skills.adapters");
    if (!isPlainRecord(adapters)) {
      continue;
    }
    for (const name of Object.keys(adapters)) {
      if (isDeclarableAdapterName(name)) {
        names.add(name);
      }
    }
  }
  return [...names].sort();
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
  readonly schema?: SettingsSchema<FieldMap>;
}): StorageAdapter {
  const agentDir = options.agentDir ?? resolveDefaultAgentDir();
  const schema = options.schema ?? stackedContextSettingsSchema;
  const jsonAdapter = createJsonFileStorageAdapter(schema, {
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
        data: flattenSettingsLayer(nested, schema),
        hash: result.hash,
        exists: result.exists,
      };
    },
    async writeLayer(scope, data, writeOptions) {
      const previous = lastLayer.get(scope) ?? null;
      const nested = applySettingsLayer(previous, data, schema);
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
  const adapterNames = await declaredAdapterNames(options);
  const schema = createStackedContextSettingsSchema(adapterNames);
  const result = await openSettingsDialog(ctx, {
    schema,
    adapter: createStackedContextSettingsAdapter({ cwd: options.cwd, schema }),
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
