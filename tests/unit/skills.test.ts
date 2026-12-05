import assert from "node:assert/strict";
import { type Dirent, readdir as nodeReaddir } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";
import { createDefaultConfig } from "../../src/config/defaults.js";
import { isInside } from "../../src/discovery/paths.js";
import type { AgentSkillsConfig, SkillAdapter } from "../../src/shared/types.js";
import type { SkillDiscoveryInput, SkillDiscoveryResult } from "../../src/skills/discover.js";
import { discoverSkillRoots } from "../../src/skills/discover.js";

interface SkillRepository {
  readonly root: string;
  readonly repo: string;
  readonly cwd: string;
  readonly home: string;
  readonly canonicalRepo: string;
}

const temporaryRoots: string[] = [];

async function createDirectory(target: string): Promise<string> {
  await mkdir(target, { recursive: true });
  return target;
}

async function createSkillRepository(): Promise<SkillRepository> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-skills-"));
  temporaryRoots.push(root);
  const repo = path.join(root, "repo");
  const home = path.join(root, "home");
  await createDirectory(path.join(repo, ".git"));
  await createDirectory(path.join(repo, ".claude", "skills"));
  await createDirectory(path.join(repo, "A", ".agents", "skills"));
  await createDirectory(path.join(repo, "A", "B", "C", ".claude", "skills"));
  await createDirectory(path.join(repo, "A", "node_modules", "ignored", ".claude", "skills"));
  await createDirectory(home);
  return {
    root,
    repo,
    cwd: path.join(repo, "A", "B"),
    home,
    canonicalRepo: await realpath(repo),
  };
}

function repositoryPath(fixture: SkillRepository, ...segments: string[]): string {
  return path.join(fixture.canonicalRepo, ...segments);
}

const disabledAdapters: Record<string, SkillAdapter> = {
  agents: { global: null, project: null },
  claude: { global: null, project: null },
  opencode: { global: null, project: null },
  dsh: { global: null, project: null },
};

interface ConfigPatch {
  readonly adapters?: Record<string, SkillAdapter>;
  readonly agentSkills?: AgentSkillsConfig;
  readonly rootPatterns?: string[];
  readonly additionalIgnorePaths?: string[];
  readonly skillsEnabled?: boolean;
}

function createConfig(patch: ConfigPatch = {}) {
  const base = createDefaultConfig();
  // Adapter-focused tests replace the adapter map to isolate one channel, so the
  // standard sources default off unless a test enables them explicitly.
  const agentSkills =
    patch.agentSkills ??
    (patch.adapters === undefined ? base.skills.agentSkills : { global: false, local: false });
  return {
    ...base,
    discovery: {
      rootPatterns: patch.rootPatterns ?? base.discovery.rootPatterns,
      additionalIgnorePaths: patch.additionalIgnorePaths ?? base.discovery.additionalIgnorePaths,
    },
    skills: {
      enabled: patch.skillsEnabled ?? base.skills.enabled,
      agentSkills,
      adapters: patch.adapters ?? base.skills.adapters,
    },
  };
}

function useIsolatedHome(fixture: SkillRepository): void {
  vi.stubEnv("HOME", fixture.home);
  vi.stubEnv("DSH_HOME", undefined);
}

function discover(
  fixture: SkillRepository,
  config: ReturnType<typeof createConfig>,
  cwd: string = fixture.cwd,
  fileSystem?: SkillDiscoveryInput["fileSystem"],
): Promise<SkillDiscoveryResult> {
  return discoverSkillRoots({ cwd, config, fileSystem });
}

type ReadDirectory = NonNullable<NonNullable<SkillDiscoveryInput["fileSystem"]>["readdir"]>;

