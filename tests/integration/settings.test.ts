import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  ConcurrencyConflictError,
  createSettingsStore,
  SettingsSecurityError,
} from "pi-extension-settings-tui";
import { afterEach, describe, it, vi } from "vitest";
import { runSettingsCommand } from "../../src/commands/settings.js";
import { loadConfiguration } from "../../src/config/settings.js";
import {
  applySettingsLayer,
  createStackedContextSettingsAdapter,
  createStackedContextSettingsSchema,
  declaredAdapterNames,
  flattenSettingsLayer,
  openStackedContextSettings,
  stackedContextSettingsPaths,
  stackedContextSettingsSchema,
} from "../../src/config/ui.js";

interface Fixture {
  readonly root: string;
  readonly cwd: string;
  readonly agentDir: string;
  readonly globalSettings: string;
  readonly projectSettings: string;
}

const temporaryRoots: string[] = [];

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-settings-"));
  temporaryRoots.push(root);
  const cwd = path.join(root, "repo");
  await mkdir(path.join(cwd, ".git"), { recursive: true });
  const agentDir = path.join(root, "agent");
  const home = path.join(root, "home");
  await mkdir(agentDir, { recursive: true });
  await mkdir(home, { recursive: true });
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("HOME", home);
  return {
    root,
    cwd,
    agentDir,
    globalSettings: path.join(agentDir, "stacked-context", "settings.json"),
    projectSettings: path.join(cwd, ".pi", "stacked-context", "settings.json"),
  };
}

function createStore(fixture: Fixture) {
  return createSettingsStore(stackedContextSettingsSchema, {
    adapter: createStackedContextSettingsAdapter({ cwd: fixture.cwd }),
    cwd: fixture.cwd,
  });
}

async function writeGlobalSettings(fixture: Fixture, value: unknown): Promise<void> {
  await mkdir(path.dirname(fixture.globalSettings), { recursive: true });
  await writeFile(fixture.globalSettings, JSON.stringify(value));
}

