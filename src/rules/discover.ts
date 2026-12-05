import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";
import { BUILT_IN_IGNORE_PATHS } from "../config/defaults.js";
import {
  buildIgnorePatterns,
  createGlobRuntime,
  type ReadDirectory,
} from "../discovery/adapters.js";
import { comparePaths, isInside, pathKey } from "../discovery/paths.js";
import { createDiagnostic, nativeErrorCode } from "../shared/diagnostics.js";
import type { Diagnostic } from "../shared/types.js";
import type { RuleSource } from "./bundles.js";
import { ruleSourceId } from "./state.js";

/** Harness-owned rule trees, relative to every directory in the discovery range. */
export const RULE_SOURCE_DIRECTORIES = [".agents", ".claude"] as const;

/** Instruction context files and system files are never rule bundle sources. */
export const SKIPPED_RULE_FILENAMES: ReadonlySet<string> = new Set([
  "SYSTEM.md",
  "APPEND_SYSTEM.md",
  "AGENTS.md",
  "AGENTS.override.md",
  "CLAUDE.md",
]);

const ABSENT_PATH_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);

/** Realpath port, so tests can inject the failures a filesystem cannot stage. */
export type RealpathPort = (targetPath: string) => Promise<string>;

const defaultRealpath: RealpathPort = async (targetPath) => realpath(targetPath);

const FRONTMATTER_PATTERN = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

const PATHS_KEY_PATTERN = /^\s*paths\s*:/;

const RULE_FILE_GLOB = "**/*.md";

export interface RuleDiscoveryOptions {
  readonly additionalIgnorePaths?: readonly string[];
  /** Narrow readdir port so tests can simulate an unreadable intermediate directory. */
  readonly readdir?: ReadDirectory | undefined;
}

export interface RuleDiscoveryResult {
  sources: RuleSource[];
  diagnostics: Diagnostic[];
}

/**
 * Canonical path when it exists, so a symlinked write and its source share one
 * identity. A target that does not exist yet, such as the file named by a
 * successful write or edit, is canonicalized through its nearest existing
 * ancestor with the missing suffix re-appended; otherwise an 8.3 short root and
 * its long replacement would compare as different directories. Only absent
 * segments justify that fallback: any other failure keeps the absolute input
 * form, so containment still rejects an alias it could not canonicalize instead
 * of accepting the identity of an ancestor.
 */
