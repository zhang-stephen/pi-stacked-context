import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import {
  buildIgnorePatterns,
  describeIgnorePolicy,
  matchProjectAdapterCandidates,
  type ReadDirectory,
  resolveGlobalAdapterCandidate,
} from "../discovery/adapters.js";
import { comparePaths, isInside, pathKey, resolveHome } from "../discovery/paths.js";
import { findWorkspaceRoot } from "../discovery/roots.js";
import { AGENT_SKILLS_GLOBAL_DIRECTORY, AGENT_SKILLS_LOCAL_PATTERN } from "../config/defaults.js";
import { createDiagnostic, nativeErrorCode } from "../shared/diagnostics.js";
import type { Diagnostic, EffectiveConfig } from "../shared/types.js";

/**
 * Filesystem overrides for the two discovery calls whose failures have no
 * portable fixture. Production callers omit them and use the platform
 * defaults; tests use them to exercise unreadable and failing filesystems.
 */
export interface DiscoveryFileSystemOverrides {
  readonly readdir?: ReadDirectory | undefined;
  readonly realpath?: ((target: string) => Promise<string>) | undefined;
}

export interface SkillDiscoveryInput {
  cwd: string;
  config: EffectiveConfig;
  fileSystem?: DiscoveryFileSystemOverrides | undefined;
}

export interface SkillDiscoveryResult {
  skillPaths: string[];
  diagnostics: Diagnostic[];
  durationMs: number;
}

type CandidateChannel = "global" | "project";

interface CanonicalPath {
  readonly path: string | null;
  readonly code: string | null;
}

/**
 * Provenance identity of one candidate family. Standard Agent Skills sources
 * and user-declared adapters share discovery mechanics but never merge their
 * configuration fields or diagnostic descriptions.
 */
interface CandidateSource {
  readonly label: string;
  readonly field: string;
}

interface CandidateContext {
  readonly accepted: Map<string, string>;
  readonly diagnostics: Diagnostic[];
  readonly canonicalWorkspaceRoot: CanonicalPath;
  readonly realpath: (target: string) => Promise<string>;
}

interface CandidateRequest {
  readonly source: CandidateSource;
  readonly channel: CandidateChannel;
  readonly candidatePath: string;
}

/**
 * Discovers physical skill roots and returns them to Pi. No skill file is
 * ever read: Pi owns parsing, validation, precedence, and invocation.
 */