function commandContext(fixture: Fixture, trusted: boolean): ExtensionCommandContext {
  return {
    cwd: fixture.cwd,
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => trusted,
    ui: { notify: () => undefined },
  } as unknown as ExtensionCommandContext;
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("settings editor delegation", () => {
  it("generates Agent Skills switches and fields for declared adapters only", () => {
    const schema = createStackedContextSettingsSchema(["company"]);

    assert.equal("skills.agentSkills.global" in schema.fields, true);
    assert.equal("skills.agentSkills.local" in schema.fields, true);
    assert.equal("skills.adapters.company.global" in schema.fields, true);
    assert.equal("skills.adapters.company.local" in schema.fields, true);
    assert.equal("skills.adapters.claude.global" in schema.fields, false);
    assert.equal("ui.showStatus" in schema.fields, false);
    assert.equal("skills.adapters.claude.global" in stackedContextSettingsSchema.fields, false);
  });

  it("reads declared adapter names from the readable settings layers", async () => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, {
      version: 1,
      skills: { adapters: { company: { local: "**/.company" } } },
    });
    await mkdir(path.dirname(fixture.projectSettings), { recursive: true });
    await writeFile(
      fixture.projectSettings,
      JSON.stringify({ version: 1, skills: { adapters: { team: { local: "**/.team" } } } }),
    );

    const untrusted = await declaredAdapterNames({
      cwd: fixture.cwd,
      trustedProject: false,
    });
    assert.deepEqual(untrusted, ["company"]);

    const trusted = await declaredAdapterNames({ cwd: fixture.cwd, trustedProject: true });
    assert.deepEqual(trusted, ["company", "team"]);
  });

  it("never exposes invalid adapter names to the dynamic schema", async () => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, {
      version: 1,
      skills: {
        adapters: {
          "": { local: "**/.empty" },
          "team.alpha": { local: "**/.dotted" },
          "[team]": { local: "**/.bracketed" },
          "team/alpha": { local: "**/.slash" },
          "team-alpha": { local: "**/.hyphen" },
          team_alpha: { local: "**/.underscore" },
        },
      },
    });

    const names = await declaredAdapterNames({ cwd: fixture.cwd, trustedProject: false });
    assert.deepEqual(names, ["team-alpha", "team_alpha"]);

    const schema = createStackedContextSettingsSchema(["", "team.alpha", "team-alpha"]);
    assert.equal("skills.adapters..global" in schema.fields, false);
    assert.equal("skills.adapters.team.alpha.global" in schema.fields, false);
    assert.equal("skills.adapters.team-alpha.global" in schema.fields, true);
  });

  it("round-trips invalid adapter names as literal keys without nesting them", async () => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, {
      version: 1,
      skills: {
        enabled: true,
        adapters: {
          "": { global: null },
          "team.alpha": { global: "$HOME/.team", local: "**/.team" },
          "team/alpha": { local: "**/.slash" },
          company: { global: "$HOME/.company", local: "**/.company" },
        },
      },
    });
    const store = createStore(fixture);
    const loaded = await store.load({ trustedProject: false });
    assert.equal("skills.adapters.team.alpha.global" in loaded.effective, false);

    await store.save({ ...loaded.effective, "skills.enabled": false }, { scope: "global" });

    const raw = JSON.parse(await readFile(fixture.globalSettings, "utf8")) as {
      skills: { enabled: boolean; adapters: Record<string, unknown> };
    };
    assert.equal(raw.skills.enabled, false);
    assert.deepEqual(Object.keys(raw.skills.adapters).sort(), [
      "",
      "company",
      "team.alpha",
      "team/alpha",
    ]);
    assert.equal("team" in raw.skills.adapters, false);
    assert.deepEqual(raw.skills.adapters["team.alpha"], {
      global: "$HOME/.team",
      local: "**/.team",
    });
    assert.deepEqual(raw.skills.adapters[""], { global: null });
    assert.deepEqual(raw.skills.adapters.company, {
      global: "$HOME/.company",
      local: "**/.company",
    });
  });

  it("resolves the documented global and project settings paths", async () => {
    const fixture = await createFixture();
    const paths = stackedContextSettingsPaths({ cwd: fixture.cwd });
    assert.equal(paths.global, fixture.globalSettings);
    assert.equal(paths.project, fixture.projectSettings);
  });

  it("bridges the nested settings file without dropping unknown keys or custom adapters", async () => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, {
      version: 1,
      skills: {
        enabled: true,
        adapters: {
          claude: { global: "$HOME/.claude", local: "**/.claude" },
          company: { global: "$HOME/.company", local: "**/.company" },
        },
      },
      mystery: { keep: true },
    });

    const store = createStore(fixture);
    const loaded = await store.load({ trustedProject: false });
    assert.equal(loaded.trustedProject, false);
    assert.equal(loaded.provenance["skills.enabled"], "global");
    assert.equal(loaded.effective["skills.enabled"], true);

    await store.save({ ...loaded.effective, "skills.enabled": false }, { scope: "global" });

    const raw = JSON.parse(await readFile(fixture.globalSettings, "utf8")) as Record<
      string,
      unknown
    >;
    assert.equal((raw.skills as Record<string, unknown>).enabled, false);
    assert.deepEqual((raw.skills as Record<string, unknown>).adapters, {
      claude: { global: "$HOME/.claude", local: "**/.claude" },
      company: { global: "$HOME/.company", local: "**/.company" },
    });
    const reloaded = await store.load({ trustedProject: false });
    assert.equal(reloaded.effective["skills.enabled"], false);
    assert.equal(
      "skills.adapters.claude.global" in stackedContextSettingsSchema.fields,
      false,
      "no adapter field is supplied when the file does not declare it",
    );
    assert.deepEqual(raw.mystery, { keep: true });
    assert.equal(raw.version, 1);
  });

  it("keeps UI settings global-only and refuses untrusted project writes", async () => {
    const fixture = await createFixture();
    assert.equal(
      stackedContextSettingsSchema.isFieldAllowedInScope("ui.showWarnings", "project"),
      false,
    );
    assert.equal(
      stackedContextSettingsSchema.isFieldAllowedInScope("ui.showWarnings", "global"),
      true,
    );
    assert.equal("ui.showStatus" in stackedContextSettingsSchema.fields, false);

    const store = createStore(fixture);
    const loaded = await store.load({ trustedProject: false });
    await assert.rejects(
      () => store.save(loaded.effective, { scope: "project", trustedProject: false }),
      /project|trusted/i,
    );
    await assert.rejects(() => readFile(fixture.projectSettings, "utf8"), /ENOENT/);
  });

  it("never reads an untrusted project settings file", async () => {
    const fixture = await createFixture();
    await mkdir(path.dirname(fixture.projectSettings), { recursive: true });
    await writeFile(fixture.projectSettings, "{ malformed");
    const configuration = await loadConfiguration(
      { cwd: fixture.cwd, isProjectTrusted: () => false },
      fixture.cwd,
    );
    assert.ok(
      !configuration.diagnostics.some(
        (diagnostic) => diagnostic.code === "settings-malformed-json",
      ),
    );
    assert.ok(
      configuration.diagnostics.some(
        (diagnostic) => diagnostic.code === "project-settings-untrusted",
      ),
    );
  });

  it("detects concurrent modification instead of overwriting it", async () => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, { version: 1, instructions: { maxFileBytes: 16384 } });
    const store = createStore(fixture);
    const loaded = await store.load({ trustedProject: false });
    await writeGlobalSettings(fixture, { version: 1, instructions: { maxFileBytes: 8192 } });
    await assert.rejects(
      () =>
        store.save(loaded.effective, {
          scope: "global",
          expectedSnapshot: loaded.snapshot,
        }),
      ConcurrencyConflictError,
    );
  });

  it("rejects an oversized settings file and a symlinked settings file", async (context) => {
    const fixture = await createFixture();
    await writeGlobalSettings(fixture, { version: 1, padding: "x".repeat(70_000) });
    await assert.rejects(
      () => createStore(fixture).load(),
      (error: unknown) => {
        assert.ok(error instanceof SettingsSecurityError);
        assert.equal(error.code, "SIZE_LIMIT_EXCEEDED");
        return true;
      },
    );

    const target = path.join(fixture.root, "outside.json");
    await writeFile(target, JSON.stringify({ version: 1 }));
    await rm(fixture.globalSettings, { force: true });
    const link = fixture.globalSettings;
    try {
      await symlink(target, link);
    } catch {
      context.skip("the platform cannot create file symlinks");
      return;
    }
    await assert.rejects(
      () => createStore(fixture).load(),
      (error: unknown) => {
        assert.ok(error instanceof SettingsSecurityError);
        assert.equal(error.code, "SYMLINK_REJECTED");
        return true;
      },
    );
  });
});

