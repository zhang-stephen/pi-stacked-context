import path from "node:path";
import { glob } from "tinyglobby";
import { isWildcardOnlyGlob } from "./paths.js";

const DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

const MARKER_MATCH_OPTIONS = {
  absolute: true,
  onlyFiles: false,
  onlyDirectories: false,
  dot: true,
  expandDirectories: false,
  followSymbolicLinks: false,
} as const;

export interface WorkspaceRootResult {
  root: string;
  matchedPattern?: string;
}

/**
 * Validates a root marker pattern. Markers identify a basename in an ancestor
 * directory, so filesystem paths, separators, parent escapes, and wildcard-only
 * patterns that match every entry are rejected.
 */
export function rootPatternProblem(pattern: string): string | null {
  const candidate = pattern.trim();
  if (candidate.length === 0) {
    return "must not be empty";
  }
  if (candidate.includes("\0")) {
    return "must not contain NUL bytes";
  }
  if (candidate === "." || candidate === "..") {
    return "must not be a relative path segment";
  }
  if (
    path.isAbsolute(candidate) ||
    DRIVE_PREFIX_PATTERN.test(candidate) ||
    candidate.startsWith("\\\\") ||
    candidate.startsWith("//")
  ) {
    return "must be a marker name, not a filesystem path";
  }
  if (candidate.includes("/") || candidate.includes("\\")) {
    return "must not contain path separators";
  }
  if (isWildcardOnlyGlob(candidate)) {
    return "is too broad to identify a workspace root";
  }
  return null;
}

/**
 * Selects the nearest ancestor directory that contains a configured marker.
 * `.git` may be a file or a directory, and the search never continues above
 * the selected root.
 */
export async function findWorkspaceRoot(
  cwd: string,
  rootPatterns: readonly string[],
): Promise<WorkspaceRootResult> {
  const start = path.resolve(cwd);
  if (rootPatterns.length === 0) {
    return { root: start };
  }

  let directory = start;
  while (true) {
    const matchedPattern = await matchMarkerIn(directory, rootPatterns);
    if (matchedPattern !== undefined) {
      return { root: directory, matchedPattern };
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return { root: start };
    }
    directory = parent;
  }
}

async function matchMarkerIn(
  directory: string,
  rootPatterns: readonly string[],
): Promise<string | undefined> {
  for (const pattern of rootPatterns) {
    if (rootPatternProblem(pattern) !== null) {
      continue;
    }
    let matches: string[];
    try {
      matches = await glob(pattern, { ...MARKER_MATCH_OPTIONS, cwd: directory });
    } catch (error) {
      // An ancestor that cannot be read is a miss, not a reason to fail discovery.
      if (error instanceof Error) {
        continue;
      }
      throw error;
    }
    if (matches.length > 0) {
      return pattern;
    }
  }
  return undefined;
}
