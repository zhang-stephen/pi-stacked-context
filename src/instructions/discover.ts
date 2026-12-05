import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isInside } from "../discovery/paths.js";
import { nativeErrorCode } from "../shared/diagnostics.js";

/** Pi-native fallback order, applied once per directory. */
export const INSTRUCTION_FILENAMES = ["AGENTS.override.md", "AGENTS.md", "CLAUDE.md"] as const;

/** Stat codes that prove the candidate path does not exist, so fallback is safe. */
const ABSENT_PATH_CODES = new Set(["ENOENT", "ENOTDIR"]);

export interface InstructionCandidate {
  directory: string;
  selectedPath: string;
  scope: string;
  native: boolean;
}

/** The stat capability discovery needs, so a test or caller can supply its own view. */
export interface InstructionStatPort {
  stat(target: string): Promise<{ isFile(): boolean }>;
}

const nativeStatPort: InstructionStatPort = { stat: (target) => stat(target) };

export function isInstructionFileName(name: string): boolean {
  return (INSTRUCTION_FILENAMES as readonly string[]).includes(name);
}

/** Canonical absolute path, so a symlinked read and its source share one identity. */
export async function resolveInstructionPath(targetPath: string): Promise<string> {
  const absolute = path.resolve(targetPath);
  try {
    return await realpath(absolute);
  } catch {
    return absolute;
  }
}

/** Soft scope label derived from the source directory, relative to cwd. */
export function instructionScope(directory: string, cwd: string): string {
  const relative = path.relative(cwd, directory);
  return path.join(relative.length === 0 ? "." : relative, "**");
}

/**
 * Discovers the instruction chain for a successfully read file. Only
 * directories strictly below cwd are extension-managed; the cwd directory
 * itself is Pi-native and marked so the planner can exclude it. Ancestors above
 * cwd are never visited, and the read file is never treated as a directory.
 */
export async function discoverInstructionChain(
  targetPath: string,
  cwd: string,
  statPort: InstructionStatPort = nativeStatPort,
): Promise<InstructionCandidate[]> {
  const resolvedCwd = await resolveInstructionPath(cwd);
  const resolvedTarget = await resolveInstructionPath(targetPath);
  if (!isInside(resolvedCwd, resolvedTarget)) {
    return [];
  }

  const candidates: InstructionCandidate[] = [];
  let directory = path.dirname(resolvedTarget);
  while (true) {
    const native = directory === resolvedCwd;
    const selectedPath = await selectInstructionFile(directory, statPort);
    if (selectedPath !== null && selectedPath !== resolvedTarget) {
      candidates.push({
        directory,
        selectedPath,
        scope: instructionScope(directory, resolvedCwd),
        native,
      });
    }
    if (native) {
      break;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return candidates.reverse();
}

/**
 * Selects at most one file per directory. Only a proven absence falls through
 * to the next filename: any other stat failure stays selected, so the read
 * attempt reports an explicit unreadable diagnostic instead of silently
 * skipping a source that may exist.
 */
async function selectInstructionFile(
  directory: string,
  statPort: InstructionStatPort,
): Promise<string | null> {
  for (const filename of INSTRUCTION_FILENAMES) {
    const candidate = path.join(directory, filename);
    try {
      const stats = await statPort.stat(candidate);
      if (stats.isFile()) {
        return candidate;
      }
    } catch (error) {
      if (!isAbsentPathError(error)) {
        return candidate;
      }
    }
  }
  return null;
}

function isAbsentPathError(error: unknown): boolean {
  const code = nativeErrorCode(error);
  return code !== null && ABSENT_PATH_CODES.has(code);
}
