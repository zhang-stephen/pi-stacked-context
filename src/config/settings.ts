import path from "node:path";
import {
  SettingsSecurityError,
  createJsonFileStorageAdapter,
  defineSettings,
  resolveDefaultAgentDir,
  resolveScopeFilePath,
} from "pi-extension-settings-tui";
import { createDiagnostic } from "../shared/diagnostics.js";
import type { Diagnostic, LoadedConfiguration } from "../shared/types.js";
import { createDefaultConfig } from "./defaults.js";
import type { ConfigurationLayer, ConfigurationSources } from "./schema.js";
import { mergeConfigurationLayers, parseConfigurationLayer } from "./schema.js";

export type SettingsScope = "global" | "project";

export interface SettingsLayerSnapshot {
  readonly path: string;
  readonly data: Record<string, unknown> | null;
  readonly diagnostics: Diagnostic[];
}

/** Settings files that a status report can name even when a layer was skipped. */
export interface SettingsLayerPaths {
  readonly global: string;
  readonly project: string;
}

/**
 * Narrow port over the settings library. Layers are read on demand so the
 * caller decides whether a project layer may be touched at all.
 */
export interface SettingsPort {
  readLayer(scope: SettingsScope): Promise<SettingsLayerSnapshot>;
  /** Scope path without reading the file, when the port knows it. */
  pathFor?(scope: SettingsScope): string;
}

export interface SettingsPortOptions {
  readonly cwd: string;
  readonly agentDir?: string;
}

export interface ConfigurationContext {
  readonly cwd: string;
  isProjectTrusted(): boolean;
}

/**
 * Storage-only schema. It declares the spec paths and the two layers; the
 * settings dialog adds its field map in a later milestone, and persistence
 * stays owned by the library's hardened, atomic JSON store.
 */
const settingsStorageSchema = defineSettings({
  id: "stacked-context",
  title: "Stacked Context",
  description: "Layered configuration for the pi-stacked-context extension.",
  settingsFile: "stacked-context/settings.json",
  scopes: ["global", "project"],
  fields: {},
});

/**
 * Configuration plus the raw layers and settings paths that only read-only
 * operations need. `loadConfiguration` keeps the narrower shared contract.
 */
export interface LoadedConfigurationDetail extends LoadedConfiguration {
  readonly layers: {
    readonly global: ConfigurationLayer;
    readonly project: ConfigurationLayer;
  };
  readonly paths: SettingsLayerPaths;
  readonly present: { readonly global: boolean; readonly project: boolean };
}

/** Resolves a scope path without reading the file, so untrusted projects stay unread. */
export function settingsLayerPaths(options: SettingsPortOptions): SettingsLayerPaths {
  const agentDir = path.resolve(options.agentDir ?? resolveDefaultAgentDir());
  const cwd = path.resolve(options.cwd);
  return {
    global: resolveScopeFilePath(settingsStorageSchema, "global", { agentDir, cwd }),
    project: resolveScopeFilePath(settingsStorageSchema, "project", { agentDir, cwd }),
  };
}

export function createSettingsPort(options: SettingsPortOptions): SettingsPort {
  const agentDir = path.resolve(options.agentDir ?? resolveDefaultAgentDir());
  const cwd = path.resolve(options.cwd);
  const adapter = createJsonFileStorageAdapter(settingsStorageSchema, { agentDir, cwd });

  return {
    pathFor(scope) {
      return resolveScopeFilePath(settingsStorageSchema, scope, { agentDir, cwd });
    },
    async readLayer(scope) {
      const settingsPath = resolveScopeFilePath(settingsStorageSchema, scope, { agentDir, cwd });
      try {
        const result = await adapter.readLayer(scope);
        return { path: settingsPath, data: result.data, diagnostics: [] };
      } catch (error) {
        return {
          path: settingsPath,
          data: null,
          diagnostics: [describeSettingsError(error, scope, settingsPath)],
        };
      }
    },
  };
}

/**
 * Builds the effective configuration from defaults, global settings, and the
 * project settings of a trusted project. The project layer is never read for
 * an untrusted project.
 */
export async function loadConfiguration(
  ctx: ConfigurationContext,
  cwd: string,
  port?: SettingsPort,
): Promise<LoadedConfiguration> {
  const detail = await loadConfigurationDetail(ctx, cwd, port);
  return {
    config: detail.config,
    diagnostics: detail.diagnostics,
    provenance: detail.provenance,
  };
}