describe("settings command", () => {
  it("delegates to the library editor with the project trust state", async () => {
    const fixture = await createFixture();
    const calls: { cwd: string; trustedProject: boolean }[] = [];
    const messages = await runSettingsCommand(commandContext(fixture, false), {
      openSettings: async (_ctx, options) => {
        calls.push({ cwd: options.cwd, trustedProject: options.trustedProject });
        return {
          mode: "tui",
          saved: true,
          scope: "global",
          warnings: [],
          closedBy: "save",
        };
      },
    });
    assert.deepEqual(calls, [{ cwd: fixture.cwd, trustedProject: false }]);
    assert.ok(messages.some((message) => message.text.includes("native /reload")));
    assert.ok(messages.some((message) => message.text.includes("Reload action only reloads")));
  });

  it("defaults to pi-extension-settings-tui and uses the global scope for an untrusted project", async () => {
    const fixture = await createFixture();
    assert.equal(typeof openStackedContextSettings, "function");
    const result = await openStackedContextSettings(
      {
        mode: "print",
        hasUI: false,
        cwd: fixture.cwd,
        isProjectTrusted: () => false,
        signal: undefined,
      } as unknown as ExtensionCommandContext,
      { cwd: fixture.cwd, trustedProject: false },
    );
    assert.equal(result.mode, "print");
    assert.equal(result.saved, false);
    assert.equal(result.scope, "global");
  });
});

describe("nested settings bridge", () => {
  it("removes reset fields while preserving unknown sections", () => {
    const previous = {
      version: 1,
      instructions: { maxFileBytes: 1024, extra: "keep" },
      mystery: { keep: true },
    };
    const flattened = flattenSettingsLayer(previous);
    assert.deepEqual(flattened, { "instructions.maxFileBytes": 1024 });
    const next = applySettingsLayer(previous, {});
    assert.deepEqual(next, {
      version: 1,
      instructions: { extra: "keep" },
      mystery: { keep: true },
    });
  });
});