/** Wraps `node:fs` readdir so a chosen directory fails with a native error code. */
function simulatedReadDirectory(
  shouldFail: (directory: string) => boolean,
  code: string,
): ReadDirectory {
  const implementation = (
    directory: string,
    options: { withFileTypes: true },
    callback: (error: NodeJS.ErrnoException | null, entries: Dirent[]) => void,
  ): void => {
    if (shouldFail(directory)) {
      callback(Object.assign(new Error(`simulated ${code} for ${directory}`), { code }), []);
      return;
    }
    nodeReaddir(directory, options, callback);
  };
  return implementation as unknown as ReadDirectory;
}

function throwingReadDirectory(message: string, code: string): ReadDirectory {
  const implementation = (): void => {
    throw Object.assign(new Error(message), { code });
  };
  return implementation as unknown as ReadDirectory;
}

function errorCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error) {
    const code: unknown = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  }
  return undefined;
}

async function createDirectorySymlink(target: string, linkPath: string): Promise<boolean> {
  try {
    await symlink(target, linkPath, "dir");
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code === "EPERM" || code === "EACCES" || code === "ENOSYS" || code === "EINVAL") {
      return false;
    }
    throw error;
  }
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("standard Agent Skills discovery", () => {
  it("discovers the standard local directories when adapters are disabled", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: disabledAdapters,
        agentSkills: { global: false, local: true },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, "A", ".agents", "skills")]);
  });

  it("discovers the standard user directory when adapters are disabled", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const userSkills = await createDirectory(path.join(fixture.home, ".agents", "skills"));

    const result = await discover(
      fixture,
      createConfig({
        adapters: disabledAdapters,
        agentSkills: { global: true, local: false },
      }),
    );

    assert.deepEqual(result.skillPaths, [await realpath(userSkills)]);
  });

  it("disables the user and local standard channels independently", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    await createDirectory(path.join(fixture.home, ".agents", "skills"));

    const localOnly = await discover(
      fixture,
      createConfig({
        adapters: disabledAdapters,
        agentSkills: { global: false, local: true },
      }),
    );
    assert.deepEqual(localOnly.skillPaths, [repositoryPath(fixture, "A", ".agents", "skills")]);

    const disabled = await discover(
      fixture,
      createConfig({
        adapters: disabledAdapters,
        agentSkills: { global: false, local: false },
      }),
    );
    assert.deepEqual(disabled.skillPaths, []);
  });

  it("does not discover harness directories without a declared adapter", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: disabledAdapters,
        agentSkills: { global: false, local: true },
      }),
    );

    assert.equal(
      result.skillPaths.some((skillPath) => skillPath.includes(".claude")),
      false,
      "Claude Code is not an implicit source",
    );
  });
});

