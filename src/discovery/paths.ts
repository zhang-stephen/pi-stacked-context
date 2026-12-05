import os from "node:os";
import path from "node:path";

const ENVIRONMENT_PATTERN =
  /\$(?:\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}|([A-Za-z_][A-Za-z0-9_]*))/g;

const DRIVE_PREFIX_PATTERN = /^[A-Za-z]:/;

export interface ExpandedPathValue {
  path: string;
  missingVariable?: string;
}

/**
 * Workspace containment through `path.relative`, so sibling directories that
 * merely share a string prefix are never treated as descendants.
 */
export function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative.length === 0 || path.isAbsolute(relative)) {
    return false;
  }
  return relative !== ".." && !relative.startsWith(`..${path.sep}`);
}

/**
 * Resolves the home directory used for `$HOME` and `~`. Home is the
 * environment `HOME` value when present so tests and shells stay hermetic on
 * every platform, otherwise the operating-system home directory.
 */
export function resolveHome(environment: NodeJS.ProcessEnv): string {
  const configuredHome = environment.HOME;
  if (configuredHome !== undefined && configuredHome.trim().length > 0) {
    return path.resolve(configuredHome.trim());
  }
  return os.homedir();
}

/**
 * Expands the documented `$NAME`, `${NAME}`, `${NAME:-default}`, and `~` forms.
 * No shell is invoked: anything else is kept literally and simply fails to
 * resolve as a directory.
 */
export function expandPathValue(
  value: string,
  environment: NodeJS.ProcessEnv,
  home: string,
): ExpandedPathValue {
  let missingVariable: string | undefined;
  const replaced = value.replace(
    ENVIRONMENT_PATTERN,
    (match: string, bracedName?: string, fallback?: string, plainName?: string): string => {
      const name = bracedName ?? plainName ?? "";
      const configured = nonEmpty(environment[name]);
      if (configured !== undefined) {
        return configured;
      }
      if (name === "HOME") {
        return home;
      }
      if (fallback !== undefined) {
        return fallback;
      }
      missingVariable = missingVariable ?? name;
      return match;
    },
  );
  if (missingVariable !== undefined) {
    return { path: replaced, missingVariable };
  }
  return { path: applyHomeShorthand(replaced, home) };
}

/**
 * Appends exactly one `skills` segment. A directory already named `skills`
 * is used as is, so `.claude` and `.claude/skills` are both accepted.
 */
export function appendSkillsSuffix(directory: string): string {
  return path.basename(directory) === "skills" ? directory : path.join(directory, "skills");
}

/**
 * Platform-native identity key used for physical-path deduplication. The
 * platform is an input so Windows case folding is covered by a pure string
 * unit test instead of a Windows runner.
 */
export function pathKey(candidate: string, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? candidate.toLowerCase() : candidate;
}

/** Deterministic code-unit ordering; it is not skill-name precedence. */
export function comparePaths(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

/**
 * A marker name or scan boundary must narrow the names it matches. A pattern
 * whose remaining text after removing the `*` and `?` wildcards has no letter
 * or digit is a wildcard-only pattern such as `*`, `**`, `?*`, `[!.]*`, or
 * `{,.*}*`, and it matches essentially every entry.
 */
export function isWildcardOnlyGlob(pattern: string): boolean {
  return !/[\p{L}\p{N}]/u.test(pattern.replace(/[*?]/g, ""));
}

/**
 * Validates a workspace-relative glob used for project adapters and additional
 * ignores. Absolute, drive, UNC, home-shorthand, parent-escaping, negated, and
 * wildcard-only patterns are rejected so a project scan cannot leave its
 * workspace or prune every directory.
 */
export function workspaceRelativePatternProblem(pattern: string): string | null {
  const candidate = pattern.trim();
  if (candidate.length === 0) {
    return "must not be empty";
  }
  if (candidate.includes("\0")) {
    return "must not contain NUL bytes";
  }
  if (
    path.isAbsolute(candidate) ||
    DRIVE_PREFIX_PATTERN.test(candidate) ||
    candidate.startsWith("\\\\") ||
    candidate.startsWith("//")
  ) {
    return "must be relative to the workspace root";
  }
  if (candidate.startsWith("~")) {
    return "must not start with a home shorthand";
  }
  if (candidate.startsWith("!")) {
    return "must not start with a glob negation";
  }
  if (isWildcardOnlyGlob(candidate)) {
    return "must contain literal path text, not only glob wildcards";
  }
  if (candidate.split(/[/\\]/).some((segment) => segment === "..")) {
    return "must not escape the workspace root";
  }
  return null;
}

function applyHomeShorthand(value: string, home: string): string {
  if (value === "~") {
    return home;
  }
  if (value.startsWith("~/") || value.startsWith(`~${path.sep}`)) {
    return path.join(home, value.slice(2));
  }
  return value;
}

function nonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}
