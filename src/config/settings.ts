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

/**
 * Narrow port over the settings library. Layers are read on demand so the
 * caller decides whether a project layer may be touched at all.
 */
export interface SettingsPort {
  readLayer(scope: SettingsScope): Promise<SettingsLayerSnapshot>;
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

export function createSettingsPort(options: SettingsPortOptions): SettingsPort {
  const agentDir = path.resolve(options.agentDir ?? resolveDefaultAgentDir());
  const cwd = path.resolve(options.cwd);
  const adapter = createJsonFileStorageAdapter(settingsStorageSchema, { agentDir, cwd });

  return {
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
  const resolvedCwd = path.resolve(cwd);
  const trusted = ctx.isProjectTrusted();
  const settingsPort = port ?? createSettingsPort({ cwd: resolvedCwd });
  const diagnostics: Diagnostic[] = [];

  const globalSnapshot = await readLayerSafely(settingsPort, "global");
  diagnostics.push(...globalSnapshot.diagnostics);
  const globalLayer = parseConfigurationLayer(globalSnapshot.data, "global", globalSnapshot.path);
  diagnostics.push(...globalLayer.diagnostics);

  let projectLayer: ConfigurationLayer = {};
  let projectSettingsPath: string | undefined;
  if (trusted) {
    const projectSnapshot = await readLayerSafely(settingsPort, "project");
    projectSettingsPath = projectSnapshot.path;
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