describe("project skill discovery", () => {
  it("returns each non-ignored project root once from a nested cwd", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(fixture, createDefaultConfig());

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", ".agents", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
    assert.equal(typeof result.durationMs, "number");
    assert.ok(result.durationMs >= 0);
  });

  it("does not depend on cwd depth inside the workspace", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const config = createDefaultConfig();

    const nested = await discover(fixture, config, fixture.cwd);
    const root = await discover(fixture, config, fixture.repo);
    const deepest = await discover(fixture, config, path.join(fixture.repo, "A", "B", "C"));

    assert.deepEqual(nested.skillPaths, root.skillPaths);
    assert.deepEqual(deepest.skillPaths, root.skillPaths);
  });

  it("returns physical directories without adding a second skills segment", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(fixture, createDefaultConfig());

    for (const skillPath of result.skillPaths) {
      assert.equal(path.basename(skillPath), "skills");
      assert.notEqual(path.basename(path.dirname(skillPath)), "skills");
      assert.equal(skillPath, await realpath(skillPath));
      assert.ok(isInside(fixture.canonicalRepo, skillPath));
    }
  });

  it("anchors a relative pattern at the workspace root only", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: ".claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
  });

  it("matches nested harness directories with a globstar pattern", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
  });

  it("uses a pattern that already names the skills directory directly", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: ".claude/skills" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
  });

  it("anchors project patterns at cwd when root patterns are empty", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        rootPatterns: [],
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
  });

  it("skips configured additional ignore paths", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    await createDirectory(path.join(fixture.repo, "vendor", "generated", ".claude", "skills"));

    const result = await discover(
      fixture,
      createConfig({
        additionalIgnorePaths: ["vendor/generated"],
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.code === "ignore-policy"),
      "expected an ignore-policy diagnostic",
    );
  });

  it("does not import a project candidate that resolves outside the workspace", async (context) => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const outsideSkills = await createDirectory(path.join(fixture.root, "outside", "skills"));
    const linkedHarness = await createDirectory(path.join(fixture.repo, "Linked", ".claude"));
    const linked = await createDirectorySymlink(outsideSkills, path.join(linkedHarness, "skills"));
    if (!linked) {
      context.skip("the platform cannot create directory symlinks");
      return;
    }

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.equal(result.skillPaths.includes(await realpath(outsideSkills)), false);
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.code === "candidate-outside-workspace"),
      "expected a candidate-outside-workspace diagnostic",
    );
  });

  it("survives a recursive symlink cycle", async (context) => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const harness = await createDirectory(path.join(fixture.repo, "A", ".claude"));
    const created = await createDirectorySymlink(
      path.join(fixture.repo, "A"),
      path.join(harness, "loop"),
    );
    if (!created) {
      context.skip("the platform cannot create directory symlinks");
      return;
    }

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
  });

  it("never reads skill metadata files", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    await createDirectory(path.join(fixture.repo, ".claude", "skills", "broken", "SKILL.md"));

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: ".claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
    assert.equal(
      result.diagnostics.some((diagnostic) => diagnostic.level === "error"),
      false,
    );
  });
});

describe("global skill discovery", () => {
  it("expands $HOME to the user harness directory", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const customSkills = await createDirectory(path.join(fixture.home, ".custom", "skills"));

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, custom: { global: "$HOME/.custom", project: null } },
      }),
    );

    assert.deepEqual(result.skillPaths, [await realpath(customSkills)]);
  });

  it("prefers the environment variable over the documented default", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const environmentHome = path.join(fixture.root, "env-home");
    const environmentSkills = await createDirectory(path.join(environmentHome, "skills"));
    vi.stubEnv("CUSTOM_HOME", environmentHome);

    const result = await discover(
      fixture,
      createConfig({
        adapters: {
          ...disabledAdapters,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: exercises the documented environment form.
          custom: { global: "${CUSTOM_HOME:-$HOME/.missing}", project: null },
        },
      }),
    );

    assert.deepEqual(result.skillPaths, [await realpath(environmentSkills)]);
  });

  it("falls back to the tilde default when the variable is unset", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const dshSkills = await createDirectory(path.join(fixture.home, ".dsh", "skills"));

    const result = await discover(
      fixture,
      createConfig({
        adapters: {
          ...disabledAdapters,
          // biome-ignore lint/suspicious/noTemplateCurlyInString: exercises the documented tilde default.
          dsh: { global: "${DSH_HOME:-~/.dsh}", project: null },
        },
      }),
    );

    assert.deepEqual(result.skillPaths, [await realpath(dshSkills)]);
  });

  it("reports a missing user-level candidate without failing the pass", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: {
          ...disabledAdapters,
          missing: { global: path.join(fixture.root, "absent"), project: null },
          claude: { global: null, project: ".claude" },
        },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
    assert.ok(
      result.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "candidate-missing" &&
          diagnostic.field === "skills.adapters.missing.global",
      ),
      "expected a candidate-missing diagnostic for the missing adapter",
    );
  });

  it("deduplicates global and project candidates that share a physical path", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: {
          ...disabledAdapters,
          claude: { global: path.join(fixture.repo, ".claude"), project: ".claude" },
        },
      }),
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.code === "candidate-duplicate"),
      "expected a candidate-duplicate diagnostic",
    );
  });
});

