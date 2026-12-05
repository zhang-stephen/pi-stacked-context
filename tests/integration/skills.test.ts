import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionHandler,
  ResourcesDiscoverEvent,
  ResourcesDiscoverResult,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";

type ResourcesDiscoverHandler = ExtensionHandler<ResourcesDiscoverEvent, ResourcesDiscoverResult>;

interface IntegrationFixture {
  readonly root: string;
  readonly agentDir: string;
  readonly home: string;
  readonly repo: string;
  readonly cwd: string;
  readonly globalSettingsPath: string;
  readonly projectSettingsPath: string;
  readonly canonicalRepo: string;
}

const temporaryRoots: string[] = [];

async function createDirectory(target: string): Promise<string> {
  await mkdir(target, { recursive: true });
  return target;
}

async function createFixture(): Promise<IntegrationFixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-integration-"));
  temporaryRoots.push(root);
  const agentDir = path.join(root, "agent");
  const home = path.join(root, "home");
  const repo = path.join(root, "repo");
  await createDirectory(path.join(repo, ".git"));
  await createDirectory(path.join(repo, ".claude", "skills"));
  await createDirectory(path.join(repo, "A", ".agents", "skills"));
  await createDirectory(path.join(repo, "A", "B", "C", ".claude", "skills"));
  await createDirectory(path.join(repo, "A", "node_modules", "ignored", ".claude", "skills"));
  await createDirectory(agentDir);
  await createDirectory(home);
  return {
    root,
    agentDir,
    home,
    repo,
    cwd: path.join(repo, "A", "B"),
    globalSettingsPath: path.join(agentDir, "stacked-context", "settings.json"),
    // The settings library anchors project settings at the session cwd, not the workspace root.
    projectSettingsPath: path.join(repo, "A", "B", ".pi", "stacked-context", "settings.json"),
    canonicalRepo: await realpath(repo),
  };
}

function useFixtureEnvironment(fixture: IntegrationFixture): void {
  vi.stubEnv("PI_CODING_AGENT_DIR", fixture.agentDir);
  vi.stubEnv("HOME", fixture.home);
  vi.stubEnv("DSH_HOME", undefined);
}

async function writeSettings(filePath: string, content: unknown): Promise<void> {
  await createDirectory(path.dirname(filePath));
  await writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`, "utf8");
}

function registerResourcesDiscover(): ResourcesDiscoverHandler {
  const handlers = new Map<string, unknown>();
  const api = {
    on(event: string, handler: unknown) {
      handlers.set(event, handler);
      return () => undefined;
    },
    registerTool() {
      return undefined;
    },
    registerCommand() {
      return undefined;
    },
  } as unknown as ExtensionAPI;
  extension(api);
  const handler = handlers.get("resources_discover");
  assert.equal(typeof handler, "function", "the extension must register resources_discover");
  return handler as ResourcesDiscoverHandler;
}

async function discoverSkillPaths(
  fixture: IntegrationFixture,
  trusted: boolean,
): Promise<string[]> {
  const handler = registerResourcesDiscover();
  const event: ResourcesDiscoverEvent = {
    type: "resources_discover",
    cwd: fixture.cwd,
    reason: "reload",
  };
  const context = {
    cwd: fixture.cwd,
    isProjectTrusted: () => trusted,
  } as unknown as ExtensionContext;
  const result = await handler(event, context);
  return [...(result?.skillPaths ?? [])];
}

function expectedSkillPaths(fixture: IntegrationFixture): string[] {
  return [
    path.join(fixture.canonicalRepo, ".claude", "skills"),
    path.join(fixture.canonicalRepo, "A", ".agents", "skills"),
    path.join(fixture.canonicalRepo, "A", "B", "C", ".claude", "skills"),
  ];
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("resources_discover handoff", () => {
  it("returns physical skill roots as native paths", async () => {
    const fixture = await createFixture();
    useFixtureEnvironment(fixture);

    const skillPaths = await discoverSkillPaths(fixture, true);

    assert.deepEqual(skillPaths, expectedSkillPaths(fixture));
    for (const skillPath of skillPaths) {
      const stats = await stat(skillPath);
      assert.equal(stats.isDirectory(), true, `${skillPath} must be a directory`);
      assert.equal(skillPath, await realpath(skillPath), `${skillPath} must be canonical`);
    }
  });

  it("returns a fresh result after additions and removals", async () => {
    const fixture = await createFixture();
    useFixtureEnvironment(fixture);

    const first = await discoverSkillPaths(fixture, true);
    const added = await createDirectory(path.join(fixture.repo, "New", ".claude", "skills"));
    const second = await discoverSkillPaths(fixture, true);

    assert.notEqual(first, second);
    assert.equal(first.includes(await realpath(added)), false);
    assert.ok(second.includes(await realpath(added)));

    await rm(path.join(fixture.repo, "A", ".agents"), { recursive: true, force: true });
    const third = await discoverSkillPaths(fixture, true);

    assert.equal(third.includes(path.join(fixture.canonicalRepo, "A", ".agents", "skills")), false);
    assert.ok(third.includes(path.join(fixture.canonicalRepo, ".claude", "skills")));
  });

  it("ignores project settings while the project is untrusted", async () => {
    const fixture = await createFixture();
    useFixtureEnvironment(fixture);
    await writeSettings(fixture.projectSettingsPath, {
      skills: { adapters: { claude: { global: null, project: null } } },
    });

    const untrusted = await discoverSkillPaths(fixture, false);
    const trusted = await discoverSkillPaths(fixture, true);

    assert.deepEqual(untrusted, expectedSkillPaths(fixture));
    assert.deepEqual(trusted, [path.join(fixture.canonicalRepo, "A", ".agents", "skills")]);
  });

  it("applies global settings from the layered settings file", async () => {
    const fixture = await createFixture();
    useFixtureEnvironment(fixture);
    await createDirectory(path.join(fixture.repo, "vendor", "generated", ".claude", "skills"));
    await writeSettings(fixture.globalSettingsPath, {
      discovery: { additionalIgnorePaths: ["vendor/generated"] },
    });

    const skillPaths = await discoverSkillPaths(fixture, true);

    assert.deepEqual(skillPaths, expectedSkillPaths(fixture));
  });
});
