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
  type SelectRouteOptions,
  type SettingsScope,
  type SettingsSchema,
  type StorageAdapter,
  type TextInputRouteOptions,
} from "pi-extension-settings-tui";
import {
  type AdapterMap,
  adapterMapDelta,
  adapterMapProblem,
  adapterMapSummary,
  cloneAdapterMap,
  createAdapterEditorRoute,
  mergeAdapterMaps,
} from "./adapters-editor.js";
import { BUDGET_MAX_BYTES, BUDGET_MIN_BYTES } from "./defaults.js";
import { createSettingsPort, settingsLayerPaths } from "./settings.js";

const SETTINGS_FILE = "stacked-context/settings.json";
const ADAPTERS_FIELD = "skills.adapters";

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
 * One `Adapters` custom field replaces the Milestone 1 flat adapter fields. Its
 * subroute edits the whole map, while the field itself keeps the library's
 * validation, provenance, scope locking, and atomic persistence.
 */
function adapterField(tab: string, globalAdapters: () => AdapterMap): FieldMap {
  return {
    [ADAPTERS_FIELD]: field.custom<AdapterMap>({
      tab,
      label: "Adapters",
      description:
        "Enter opens the adapter list. No harness adapter exists until one is declared here.",
      default: {},
      format: (value) => adapterMapSummary(cloneAdapterMap(value)),
      validate: (raw) => adapterMapProblem(raw) ?? true,
      normalize: (raw) => cloneAdapterMap(raw),
      openSubroute: (params) =>
        createAdapterEditorRoute({
          value: cloneAdapterMap(params.value),
          baseline: globalAdapters(),
          scope: params.scope,
          theme: params.theme as SelectRouteOptions["theme"],
          keybindings: params.keybindings as SelectRouteOptions["keybindings"],
          tui: params.tui as TextInputRouteOptions["tui"],
          getMaxHeight: () => params.getMaxHeight(),
          requestRender: params.requestRender,
          commit: params.commit,
          cancel: params.cancel,
        }),
    }),
  };
}

function createBaseFields(globalAdapters: () => AdapterMap): FieldMap {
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
    ...adapterField("resources", globalAdapters),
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

/**
 * Mutable holder for the inherited global adapter map. The bridge refreshes it
 * on every global layer read, so the Project editor restores current values even
 * after a Global save in the same dialog session.
 */
export interface GlobalAdapterBaseline {
  current: AdapterMap;
}

/** Options for the dialog schema. The getter supplies the Project inheritance baseline. */
export interface StackedContextSettingsSchemaOptions {
  readonly globalAdapters?: () => AdapterMap;
}

/** Settings schema shared by the dialog and the read/write path. */
export function createStackedContextSettingsSchema(
  options: StackedContextSettingsSchemaOptions = {},
): SettingsSchema<FieldMap> {
  const globalAdapters = options.globalAdapters ?? (() => ({}));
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
        description: "Feature switches, Agent Skills sources, the adapter editor, and budgets.",
      },
      { id: "discovery", label: "Discovery", description: "Workspace roots and scan ignores." },
      { id: "ui", label: "UI", description: "User-level display settings." },
    ],
    fields: createBaseFields(globalAdapters),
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
 * Global adapter channels, which are the inheritance baseline the nested editor
 * shows in Project scope. A settings file that cannot be read contributes none.
 */
export async function readGlobalAdapters(options: { readonly cwd: string }): Promise<AdapterMap> {
  const port = createSettingsPort({ cwd: options.cwd });
  const snapshot = await port.readLayer("global");
  return cloneAdapterMap(
    snapshot.data === null ? undefined : readNested(snapshot.data, ADAPTERS_FIELD),
  );
}

/**
 * Bridges the nested settings file to the flat dialog schema. The library's
 * JSON adapter still performs every read and write, so atomic replacement,
 * `0o600` permissions, symlink refusal, the size cap, and concurrency checks are
 * unchanged.
 *
 * The adapter map is the one object-valued field, so this bridge also keeps its
 * inheritance semantics: a project read composes the inherited global channels,
 * and a project write stores only the channels that differ, so an omitted channel
 * keeps inheriting instead of being pinned to a snapshot.
 */
export function createStackedContextSettingsAdapter(options: {
  readonly cwd: string;
  readonly agentDir?: string;
  readonly schema?: SettingsSchema<FieldMap>;
  readonly baseline?: GlobalAdapterBaseline;
}): StorageAdapter {
  const agentDir = options.agentDir ?? resolveDefaultAgentDir();
  const schema = options.schema ?? stackedContextSettingsSchema;
  const jsonAdapter = createJsonFileStorageAdapter(schema, {
    agentDir,
    cwd: options.cwd,
  });
  const lastLayer = new Map<SettingsScope, Record<string, unknown> | null>();

  function adapterLayer(layer: Record<string, unknown> | null): AdapterMap | undefined {
    const value = layer === null ? undefined : readNested(layer, ADAPTERS_FIELD);
    return isPlainRecord(value) ? cloneAdapterMap(value) : undefined;
  }

  function rememberGlobal(layer: Record<string, unknown> | null): AdapterMap {
    const adapters = adapterLayer(layer) ?? {};
    if (options.baseline !== undefined) {
      options.baseline.current = adapters;
    }
    return adapters;
  }

  async function readGlobalLayer(): Promise<AdapterMap> {
    const result = await jsonAdapter.readLayer("global");
    const layer = isPlainRecord(result.data) ? stripSecretKeys(result.data).cleaned : null;
    return rememberGlobal(layer);
  }

  return {
    getPaths() {
      return jsonAdapter.getPaths?.() ?? {};
    },
    async readLayer(scope) {
      const result = await jsonAdapter.readLayer(scope);
      const nested = isPlainRecord(result.data) ? stripSecretKeys(result.data).cleaned : null;
      lastLayer.set(scope, nested);
      if (scope === "global") {
        rememberGlobal(nested);
      }
      const flat = flattenSettingsLayer(nested, schema);
      const projectAdapters = scope === "project" ? adapterLayer(nested) : undefined;
      if (flat !== null && projectAdapters !== undefined) {
        flat[ADAPTERS_FIELD] = mergeAdapterMaps(await readGlobalLayer(), projectAdapters);
      }
      return { data: flat, hash: result.hash, exists: result.exists };
    },
    async writeLayer(scope, data, writeOptions) {
      const previous = lastLayer.get(scope) ?? null;
      const payload: Record<string, unknown> = { ...data };
      const adapters = scope === "project" ? data[ADAPTERS_FIELD] : undefined;
      if (isPlainRecord(adapters)) {
        const delta = adapterMapDelta(cloneAdapterMap(adapters), await readGlobalLayer());
        if (Object.keys(delta).length === 0) {
          delete payload[ADAPTERS_FIELD];
        } else {
          payload[ADAPTERS_FIELD] = delta;
        }
      }
      const nested = applySettingsLayer(previous, payload, schema);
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
  const baseline: GlobalAdapterBaseline = {
    current: await readGlobalAdapters({ cwd: options.cwd }),
  };
  const schema = createStackedContextSettingsSchema({ globalAdapters: () => baseline.current });
  const result = await openSettingsDialog(ctx, {
    schema,
    adapter: createStackedContextSettingsAdapter({ cwd: options.cwd, schema, baseline }),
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
