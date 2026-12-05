import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, it } from "vitest";
import { validateText } from "../../scripts/check-text.mjs";

const scriptPath = fileURLToPath(new URL("../../scripts/check-text.mjs", import.meta.url));
const temporaryRoots: string[] = [];

interface CliResult {
  readonly status: number | null;
  readonly output: string;
}

function codesFor(bytes: Uint8Array): string[] {
  return validateText(bytes).map((diagnostic) => diagnostic.code);
}

async function createRepository(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-text-"));
  temporaryRoots.push(root);
  const init = spawnSync("git", ["init", "--quiet"], { cwd: root, encoding: "utf8" });
  if (init.status !== 0) {
    throw new Error(`git init failed in ${root}: ${init.stderr}`);
  }
  return root;
}

async function writeRepositoryFile(
  root: string,
  relativePath: string,
  content: string | Uint8Array,
) {
  const target = path.join(root, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

function runCli(cwd: string): CliResult {
  const result = spawnSync(process.execPath, [scriptPath], { cwd, encoding: "utf8" });
  if (result.error) {
    throw result.error;
  }
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

async function stage(root: string, relativePath: string): Promise<void> {
  const added = spawnSync("git", ["add", "--", relativePath], { cwd: root, encoding: "utf8" });
  if (added.status !== 0) {
    throw new Error(`git add failed for ${relativePath}: ${added.stderr}`);
  }
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("validateText", () => {
  it("accepts ASCII text", () => {
    assert.deepEqual(validateText(Buffer.from("Plain ASCII text.\nSecond line.\n", "utf8")), []);
  });

  it("accepts Han script characters and emoji", () => {
    const han = String.fromCodePoint(0x6c49, 0x5b57);
    const smile = String.fromCodePoint(0x1f642);
    const family = [0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467]
      .map((codePoint) => String.fromCodePoint(codePoint))
      .join("");
    const flag = String.fromCodePoint(0x1f1ef, 0x1f1f5);
    const thumbsUp = `${String.fromCodePoint(0x1f44d, 0x1f3fd)}`;

    for (const text of [`${han}\n`, `${smile}\n`, `${family}\n`, `${flag}\n`, `${thumbsUp}\n`]) {
      assert.deepEqual(validateText(Buffer.from(text, "utf8")), [], `expected ${text} to pass`);
    }
  });

  it("rejects carriage returns before newlines and on their own", () => {
    assert.deepEqual(codesFor(Buffer.from("a\r\nb\n", "utf8")), ["cr"]);
    assert.deepEqual(codesFor(Buffer.from("a\rb\n", "utf8")), ["cr"]);
  });

  it("rejects a UTF-8 byte order mark", () => {
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("abc\n", "utf8")]);

    assert.ok(codesFor(bytes).includes("bom"));
  });

  it("rejects malformed UTF-8", () => {
    assert.deepEqual(codesFor(Buffer.from([0x61, 0xff, 0x0a])), ["invalid-utf8"]);
  });

  it("rejects curly quotes, unicode dashes, arrows, and mathematical substitutes", () => {
    const forbidden = [
      0x201c, 0x201d, 0x2018, 0x2019, 0x2013, 0x2014, 0x2192, 0x2212, 0x00d7, 0x00a0,
    ];

    for (const codePoint of forbidden) {
      const text = `value ${String.fromCodePoint(codePoint)} value\n`;
      assert.deepEqual(
        codesFor(Buffer.from(text, "utf8")),
        ["disallowed-character"],
        `expected U+${codePoint.toString(16).toUpperCase()} to be rejected`,
      );
    }
  });
});

describe("check-text command", () => {
  it("passes a repository whose files satisfy the text policy", async () => {
    const root = await createRepository();
    await writeRepositoryFile(root, "docs/readme.md", "# Title\n\nPlain ASCII.\n");

    const result = runCli(root);

    assert.equal(result.status, 0, result.output);
  });

  it("reports an untracked file with a forbidden character", async () => {
    const root = await createRepository();
    await writeRepositoryFile(root, "docs/readme.md", "# Title\n");
    const dash = String.fromCodePoint(0x2013);
    await writeRepositoryFile(root, "docs/bad.md", `range 1${dash}2\n`);

    const result = runCli(root);

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /docs[\\/]bad\.md/);
    assert.match(result.output, /\[disallowed-character\]/);
  });

  it("reports a staged file with CRLF line endings", async () => {
    const root = await createRepository();
    await writeRepositoryFile(root, "docs/crlf.md", "first\r\nsecond\r\n");
    await stage(root, "docs/crlf.md");

    const result = runCli(root);

    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /\[cr\]/);
  });

  it("skips ignored files", async () => {
    const root = await createRepository();
    await writeRepositoryFile(root, ".gitignore", "ignored/\n");
    const dash = String.fromCodePoint(0x2013);
    await writeRepositoryFile(root, "ignored/bad.md", `range 1${dash}2\n`);

    const result = runCli(root);

    assert.equal(result.status, 0, result.output);
  });

  it("skips declared binary formats", async () => {
    const root = await createRepository();
    await writeRepositoryFile(
      root,
      "assets/logo.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x0d]),
    );

    const result = runCli(root);

    assert.equal(result.status, 0, result.output);
  });
});
