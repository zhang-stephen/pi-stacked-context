#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/**
 * @typedef {object} TextDiagnostic
 * @property {string} code
 * @property {string} message
 * @property {number} offset
 */

const BINARY_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".tgz"]);

const ALLOWED_SEQUENCE_COMPONENTS = new Set([
  0x200d, // zero width joiner
  0xfe0f, // variation selector 16
  0x20e3, // combining enclosing keycap
]);

const HAN_PATTERN = /^\p{Script=Han}$/u;
const PICTOGRAPHIC_PATTERN = /^\p{Extended_Pictographic}$/u;

/**
 * Validates the repository text policy for one file's bytes.
 *
 * Allowed characters are ASCII (tab and newline among control characters),
 * Han script characters, extended pictographic emoji, and the emoji sequence
 * components that join them. Everything else is rejected.
 *
 * @param {Uint8Array} bytes
 * @returns {TextDiagnostic[]}
 */
export function validateText(bytes) {
  /** @type {TextDiagnostic[]} */
  const diagnostics = [];
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    diagnostics.push({
      code: "bom",
      message: "File starts with a UTF-8 byte order mark.",
      offset: 0,
    });
  }

  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    diagnostics.push({ code: "invalid-utf8", message: "File is not valid UTF-8.", offset: 0 });
    return diagnostics;
  }

  let offset = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) {
      offset += character.length;
      continue;
    }
    if (!isAllowedCodePoint(codePoint, character)) {
      diagnostics.push({
        code: codePoint === 0x0d ? "cr" : "disallowed-character",
        message:
          codePoint === 0x0d
            ? "Carriage return found; text files must use LF line endings only."
            : `Disallowed character U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}.`,
        offset,
      });
    }
    offset += character.length;
  }
  return diagnostics;
}

/**
 * @param {number} codePoint
 * @param {string} character
 * @returns {boolean}
 */
function isAllowedCodePoint(codePoint, character) {
  if (codePoint === 0x09 || codePoint === 0x0a) {
    return true;
  }
  if (codePoint >= 0x20 && codePoint <= 0x7e) {
    return true;
  }
  if (ALLOWED_SEQUENCE_COMPONENTS.has(codePoint)) {
    return true;
  }
  if (codePoint >= 0x1f3fb && codePoint <= 0x1f3ff) {
    return true;
  }
  if (codePoint >= 0x1f1e6 && codePoint <= 0x1f1ff) {
    return true;
  }
  if (codePoint >= 0xe0020 && codePoint <= 0xe007f) {
    return true;
  }
  return HAN_PATTERN.test(character) || PICTOGRAPHIC_PATTERN.test(character);
}

/**
 * Lists tracked and untracked non-ignored files using Git so the policy covers
 * the whole repository rather than a hand-maintained list.
 *
 * @param {string} cwd
 * @returns {string[]}
 */
function listRepositoryFiles(cwd) {
  const result = spawnSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`git ls-files failed: ${(result.stderr || "").trim()}`);
  }
  return result.stdout
    .split("\0")
    .filter((entry) => entry.length > 0)
    .map((entry) => path.normalize(entry));
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
function isDeclaredBinary(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function main() {
  const cwd = process.cwd();
  /** @type {string[]} */
  let files;
  try {
    files = listRepositoryFiles(cwd);
  } catch (error) {
    process.stderr.write(`Text policy check failed: ${String(error)}\n`);
    process.exitCode = 1;
    return;
  }

  let checked = 0;
  let problems = 0;
  for (const relativePath of files) {
    if (isDeclaredBinary(relativePath)) {
      continue;
    }
    let bytes;
    try {
      bytes = readFileSync(path.join(cwd, relativePath));
    } catch (error) {
      problems += 1;
      process.stderr.write(`${relativePath}: unreadable (${String(error)})\n`);
      continue;
    }
    checked += 1;
    const diagnostics = validateText(bytes);
    for (const diagnostic of diagnostics) {
      problems += 1;
      process.stderr.write(
        `${relativePath}: ${diagnostic.offset}: [${diagnostic.code}] ${diagnostic.message}\n`,
      );
    }
  }

  if (problems > 0) {
    process.stderr.write(`Text policy check failed: ${problems} problem(s).\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(`Text policy check passed (${checked} files).\n`);
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