describe("invalid candidates", () => {
  it("reports a skills path that is not a directory", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    await createDirectory(path.join(fixture.repo, "Fake", ".claude"));
    await writeFile(
      path.join(fixture.repo, "Fake", ".claude", "skills"),
      "not a directory\n",
      "utf8",
    );

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.code === "candidate-not-directory"),
    );
  });

  it("reports an unreadable candidate without dropping unrelated roots", async (context) => {
    if (process.platform === "win32") {
      context.skip("Windows permission bits cannot make a directory unreadable this way");
      return;
    }
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const unreadable = path.join(fixture.repo, "A", ".agents", "skills");
    await chmod(unreadable, 0o000);
    try {
      const result = await discover(
        fixture,
        createConfig({
          adapters: {
            ...disabledAdapters,
            agents: { global: null, project: "**/.agents" },
            claude: { global: null, project: ".claude" },
          },
        }),
      );

      assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
      assert.ok(
        result.diagnostics.some((diagnostic) => diagnostic.code === "candidate-unreadable"),
      );
    } finally {
      await chmod(unreadable, 0o755);
    }
  });

  it("records an unreadable intermediate directory instead of skipping it silently", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const blocked = path.join(fixture.repo, "A", "B");

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
      fixture.cwd,
      {
        readdir: simulatedReadDirectory(
          (directory) => path.resolve(directory) === blocked,
          "EACCES",
        ),
      },
    );

    assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
    const diagnostic = result.diagnostics.find(
      (entry) => entry.code === "candidate-scan-unreadable",
    );
    assert.ok(diagnostic, "expected a candidate-scan-unreadable diagnostic");
    assert.equal(diagnostic.level, "warning");
    assert.equal(diagnostic.field, "skills.adapters.claude.project");
    assert.match(diagnostic.message, /EACCES/);
    assert.ok(diagnostic.message.includes(blocked), "the diagnostic must name the directory");
  });

  it("records a real unreadable intermediate directory on a permission-capable platform", async (context) => {
    if (process.platform === "win32") {
      context.skip("Windows permission bits cannot make a directory unreadable this way");
      return;
    }
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const blocked = path.join(fixture.repo, "A", "B");
    await chmod(blocked, 0o000);
    try {
      const result = await discover(
        fixture,
        createConfig({
          adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
        }),
      );

      assert.deepEqual(result.skillPaths, [repositoryPath(fixture, ".claude", "skills")]);
      assert.ok(
        result.diagnostics.some(
          (entry) => entry.code === "candidate-scan-unreadable" && entry.message.includes("EACCES"),
        ),
      );
    } finally {
      await chmod(blocked, 0o755);
    }
  });

  it("separates a glob evaluation failure from an unsafe pattern", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
      fixture.cwd,
      { readdir: throwingReadDirectory("simulated glob failure", "EIO") },
    );

    assert.deepEqual(result.skillPaths, []);
    const failure = result.diagnostics.find((entry) => entry.code === "adapter-glob-failed");
    assert.ok(failure, "expected an adapter-glob-failed diagnostic");
    assert.equal(failure.level, "error");
    assert.equal(failure.field, "skills.adapters.claude.project");
    assert.match(failure.message, /simulated glob failure/);
    assert.equal(
      result.diagnostics.some((entry) => entry.code === "unsafe-pattern"),
      false,
      "a glob runtime failure is not an unsafe configuration pattern",
    );
  });

  it("skips project candidates when the workspace root cannot be canonicalized", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const globalSkills = await createDirectory(path.join(fixture.home, ".custom", "skills"));
    const blockedRoot = path.resolve(fixture.repo);

    const result = await discover(
      fixture,
      createConfig({
        adapters: {
          ...disabledAdapters,
          claude: { global: null, project: "**/.claude" },
          custom: { global: "$HOME/.custom", project: null },
        },
      }),
      fixture.cwd,
      {
        realpath: (target) =>
          path.resolve(target) === blockedRoot
            ? Promise.reject(Object.assign(new Error("simulated root failure"), { code: "EACCES" }))
            : realpath(target),
      },
    );

    assert.deepEqual(result.skillPaths, [await realpath(globalSkills)]);
    const rootDiagnostic = result.diagnostics.find(
      (entry) => entry.code === "workspace-root-unreadable",
    );
    assert.ok(rootDiagnostic, "expected a workspace-root-unreadable diagnostic");
    assert.equal(rootDiagnostic.level, "warning");
    assert.match(rootDiagnostic.message, /EACCES/);
    assert.ok(
      result.diagnostics.some((entry) => entry.code === "candidate-containment-unavailable"),
      "expected each skipped project candidate to be diagnosed",
    );
    assert.equal(
      result.diagnostics.some((entry) => entry.code === "candidate-outside-workspace"),
      false,
      "an unavailable containment check is not an escape",
    );
  });

  it("includes the native error code when a candidate cannot be canonicalized", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const broken = await createDirectory(path.join(fixture.repo, "Fake", ".claude", "skills"));

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: "**/.claude" } },
      }),
      fixture.cwd,
      {
        realpath: (target) =>
          path.resolve(target) === broken
            ? Promise.reject(
                Object.assign(new Error("simulated candidate failure"), { code: "EACCES" }),
              )
            : realpath(target),
      },
    );

    assert.deepEqual(result.skillPaths, [
      repositoryPath(fixture, ".claude", "skills"),
      repositoryPath(fixture, "A", "B", "C", ".claude", "skills"),
    ]);
    assert.ok(
      result.diagnostics.some(
        (entry) => entry.code === "candidate-unreadable" && entry.message.includes("EACCES"),
      ),
      "expected the canonicalization diagnostic to retain the native error code",
    );
  });

  it("accepts a project candidate that canonicalizes to the workspace root", async (context) => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const rootSkills = path.join(fixture.repo, ".claude", "skills");
    await rm(rootSkills, { recursive: true, force: true });
    const created = await createDirectorySymlink(fixture.repo, rootSkills);
    if (!created) {
      context.skip("the platform cannot create directory symlinks");
      return;
    }

    const result = await discover(
      fixture,
      createConfig({
        adapters: { ...disabledAdapters, claude: { global: null, project: ".claude" } },
      }),
    );

    assert.deepEqual(result.skillPaths, [fixture.canonicalRepo]);
    assert.equal(
      result.diagnostics.some((entry) => entry.code === "candidate-outside-workspace"),
      false,
      "a candidate equal to the workspace root is inside the workspace",
    );
  });

  it("returns no paths when skills discovery is disabled", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);

    const result = await discover(fixture, createConfig({ skillsEnabled: false }));

    assert.deepEqual(result.skillPaths, []);
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "skills-disabled"));
  });
});

describe("reload semantics", () => {
  it("recomputes candidates from disk on every call", async () => {
    const fixture = await createSkillRepository();
    useIsolatedHome(fixture);
    const config = createConfig();

    const first = await discover(fixture, config);
    const added = await createDirectory(path.join(fixture.repo, "New", ".claude", "skills"));
    const second = await discover(fixture, config);

    assert.notEqual(first.skillPaths, second.skillPaths);
    assert.equal(first.skillPaths.includes(await realpath(added)), false);
    assert.ok(second.skillPaths.includes(await realpath(added)));

    await rm(path.join(fixture.repo, "A", ".agents"), { recursive: true, force: true });
    const third = await discover(fixture, config);

    assert.equal(
      third.skillPaths.includes(repositoryPath(fixture, "A", ".agents", "skills")),
      false,
    );
    assert.ok(third.skillPaths.includes(repositoryPath(fixture, ".claude", "skills")));
  });
});