export async function discoverSkillRoots(
  input: SkillDiscoveryInput,
): Promise<SkillDiscoveryResult> {
  const startedAt = performance.now();
  const diagnostics: Diagnostic[] = [];

  if (!input.config.skills.enabled) {
    diagnostics.push(
      createDiagnostic("info", "skills-disabled", "Skill discovery is disabled by configuration."),
    );
    return { skillPaths: [], diagnostics, durationMs: elapsed(startedAt) };
  }

  const realpathImplementation = input.fileSystem?.realpath ?? realpath;
  const workspace = await findWorkspaceRoot(input.cwd, input.config.discovery.rootPatterns);
  const environment = process.env;
  const home = resolveHome(environment);
  const additionalIgnorePaths = input.config.discovery.additionalIgnorePaths;
  const ignorePatterns = buildIgnorePatterns(additionalIgnorePaths);
  diagnostics.push(
    createDiagnostic(
      "info",
      "ignore-policy",
      `Discovery root ${workspace.root}; ignoring ${describeIgnorePolicy(additionalIgnorePaths)}.`,
      { sourcePath: workspace.root },
    ),
  );

  const canonicalWorkspaceRoot = await canonicalPath(workspace.root, realpathImplementation);
  if (canonicalWorkspaceRoot.path === null) {
    diagnostics.push(
      createDiagnostic(
        "warning",
        "workspace-root-unreadable",
        `Workspace root ${workspace.root} could not be canonicalized (${canonicalWorkspaceRoot.code ?? "unknown error"}); project candidates are skipped because containment cannot be verified.`,
        { sourcePath: workspace.root },
      ),
    );
  }

  const context: CandidateContext = {
    accepted: new Map<string, string>(),
    diagnostics,
    canonicalWorkspaceRoot,
    realpath: realpathImplementation,
  };

  const agentSkills = input.config.skills.agentSkills;
  if (agentSkills.global) {
    await collectGlobalCandidate({
      context,
      source: { label: "Agent Skills", field: "skills.agentSkills.global" },
      value: AGENT_SKILLS_GLOBAL_DIRECTORY,
      environment,
      home,
    });
  }
  if (agentSkills.local) {
    await collectProjectCandidates({
      context,
      source: { label: "Agent Skills", field: "skills.agentSkills.local" },
      pattern: AGENT_SKILLS_LOCAL_PATTERN,
      workspaceRoot: workspace.root,
      ignorePatterns,
      readdir: input.fileSystem?.readdir,
    });
  }

  for (const adapterName of Object.keys(input.config.skills.adapters).sort(comparePaths)) {
    const adapter = input.config.skills.adapters[adapterName];
    if (adapter === undefined) {
      continue;
    }
    const label = `Adapter "${adapterName}"`;
    if (adapter.global !== null) {
      await collectGlobalCandidate({
        context,
        source: { label, field: `skills.adapters.${adapterName}.global` },
        value: adapter.global,
        environment,
        home,
      });
    }
    if (adapter.project !== null) {
      await collectProjectCandidates({
        context,
        source: { label, field: `skills.adapters.${adapterName}.project` },
        pattern: adapter.project,
        workspaceRoot: workspace.root,
        ignorePatterns,
        readdir: input.fileSystem?.readdir,
      });
    }
  }

  const skillPaths = [...context.accepted.values()].sort(comparePaths);
  return { skillPaths, diagnostics, durationMs: elapsed(startedAt) };
}

interface CollectGlobalInput {
  readonly context: CandidateContext;
  readonly source: CandidateSource;
  readonly value: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly home: string;
}

async function collectGlobalCandidate(input: CollectGlobalInput): Promise<void> {
  const resolved = resolveGlobalAdapterCandidate(input.value, input.environment, input.home);
  if (resolved.candidatePath === null) {
    input.context.diagnostics.push(
      createDiagnostic(
        "warning",
        "adapter-environment-missing",
        `${input.source.label} references environment variable ${resolved.missingVariable ?? "unknown"}, which is not set; the global candidate is skipped.`,
        { field: input.source.field },
      ),
    );
    return;
  }
  await addCandidate(input.context, {
    source: input.source,
    channel: "global",
    candidatePath: resolved.candidatePath,
  });
}

interface CollectProjectInput {
  readonly context: CandidateContext;
  readonly source: CandidateSource;
  readonly pattern: string;
  readonly workspaceRoot: string;
  readonly ignorePatterns: readonly string[];
  readonly readdir: ReadDirectory | undefined;
}

async function collectProjectCandidates(input: CollectProjectInput): Promise<void> {
  const match = await matchProjectAdapterCandidates({
    pattern: input.pattern,
    workspaceRoot: input.workspaceRoot,
    ignorePatterns: input.ignorePatterns,
    readdir: input.readdir,
  });
  if (match.unsafePattern !== null) {
    input.context.diagnostics.push(
      createDiagnostic(
        "error",
        "unsafe-pattern",
        `${input.source.label} project pattern is not a safe workspace-relative glob: ${match.unsafePattern}`,
        { field: input.source.field },
      ),
    );
    return;
  }
  if (match.failure !== null) {
    input.context.diagnostics.push(
      createDiagnostic(
        "error",
        "adapter-glob-failed",
        `${input.source.label} project pattern "${input.pattern}" could not be evaluated (${match.failure.code ?? "unknown error"}): ${match.failure.message}`,
        { field: input.source.field, sourcePath: input.workspaceRoot },
      ),
    );
    return;
  }
  for (const unreadable of match.unreadableDirectories) {
    input.context.diagnostics.push(
      createDiagnostic(
        "warning",
        "candidate-scan-unreadable",
        `${input.source.label} project scan could not read ${unreadable.directory} (${unreadable.code ?? "unknown error"}); skills below it are skipped.`,
        { field: input.source.field },
      ),
    );
  }
  if (match.candidates.length === 0) {
    input.context.diagnostics.push(
      createDiagnostic(
        "info",
        "project-pattern-empty",
        `${input.source.label} pattern "${input.pattern}" matched no directory below ${input.workspaceRoot}.`,
        { field: input.source.field, sourcePath: input.workspaceRoot },
      ),
    );
    return;
  }
  for (const candidatePath of match.candidates) {
    await addCandidate(input.context, {
      source: input.source,
      channel: "project",
      candidatePath,
    });
  }
}