export async function resolveRulePath(
  targetPath: string,
  realpathPort: RealpathPort = defaultRealpath,
): Promise<string> {
  const absolute = path.resolve(targetPath);
  const missingSegments: string[] = [];
  let current = absolute;
  while (true) {
    try {
      const canonical = await realpathPort(current);
      return missingSegments.length === 0
        ? canonical
        : path.join(canonical, ...[...missingSegments].reverse());
    } catch (error) {
      if (!isAbsentPathError(error)) {
        return absolute;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return absolute;
      }
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

/**
 * Conditional frontmatter such as `paths:` has harness-specific semantics. It is
 * detected from text only and never evaluated, so a conditional file is skipped
 * instead of being applied to a broader scope.
 */
export function isConditionalRuleSource(content: string): boolean {
  const frontmatter = FRONTMATTER_PATTERN.exec(content);
  if (frontmatter === null) {
    return false;
  }
  return (frontmatter[1] ?? "").split(/\r?\n/).some((line) => PATHS_KEY_PATTERN.test(line));
}

/** Normalized workspace-relative scope for a target directory, or null when it escapes. */
export async function ruleScopeForDirectory(
  workspaceRoot: string,
  directory: string,
): Promise<string | null> {
  const canonicalRoot = await resolveRulePath(workspaceRoot);
  const canonicalDirectory = await resolveRulePath(directory);
  if (pathKey(canonicalRoot) === pathKey(canonicalDirectory)) {
    return ".";
  }
  if (!isInside(canonicalRoot, canonicalDirectory)) {
    return null;
  }
  const relative = path.relative(canonicalRoot, canonicalDirectory);
  return relative.length === 0 ? "." : path.normalize(relative);
}

/** Workspace root through the scope directory, inclusive and root first. */
export async function ruleDirectoryChain(root: string, scope: string): Promise<string[]> {
  const canonicalRoot = await resolveRulePath(root);
  return buildDirectoryChain(canonicalRoot, path.resolve(canonicalRoot, scope));
}

/**
 * Recursively enumerates `.agents/rules` and `.claude/rules` for every ancestor
 * directory from the workspace root through the scope, inclusive. Directory
 * symlinks are never followed, and rule files that resolve outside the
 * workspace are reported and skipped.
 */
export async function discoverRulePack(
  root: string,
  scope: string,
  options: RuleDiscoveryOptions = {},
): Promise<RuleDiscoveryResult> {
  const canonicalRoot = await resolveRulePath(root);
  const scopeDirectory = path.resolve(canonicalRoot, scope);
  const chain = buildDirectoryChain(canonicalRoot, scopeDirectory);
  if (chain.length === 0) {
    return {
      sources: [],
      diagnostics: [
        createDiagnostic(
          "warning",
          "rule-scope-outside-workspace",
          `Scope ${scope} resolves outside workspace root ${canonicalRoot}, so no rule source was read.`,
          { sourcePath: scopeDirectory },
        ),
      ],
    };
  }

  const diagnostics: Diagnostic[] = [];
  const ignorePatterns = buildIgnorePatterns(options.additionalIgnorePaths ?? []);
  const sources = new Map<string, RuleSource>();
  const reportedUnreadable = new Set<string>();

  for (const directory of chain) {
    if ((BUILT_IN_IGNORE_PATHS as readonly string[]).includes(path.basename(directory))) {
      continue;
    }
    for (const sourceDirectory of RULE_SOURCE_DIRECTORIES) {
      const ruleDirectory = path.join(directory, sourceDirectory, "rules");
      let stats: { isDirectory(): boolean };
      try {
        stats = await stat(ruleDirectory);
      } catch (error) {
        if (!isAbsentPathError(error)) {
          diagnostics.push(
            createDiagnostic(
              "warning",
              "rule-directory-unreadable",
              `Rule directory ${ruleDirectory} could not be inspected (${nativeErrorCode(error) ?? "unknown error"}).`,
              { sourcePath: ruleDirectory },
            ),
          );
        }
        continue;
      }
      if (!stats.isDirectory()) {
        continue;
      }

      const canonicalRuleDirectory = await resolveRulePath(ruleDirectory);
      if (!isInside(canonicalRoot, canonicalRuleDirectory)) {
        diagnostics.push(
          createDiagnostic(
            "warning",
            "rule-source-outside-workspace",
            `Rule directory ${ruleDirectory} resolves outside workspace root ${canonicalRoot}, so its files are not used.`,
            { sourcePath: ruleDirectory },
          ),
        );
        continue;
      }

      await collectRuleFiles({
        canonicalRoot,
        canonicalRuleDirectory,
        ignorePatterns,
        sources,
        diagnostics,
        reportedUnreadable,
        readdir: options.readdir,
      });
    }
  }

  return {
    sources: [...sources.values()].sort((left, right) =>
      comparePaths(
        path.normalize(left.workspaceRelativePath),
        path.normalize(right.workspaceRelativePath),
      ),
    ),
    diagnostics,
  };
}

/** Sources only; callers that need skipped-file and unreadable diagnostics use `discoverRulePack`. */
export async function discoverRuleSources(
  root: string,
  scope: string,
  options: RuleDiscoveryOptions = {},
): Promise<RuleSource[]> {
  const pack = await discoverRulePack(root, scope, options);
  return pack.sources;
}

interface CollectRuleFilesInput {
  readonly canonicalRoot: string;
  readonly canonicalRuleDirectory: string;
  readonly ignorePatterns: readonly string[];
  readonly sources: Map<string, RuleSource>;
  readonly diagnostics: Diagnostic[];
  /** Reported `code`/directory pairs, so an aliased rule directory reports once. */
  readonly reportedUnreadable: Set<string>;
  readonly readdir: ReadDirectory | undefined;
}

async function collectRuleFiles(input: CollectRuleFilesInput): Promise<void> {
  const runtime = createGlobRuntime(input.readdir);
  let matches: string[];
  try {
    matches = await glob(RULE_FILE_GLOB, {
      cwd: input.canonicalRuleDirectory,
      absolute: true,
      onlyFiles: true,
      dot: true,
      followSymbolicLinks: false,
      expandDirectories: false,
      ignore: [...input.ignorePatterns],
      fs: { readdir: runtime.readdir },
    });
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    input.diagnostics.push(
      createDiagnostic(
        "warning",
        "rule-scan-failed",
        `Rule directory ${input.canonicalRuleDirectory} could not be scanned (${nativeErrorCode(error) ?? "unknown error"}): ${error.message}`,
        { sourcePath: input.canonicalRuleDirectory },
      ),
    );
    return;
  }

  for (const unreadable of runtime.unreadableDirectories()) {
    const reportKey = `${unreadable.code ?? "unknown error"}\u0000${unreadable.directory}`;
    if (input.reportedUnreadable.has(reportKey)) {
      continue;
    }
    input.reportedUnreadable.add(reportKey);
    input.diagnostics.push(
      createDiagnostic(
        "warning",
        "rule-scan-unreadable",
        `Rule scan could not read ${unreadable.directory} (${unreadable.code ?? "unknown error"}); rule files below it are skipped.`,
        { sourcePath: unreadable.directory },
      ),
    );
  }

  for (const match of matches) {
    const canonicalFile = await resolveRulePath(match);
    if (!isInside(input.canonicalRoot, canonicalFile)) {
      input.diagnostics.push(
        createDiagnostic(
          "warning",
          "rule-source-outside-workspace",
          `Rule file ${match} resolves outside workspace root ${input.canonicalRoot}, so it is not used.`,
          { sourcePath: match },
        ),
      );
      continue;
    }
    if (SKIPPED_RULE_FILENAMES.has(path.basename(canonicalFile))) {
      continue;
    }

    let content: string;
    try {
      content = await readFile(canonicalFile, "utf8");
    } catch (error) {
      input.diagnostics.push(
        createDiagnostic(
          "warning",
          "rule-source-unreadable",
          `Rule file ${canonicalFile} could not be read (${nativeErrorCode(error) ?? "unknown error"}).`,
          { sourcePath: canonicalFile },
        ),
      );
      continue;
    }
    if (isConditionalRuleSource(content)) {
      input.diagnostics.push(
        createDiagnostic(
          "info",
          "rule-conditional-skipped",
          `Rule file ${canonicalFile} uses conditional frontmatter and is not applied to the scope bundle.`,
          { sourcePath: canonicalFile },
        ),
      );
      continue;
    }

    const workspaceRelativePath = path.relative(input.canonicalRoot, canonicalFile);
    if (workspaceRelativePath.length === 0) {
      continue;
    }
    const sourceId = ruleSourceId(canonicalFile);
    if (input.sources.has(sourceId)) {
      continue;
    }
    input.sources.set(sourceId, {
      sourceId,
      sourcePath: canonicalFile,
      workspaceRelativePath: path.normalize(workspaceRelativePath),
      content,
    });
  }
}

function buildDirectoryChain(canonicalRoot: string, scopeDirectory: string): string[] {
  if (
    pathKey(scopeDirectory) !== pathKey(canonicalRoot) &&
    !isInside(canonicalRoot, scopeDirectory)
  ) {
    return [];
  }
  const chain: string[] = [];
  let current = scopeDirectory;
  while (true) {
    chain.push(current);
    if (pathKey(current) === pathKey(canonicalRoot)) {
      return chain.reverse();
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return [];
    }
    current = parent;
  }
}

function isAbsentPathError(error: unknown): boolean {
  const code = nativeErrorCode(error);
  return code !== null && ABSENT_PATH_CODES.has(code);
}
