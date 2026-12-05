import type { Dirent } from "node:fs";
import { readdir as nodeReaddir } from "node:fs";
import path from "node:path";
import { glob } from "tinyglobby";
import { BUILT_IN_IGNORE_PATHS } from "../config/defaults.js";
import { nativeErrorCode } from "../shared/diagnostics.js";
import {
  appendSkillsSuffix,
  comparePaths,
  expandPathValue,
  workspaceRelativePatternProblem,
} from "./paths.js";

export interface GlobalAdapterCandidate {
  candidatePath: string | null;
  missingVariable: string | null;
}

/**
 * Read-one-directory port shaped like the `fdir` crawl call. The default is
 * `node:fs`; tests override it to record or simulate crawl failures.
 */
export type ReadDirectory = (
  directory: string,
  options: { withFileTypes: true },
  callback: (error: NodeJS.ErrnoException | null, entries: Dirent[]) => void,
) => void;

/** A directory the project crawl could not read, with its native error code. */
export interface UnreadableDirectory {
  readonly directory: string;
  readonly code: string | null;
}

/** A glob evaluation failure, as opposed to an unsafe configured pattern. */
export interface GlobFailure {
  readonly message: string;
  readonly code: string | null;
}

/**
 * One glob crawl's filesystem port and the directories its crawl could not
 * read. Without it a readdir failure is silently swallowed by the crawler.
 */
export interface GlobRuntime {
  readonly readdir: typeof nodeReaddir;
  unreadableDirectories(): UnreadableDirectory[];
}

/**
 * Wraps a real or injected readdir so a crawl's per-directory failures are
 * recorded with their native error code instead of disappearing.
 */
export function createGlobRuntime(readdir: ReadDirectory = nodeReaddir): GlobRuntime {
  const unreadableDirectories: UnreadableDirectory[] = [];
  const recording: ReadDirectory = (directory, options, callback) => {
    readdir(directory, options, (error, entries) => {
      if (error) {
        unreadableDirectories.push({
          directory: path.resolve(directory),
          code: nativeErrorCode(error),
        });
      }
      callback(error, entries ?? []);
    });
  };
  return {
    readdir: recording as unknown as typeof nodeReaddir,
    unreadableDirectories: () => sortUnreadable([...unreadableDirectories]),
  };
}

export interface ProjectAdapterMatchInput {
  readonly pattern: string;
  readonly workspaceRoot: string;
  readonly ignorePatterns: readonly string[];
  readonly readdir?: ReadDirectory | undefined;
}

export interface ProjectAdapterMatch {
  readonly candidates: readonly string[];
  readonly unsafePattern: string | null;
  readonly failure: GlobFailure | null;
  readonly unreadableDirectories: readonly UnreadableDirectory[];
}

/**
 * Resolves a user-level adapter directory. User-level candidates are explicit
 * allowlisted roots, so they may resolve through symlinks; the `skills`
 * suffix is still appended with native path operations.
 */
export function resolveGlobalAdapterCandidate(
  value: string,
  environment: NodeJS.ProcessEnv,
  home: string,
): GlobalAdapterCandidate {
  const expanded = expandPathValue(value, environment, home);
  if (expanded.missingVariable !== undefined) {
    return { candidatePath: null, missingVariable: expanded.missingVariable };
  }
  return {
    candidatePath: appendSkillsSuffix(path.resolve(expanded.path)),
    missingVariable: null,
  };
}

/**
 * Builds the glob ignore list: built-in directory names at any depth plus the
 * additional workspace-relative directory patterns. Additional settings can
 * only add ignores, never remove the built-in safety entries.
 */
export function buildIgnorePatterns(additionalIgnorePaths: readonly string[]): string[] {
  const patterns: string[] = [];
  for (const name of BUILT_IN_IGNORE_PATHS) {
    patterns.push(`**/${name}`, `**/${name}/**`);
  }
  for (const additionalPath of additionalIgnorePaths) {
    if (workspaceRelativePatternProblem(additionalPath) !== null) {
      continue;
    }
    patterns.push(additionalPath, `${additionalPath}/**`);
  }
  return patterns;
}

/** Describes the applied ignore policy without printing environment values. */
export function describeIgnorePolicy(additionalIgnorePaths: readonly string[]): string {
  const configured = additionalIgnorePaths.filter(
    (additionalPath) => workspaceRelativePatternProblem(additionalPath) === null,
  );
  return [...BUILT_IN_IGNORE_PATHS, ...configured].join(", ");
}

/**
 * Matches one project adapter pattern below the workspace root. Patterns are
 * anchored at the root regardless of cwd depth, directory symlinks are never
 * traversed, and results stay native platform paths. Directories the crawl
 * cannot read are reported with their native error code instead of being
 * dropped silently.
 */
export async function matchProjectAdapterCandidates(
  input: ProjectAdapterMatchInput,
): Promise<ProjectAdapterMatch> {
  const unsafePattern = workspaceRelativePatternProblem(input.pattern);
  if (unsafePattern !== null) {
    return { candidates: [], unsafePattern, failure: null, unreadableDirectories: [] };
  }

  const runtime = createGlobRuntime(input.readdir);

  let matches: string[];
  try {
    matches = await glob(input.pattern, {
      cwd: input.workspaceRoot,
      absolute: true,
      onlyDirectories: true,
      followSymbolicLinks: false,
      dot: true,
      expandDirectories: false,
      ignore: [...input.ignorePatterns],
      fs: { readdir: runtime.readdir },
    });
  } catch (error) {
    if (error instanceof Error) {
      return {
        candidates: [],
        unsafePattern: null,
        failure: { message: error.message, code: nativeErrorCode(error) },
        unreadableDirectories: runtime.unreadableDirectories(),
      };
    }
    throw error;
  }

  const candidates: string[] = [];
  for (const match of matches) {
    candidates.push(appendSkillsSuffix(path.normalize(match)));
  }
  return {
    candidates,
    unsafePattern: null,
    failure: null,
    unreadableDirectories: runtime.unreadableDirectories(),
  };
}

function sortUnreadable(entries: UnreadableDirectory[]): UnreadableDirectory[] {
  return entries.sort((left, right) => comparePaths(left.directory, right.directory));
}