/**
 * Validates one candidate and records it once per physical directory. A single
 * invalid candidate never fails the pass.
 */
async function addCandidate(context: CandidateContext, request: CandidateRequest): Promise<void> {
  const description = `${request.source.label} ${request.channel} candidate ${request.candidatePath}`;
  let stats: Awaited<ReturnType<typeof stat>>;
  try {
    stats = await stat(request.candidatePath);
  } catch (error) {
    const code = nativeErrorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      context.diagnostics.push(
        createDiagnostic("info", "candidate-missing", `${description} does not exist.`, {
          field: request.source.field,
        }),
      );
      return;
    }
    context.diagnostics.push(
      createDiagnostic(
        "warning",
        "candidate-unreadable",
        `${description} could not be inspected (${code ?? "unknown error"}).`,
        { field: request.source.field },
      ),
    );
    return;
  }
  if (!stats.isDirectory()) {
    context.diagnostics.push(
      createDiagnostic("warning", "candidate-not-directory", `${description} is not a directory.`, {
        field: request.source.field,
      }),
    );
    return;
  }
  try {
    await access(request.candidatePath, constants.R_OK | constants.X_OK);
  } catch (error) {
    context.diagnostics.push(
      createDiagnostic(
        "warning",
        "candidate-unreadable",
        `${description} is not readable (${nativeErrorCode(error) ?? "unknown error"}).`,
        { field: request.source.field },
      ),
    );
    return;
  }

  const canonical = await canonicalPath(request.candidatePath, context.realpath);
  if (canonical.path === null) {
    context.diagnostics.push(
      createDiagnostic(
        "warning",
        "candidate-unreadable",
        `${description} could not be canonicalized (${canonical.code ?? "unknown error"}).`,
        { field: request.source.field },
      ),
    );
    return;
  }

  if (request.channel === "project") {
    const workspaceRoot = context.canonicalWorkspaceRoot.path;
    if (workspaceRoot === null) {
      context.diagnostics.push(
        createDiagnostic(
          "warning",
          "candidate-containment-unavailable",
          `${description} was skipped because the workspace root could not be canonicalized and containment cannot be verified.`,
          { field: request.source.field },
        ),
      );
      return;
    }
    if (canonical.path !== workspaceRoot && !isInside(workspaceRoot, canonical.path)) {
      context.diagnostics.push(
        createDiagnostic(
          "warning",
          "candidate-outside-workspace",
          `${description} resolves outside the workspace root and is skipped.`,
          { field: request.source.field },
        ),
      );
      return;
    }
  }

  const key = pathKey(canonical.path);
  if (context.accepted.has(key)) {
    context.diagnostics.push(
      createDiagnostic(
        "info",
        "candidate-duplicate",
        `${description} resolves to the already discovered root ${canonical.path}.`,
        { field: request.source.field },
      ),
    );
    return;
  }
  context.accepted.set(key, canonical.path);
}

async function canonicalPath(
  target: string,
  implementation: (target: string) => Promise<string>,
): Promise<CanonicalPath> {
  try {
    return { path: await implementation(target), code: null };
  } catch (error) {
    if (error instanceof Error) {
      return { path: null, code: nativeErrorCode(error) };
    }
    throw error;
  }
}

function elapsed(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}