/**
 * Builds the effective configuration from defaults, global settings, and the
 * project settings of a trusted project. The project layer is never read for
 * an untrusted project, but its path is still known for diagnostics.
 */
export async function loadConfigurationDetail(
  ctx: ConfigurationContext,
  cwd: string,
  port?: SettingsPort,
): Promise<LoadedConfigurationDetail> {
  const resolvedCwd = path.resolve(cwd);
  const trusted = ctx.isProjectTrusted();
  const settingsPort = port ?? createSettingsPort({ cwd: resolvedCwd });
  const defaultPaths = settingsLayerPaths({ cwd: resolvedCwd });
  const paths: SettingsLayerPaths = {
    global: settingsPort.pathFor?.("global") ?? defaultPaths.global,
    project: settingsPort.pathFor?.("project") ?? defaultPaths.project,
  };
  const diagnostics: Diagnostic[] = [];

  const globalSnapshot = await readLayerSafely(settingsPort, "global");
  diagnostics.push(...globalSnapshot.diagnostics);
  const globalLayer = parseConfigurationLayer(globalSnapshot.data, "global", globalSnapshot.path);
  diagnostics.push(...globalLayer.diagnostics);

  let projectLayer: ConfigurationLayer = {};
  let projectSettingsPath: string | undefined;
  let projectPresent = false;
  if (trusted) {
    const projectSnapshot = await readLayerSafely(settingsPort, "project");
    projectSettingsPath = projectSnapshot.path;
    projectPresent = projectSnapshot.data !== null;
    diagnostics.push(...projectSnapshot.diagnostics);
    const parsedProject = parseConfigurationLayer(
      projectSnapshot.data,
      "project",
      projectSnapshot.path,
    );
    diagnostics.push(...parsedProject.diagnostics);
    projectLayer = parsedProject.layer;
  } else {
    diagnostics.push(
      createDiagnostic(
        "info",
        "project-settings-untrusted",
        "Project settings were not read because the project is not trusted.",
        { sourcePath: paths.project },
      ),
    );
  }

  const sources: ConfigurationSources = {
    global: globalSnapshot.path,
    ...(projectSettingsPath === undefined ? {} : { project: projectSettingsPath }),
  };
  const merged = mergeConfigurationLayers(
    createDefaultConfig(),
    globalLayer.layer,
    projectLayer,
    trusted,
    sources,
  );

  return {
    config: merged.config,
    diagnostics: [...diagnostics, ...merged.diagnostics],
    provenance: merged.provenance,
    layers: {
      global: globalLayer.layer,
      project: projectLayer,
    },
    paths: { global: globalSnapshot.path, project: paths.project },
    present: { global: globalSnapshot.data !== null, project: projectPresent },
  };
}

async function readLayerSafely(
  port: SettingsPort,
  scope: SettingsScope,
): Promise<SettingsLayerSnapshot> {
  try {
    return await port.readLayer(scope);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return {
      path: `${scope} settings`,
      data: null,
      diagnostics: [
        createDiagnostic(
          "error",
          "settings-unreadable",
          `The ${scope} settings layer could not be read: ${message}`,
          { sourcePath: `${scope} settings` },
        ),
      ],
    };
  }
}

function describeSettingsError(
  error: unknown,
  scope: SettingsScope,
  settingsPath: string,
): Diagnostic {
  if (error instanceof SettingsSecurityError) {
    return createDiagnostic(
      "error",
      "settings-rejected",
      `${scope} settings at ${settingsPath} were rejected by the settings security policy: ${error.message}`,
      { sourcePath: settingsPath },
    );
  }
  if (error instanceof SyntaxError) {
    return createDiagnostic(
      "error",
      "settings-malformed-json",
      `${scope} settings at ${settingsPath} are not valid JSON; inherited values are used.`,
      { sourcePath: settingsPath },
    );
  }
  const message = error instanceof Error ? error.message : "unknown error";
  return createDiagnostic(
    "error",
    "settings-unreadable",
    `${scope} settings at ${settingsPath} could not be read: ${message}`,
    { sourcePath: settingsPath },
  );
}
