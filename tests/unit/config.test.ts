import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";
import { BUILT_IN_IGNORE_PATHS, defaults } from "../../src/config/defaults.js";
import type { ConfigurationLayer } from "../../src/config/schema.js";
import { mergeConfigurationLayers } from "../../src/config/schema.js";
import type { SettingsPort } from "../../src/config/settings.js";
import { createSettingsPort, loadConfiguration } from "../../src/config/settings.js";
import type { LoadedConfiguration } from "../../src/shared/types.js";

interface SettingsFixture {
  readonly root: string;
  readonly cwd: string;
  readonly agentDir: string;
  readonly globalSettingsPath: string;
  readonly projectSettingsPath: string;
}

const temporaryRoots: string[] = [];

async function createSettingsFixture(): Promise<SettingsFixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-config-"));
  temporaryRoots.push(root);
  const cwd = path.join(root, "repo");
  const agentDir = path.join(root, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  return {
    root,
    cwd,
    agentDir,
    globalSettingsPath: path.join(agentDir, "stacked-context", "settings.json"),
    projectSettingsPath: path.join(cwd, ".pi", "stacked-context", "settings.json"),
  };
}

async function writeSettings(filePath: string, content: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const body = typeof content === "string" ? content : `${JSON.stringify(content, null, 2)}\n`;
  await writeFile(filePath, body, "utf8");
}

function loadFixture(fixture: SettingsFixture, trusted: boolean): Promise<LoadedConfiguration> {
  const port = createSettingsPort({ cwd: fixture.cwd, agentDir: fixture.agentDir });
  return loadConfiguration(
    { cwd: fixture.cwd, isProjectTrusted: () => trusted },
    fixture.cwd,
    port,
  );
}

function diagnosticCodes(configuration: LoadedConfiguration): string[] {
  return configuration.diagnostics.map((diagnostic) => diagnostic.code);
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("configuration defaults", () => {
  it("ships the documented zero-configuration values", () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the default keeps the documented environment form.
    const dshGlobal = "${DSH_HOME:-~/.dsh}";

    assert.deepEqual(defaults.discovery.rootPatterns, [".git", ".repo"]);
    assert.deepEqual(defaults.discovery.additionalIgnorePaths, []);
    assert.deepEqual(defaults.skills.adapters, {
      agents: { global: "$HOME/.agents", project: "**/.agents" },
      claude: { global: "$HOME/.claude", project: "**/.claude" },
      opencode: { global: "$HOME/.config/opencode", project: "**/.opencode" },
      dsh: { global: dshGlobal, project: "**/.dsh" },
    });
    assert.deepEqual(defaults.skills.agentSkills, { global: true, local: true });
    assert.equal(defaults.skills.enabled, true);
    assert.equal(defaults.instructions.maxFileBytes, 32768);
    assert.equal(defaults.instructions.maxInjectionBytes, 65536);
    assert.equal(defaults.instructions.maxVisibleBytes, 65536);
    assert.equal(defaults.rules.maxBundleBytes, 65536);
    assert.equal(defaults.ui.showStatus, true);
    assert.equal(defaults.ui.showWarnings, true);
    assert.deepEqual(BUILT_IN_IGNORE_PATHS, [
      ".git",
      "node_modules",
      "dist",
      "build",
      "out",
      "target",
      "coverage",
      ".next",
      ".turbo",
    ]);
  });

  it("loads the same effective configuration when no settings files exist", async () => {
    const fixture = await createSettingsFixture();

    const configuration = await loadFixture(fixture, true);

    assert.deepEqual(configuration.config, defaults);
    assert.deepEqual(configuration.diagnostics, []);
  });
});

describe("agent skills switches", () => {
  it("enables both standard Agent Skills channels by default", () => {
    const merged = mergeConfigurationLayers(defaults, {}, {}, true);

    assert.deepEqual(merged.config.skills.agentSkills, { global: true, local: true });
    assert.equal(merged.provenance["skills.agentSkills.global"], "default");
    assert.equal(merged.provenance["skills.agentSkills.local"], "default");
  });

  it("lets a trusted project disable one standard channel independently", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      {},
      { skills: { agentSkills: { local: false } } },
      true,
    );

    assert.deepEqual(merged.config.skills.agentSkills, { global: true, local: false });
    assert.equal(merged.provenance["skills.agentSkills.local"], "project");
    assert.equal(merged.provenance["skills.agentSkills.global"], "default");
  });

  it("never lets a project re-enable a globally disabled standard channel", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { skills: { agentSkills: { global: false } } },
      { skills: { agentSkills: { global: true } } },
      true,
    );

    assert.equal(merged.config.skills.agentSkills.global, false);
    assert.equal(merged.provenance["skills.agentSkills.global"], "disabled-by-global");
  });
});

describe("adapter layering", () => {
  it("inherits absent adapter fields from the previous layer", () => {
    const globalLayer: ConfigurationLayer = {
      skills: { adapters: { claude: { project: "packages/*/.claude" } } },
    };

    const merged = mergeConfigurationLayers(defaults, globalLayer, {}, true);

    assert.deepEqual(merged.config.skills.adapters.claude, {
      global: "$HOME/.claude",
      project: "packages/*/.claude",
    });
    assert.equal(merged.provenance["skills.adapters.claude.project"], "global");
    assert.equal(merged.provenance["skills.adapters.claude.global"], "default");
  });

  it("disables each adapter field independently with null and whitespace", () => {
    const projectLayer: ConfigurationLayer = {
      skills: { adapters: { claude: { global: null, project: "   " } } },
    };

    const merged = mergeConfigurationLayers(defaults, {}, projectLayer, true);

    assert.deepEqual(merged.config.skills.adapters.claude, { global: null, project: null });
    assert.equal(merged.provenance["skills.adapters.claude.global"], "project");
  });

  it("lets a trusted project replace one channel without touching the other", () => {
    const globalLayer: ConfigurationLayer = {
      skills: { adapters: { claude: { global: "$HOME/.claude", project: "**/.claude" } } },
    };
    const projectLayer: ConfigurationLayer = {
      skills: { adapters: { claude: { project: "packages/**/.claude" } } },
    };

    const merged = mergeConfigurationLayers(defaults, globalLayer, projectLayer, true);

    assert.deepEqual(merged.config.skills.adapters.claude, {
      global: "$HOME/.claude",
      project: "packages/**/.claude",
    });
  });

  it("adds custom adapters next to the built-in ones", () => {
    const globalLayer: ConfigurationLayer = {
      skills: { adapters: { custom: { global: "$HOME/.custom", project: "**/.custom" } } },
    };

    const merged = mergeConfigurationLayers(defaults, globalLayer, {}, true);

    assert.deepEqual(merged.config.skills.adapters.custom, {
      global: "$HOME/.custom",
      project: "**/.custom",
    });
    assert.equal(Object.keys(merged.config.skills.adapters).length, 5);
  });
});

describe("feature switches", () => {
  it("combines global and project switches with a logical and", () => {
    const enabled = mergeConfigurationLayers(defaults, {}, {}, true);
    assert.equal(enabled.config.skills.enabled, true);
    assert.equal(enabled.provenance["skills.enabled"], "default");

    const disabledByProject = mergeConfigurationLayers(
      defaults,
      {},
      { skills: { enabled: false } },
      true,
    );
    assert.equal(disabledByProject.config.skills.enabled, false);
    assert.equal(disabledByProject.provenance["skills.enabled"], "project");
  });

  it("never lets a project re-enable a globally disabled feature", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { skills: { enabled: false } },
      { skills: { enabled: true } },
      true,
    );

    assert.equal(merged.config.skills.enabled, false);
    assert.equal(merged.provenance["skills.enabled"], "disabled-by-global");
  });

  it("applies the same switch rule to instructions and rules", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { instructions: { enabled: false } },
      { rules: { enabled: false } },
      true,
    );

    assert.equal(merged.config.instructions.enabled, false);
    assert.equal(merged.config.rules.enabled, false);
  });
});

describe("budget layering", () => {
  it("selects the smallest configured budget", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { instructions: { maxFileBytes: 65536 } },
      { instructions: { maxFileBytes: 16384 } },
      true,
    );

    assert.equal(merged.config.instructions.maxFileBytes, 16384);
    assert.equal(merged.provenance["instructions.maxFileBytes"], "project");
  });

  it("clamps values above the schema ceiling and diagnoses them", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { rules: { maxBundleBytes: 2_000_000 } },
      {},
      true,
    );

    assert.equal(merged.config.rules.maxBundleBytes, 65536);
    assert.equal(merged.provenance["rules.maxBundleBytes"], "default");
    assert.ok(
      merged.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "budget-clamped" &&
          diagnostic.field === "rules.maxBundleBytes" &&
          diagnostic.layer === "global",
      ),
    );
  });

  it("keeps the winning layer provenance when a non-winning layer is clamped", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { instructions: { maxFileBytes: 2_000_000 } },
      { instructions: { maxFileBytes: 16384 } },
      true,
    );

    assert.equal(merged.config.instructions.maxFileBytes, 16384);
    assert.equal(merged.provenance["instructions.maxFileBytes"], "project");
    assert.ok(
      merged.diagnostics.some(
        (diagnostic) => diagnostic.code === "budget-clamped" && diagnostic.layer === "global",
      ),
    );
  });

  it("diagnoses a project budget that exceeds the global budget", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { instructions: { maxVisibleBytes: 16384 } },
      { instructions: { maxVisibleBytes: 65536 } },
      true,
    );

    assert.equal(merged.config.instructions.maxVisibleBytes, 16384);
    assert.equal(merged.provenance["instructions.maxVisibleBytes"], "global");
    const diagnosis = merged.diagnostics.find(
      (diagnostic) => diagnostic.code === "budget-exceeds-global",
    );
    assert.ok(diagnosis, "expected a budget-exceeds-global diagnostic");
    assert.equal(diagnosis.level, "warning");
    assert.equal(diagnosis.layer, "project");
  });

  it("names the offending layer and settings path in merge-level diagnostics", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { instructions: { maxInjectionBytes: 2_000_000 } },
      { ui: { showStatus: false }, instructions: { maxVisibleBytes: 131072 } },
      true,
      { global: "/agent/stacked-context/settings.json", project: "/repo/.pi/settings.json" },
    );

    const uiDiagnosis = merged.diagnostics.find(
      (diagnostic) => diagnostic.code === "ui-project-ignored",
    );
    assert.ok(uiDiagnosis, "expected a ui-project-ignored diagnostic");
    assert.equal(uiDiagnosis.layer, "project");
    assert.equal(uiDiagnosis.sourcePath, "/repo/.pi/settings.json");
    assert.match(uiDiagnosis.message, /project/i);

    const clamped = merged.diagnostics.find((diagnostic) => diagnostic.code === "budget-clamped");
    assert.ok(clamped, "expected a budget-clamped diagnostic");
    assert.equal(clamped.layer, "global");
    assert.equal(clamped.sourcePath, "/agent/stacked-context/settings.json");

    const exceeds = merged.diagnostics.find(
      (diagnostic) => diagnostic.code === "budget-exceeds-global",
    );
    assert.ok(exceeds, "expected a budget-exceeds-global diagnostic");
    assert.equal(exceeds.layer, "project");
    assert.equal(exceeds.sourcePath, "/repo/.pi/settings.json");
  });
});

describe("discovery layering", () => {
  it("replaces root patterns atomically", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { discovery: { rootPatterns: [".git"] } },
      { discovery: { rootPatterns: [".repo", ".svn"] } },
      true,
    );

    assert.deepEqual(merged.config.discovery.rootPatterns, [".repo", ".svn"]);
    assert.equal(merged.provenance["discovery.rootPatterns"], "project");
  });

  it("accepts an empty root pattern list as an override", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { discovery: { rootPatterns: [".git"] } },
      { discovery: { rootPatterns: [] } },
      true,
    );

    assert.deepEqual(merged.config.discovery.rootPatterns, []);
    assert.equal(merged.provenance["discovery.rootPatterns"], "project");
  });

  it("appends additional ignore paths instead of replacing them", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { discovery: { additionalIgnorePaths: ["vendor"] } },
      { discovery: { additionalIgnorePaths: ["generated"] } },
      true,
    );

    assert.deepEqual(merged.config.discovery.additionalIgnorePaths, ["vendor", "generated"]);
    assert.equal(merged.provenance["discovery.additionalIgnorePaths"], "project");
  });
});

describe("ui layering", () => {
  it("keeps ui settings global-only", () => {
    const merged = mergeConfigurationLayers(
      defaults,
      { ui: { showStatus: false } },
      { ui: { showStatus: true, showWarnings: false } },
      true,
    );

    assert.equal(merged.config.ui.showStatus, false);
    assert.equal(merged.config.ui.showWarnings, true);
    assert.equal(merged.provenance["ui.showStatus"], "global");
    assert.ok(merged.diagnostics.some((diagnostic) => diagnostic.code === "ui-project-ignored"));
  });
});

describe("layer isolation", () => {
  it("does not mutate the defaults object", () => {
    mergeConfigurationLayers(
      defaults,
      { skills: { enabled: false, adapters: { claude: { project: null } } } },
      { discovery: { additionalIgnorePaths: ["generated"] } },
      true,
    );

    assert.equal(defaults.skills.enabled, true);
    assert.deepEqual(defaults.skills.adapters.claude, {
      global: "$HOME/.claude",
      project: "**/.claude",
    });
    assert.deepEqual(defaults.discovery.additionalIgnorePaths, []);
  });

  it("ignores a project layer that is passed for an untrusted project", () => {
    const merged = mergeConfigurationLayers(defaults, {}, { skills: { enabled: false } }, false);

    assert.equal(merged.config.skills.enabled, true);
  });
});

describe("settings loading", () => {
  it("reports malformed json and keeps inherited values", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, '{ "skills": ');

    const configuration = await loadFixture(fixture, true);

    assert.equal(configuration.config.skills.enabled, true);
    const malformed = configuration.diagnostics.find(
      (diagnostic) => diagnostic.code === "settings-malformed-json",
    );
    assert.ok(malformed, "expected a settings-malformed-json diagnostic");
    assert.equal(malformed.level, "error");
    assert.equal(malformed.sourcePath, fixture.globalSettingsPath);
  });

  it("warns about unknown fields and still applies known ones", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, {
      mystery: true,
      skills: { enabled: false, surprise: 1 },
    });

    const configuration = await loadFixture(fixture, true);

    assert.equal(configuration.config.skills.enabled, false);
    const unknownFields = configuration.diagnostics.filter(
      (diagnostic) => diagnostic.code === "unknown-field",
    );
    assert.deepEqual(
      unknownFields.map((diagnostic) => diagnostic.field),
      ["mystery", "skills.surprise"],
    );
  });

  it("treats invalid field types as unset and keeps the inherited value", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, {
      skills: { enabled: "yes" },
      instructions: { maxFileBytes: "large", maxVisibleBytes: 1.5 },
    });

    const configuration = await loadFixture(fixture, true);

    assert.equal(configuration.config.skills.enabled, true);
    assert.equal(configuration.config.instructions.maxFileBytes, 32768);
    assert.equal(configuration.config.instructions.maxVisibleBytes, 65536);
    const invalidFields = configuration.diagnostics
      .filter((diagnostic) => diagnostic.code === "invalid-type")
      .map((diagnostic) => diagnostic.field);
    assert.deepEqual(invalidFields, [
      "skills.enabled",
      "instructions.maxFileBytes",
      "instructions.maxVisibleBytes",
    ]);
  });

  it("rejects an unsupported configuration version instead of guessing", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.projectSettingsPath, { version: 2, skills: { enabled: false } });

    const configuration = await loadFixture(fixture, true);

    assert.equal(configuration.config.skills.enabled, true);
    const unsupported = configuration.diagnostics.find(
      (diagnostic) => diagnostic.code === "unsupported-version",
    );
    assert.ok(unsupported, "expected an unsupported-version diagnostic");
    assert.equal(unsupported.level, "error");
    assert.equal(unsupported.sourcePath, fixture.projectSettingsPath);
  });

  it("rejects unsafe root patterns and keeps the inherited list", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, { discovery: { rootPatterns: ["*"] } });

    const configuration = await loadFixture(fixture, true);

    assert.deepEqual(configuration.config.discovery.rootPatterns, [".git", ".repo"]);
    assert.ok(
      configuration.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "unsafe-pattern" &&
          diagnostic.field === "discovery.rootPatterns" &&
          diagnostic.level === "error",
      ),
    );
  });

  it("rejects unsafe project adapter patterns", async () => {
    const unsafePatterns = ["C:\\outside", "/absolute", "\\\\server\\share\\skills", "../escape"];
    for (const unsafePattern of unsafePatterns) {
      const fixture = await createSettingsFixture();
      await writeSettings(fixture.projectSettingsPath, {
        skills: { adapters: { claude: { project: unsafePattern } } },
      });

      const configuration = await loadFixture(fixture, true);
      const claudeAdapter = configuration.config.skills.adapters.claude;
      assert.ok(claudeAdapter, "the built-in claude adapter must keep its defaults");

      assert.equal(claudeAdapter.project, "**/.claude", `expected ${unsafePattern} to be rejected`);
      assert.ok(
        configuration.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === "unsafe-pattern" &&
            diagnostic.field === "skills.adapters.claude.project",
        ),
        `expected an unsafe-pattern diagnostic for ${unsafePattern}`,
      );
    }
  });

  it("rejects negated and wildcard-only project patterns", async () => {
    const unsafePatterns = ["!", "!vendor", "**", "?*", "[!.]*", "{,.*}*", ".", "./"];
    for (const unsafePattern of unsafePatterns) {
      const fixture = await createSettingsFixture();
      await writeSettings(fixture.projectSettingsPath, {
        skills: { adapters: { claude: { project: unsafePattern } } },
      });

      const configuration = await loadFixture(fixture, true);

      assert.equal(
        configuration.config.skills.adapters.claude?.project,
        "**/.claude",
        `expected ${unsafePattern} to be rejected`,
      );
      assert.ok(
        configuration.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === "unsafe-pattern" &&
            diagnostic.field === "skills.adapters.claude.project",
        ),
        `expected an unsafe-pattern diagnostic for ${unsafePattern}`,
      );
    }
  });

  it("rejects wildcard-only and negated additional ignore paths", async () => {
    const unsafePatterns = [".", "./", "**", "?*", "!vendor"];
    for (const unsafePattern of unsafePatterns) {
      const fixture = await createSettingsFixture();
      await writeSettings(fixture.globalSettingsPath, {
        discovery: { additionalIgnorePaths: [unsafePattern] },
      });

      const configuration = await loadFixture(fixture, true);

      assert.deepEqual(
        configuration.config.discovery.additionalIgnorePaths,
        [],
        `expected ${unsafePattern} to be rejected`,
      );
      assert.ok(
        configuration.diagnostics.some(
          (diagnostic) =>
            diagnostic.code === "unsafe-pattern" &&
            diagnostic.field === "discovery.additionalIgnorePaths",
        ),
        `expected an unsafe-pattern diagnostic for ${unsafePattern}`,
      );
    }
  });

  it("accepts a root pattern with literal alternatives", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, {
      discovery: { rootPatterns: ["{.git,.repo}"] },
    });

    const configuration = await loadFixture(fixture, true);

    assert.deepEqual(configuration.config.discovery.rootPatterns, ["{.git,.repo}"]);
    assert.equal(
      configuration.diagnostics.some((diagnostic) => diagnostic.code === "unsafe-pattern"),
      false,
    );
  });

  it("carries the settings path on budget diagnostics raised while loading", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.globalSettingsPath, {
      instructions: { maxVisibleBytes: 16384 },
    });
    await writeSettings(fixture.projectSettingsPath, {
      instructions: { maxVisibleBytes: 65536 },
    });

    const configuration = await loadFixture(fixture, true);

    const exceeds = configuration.diagnostics.find(
      (diagnostic) => diagnostic.code === "budget-exceeds-global",
    );
    assert.ok(exceeds, "expected a budget-exceeds-global diagnostic");
    assert.equal(exceeds.layer, "project");
    assert.equal(exceeds.sourcePath, fixture.projectSettingsPath);
  });

  it("maps a settings file rejected by the security policy to settings-rejected", async () => {
    const fixture = await createSettingsFixture();
    await mkdir(fixture.globalSettingsPath, { recursive: true });

    const configuration = await loadFixture(fixture, true);

    assert.deepEqual(configuration.config, defaults);
    const rejected = configuration.diagnostics.find(
      (diagnostic) => diagnostic.code === "settings-rejected",
    );
    assert.ok(rejected, "expected a settings-rejected diagnostic");
    assert.equal(rejected.level, "error");
    assert.equal(rejected.sourcePath, fixture.globalSettingsPath);
  });

  it("maps a symlinked settings file to settings-rejected", async (context) => {
    const fixture = await createSettingsFixture();
    await writeSettings(path.join(fixture.root, "shared-settings.json"), {
      skills: { enabled: false },
    });
    await mkdir(path.dirname(fixture.globalSettingsPath), { recursive: true });
    try {
      await symlink(path.join(fixture.root, "shared-settings.json"), fixture.globalSettingsPath);
    } catch {
      context.skip("the platform cannot create file symlinks");
      return;
    }

    const configuration = await loadFixture(fixture, true);

    assert.equal(configuration.config.skills.enabled, true);
    const rejected = configuration.diagnostics.find(
      (diagnostic) => diagnostic.code === "settings-rejected",
    );
    assert.ok(rejected, "expected a settings-rejected diagnostic");
    assert.equal(rejected.sourcePath, fixture.globalSettingsPath);
  });

  it("skips adapter names that would corrupt the adapter map", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(
      fixture.globalSettingsPath,
      '{"skills":{"adapters":{"__proto__":{"global":"$HOME/.x"},"custom":{"global":null}}}}',
    );

    const configuration = await loadFixture(fixture, true);

    assert.equal(Object.keys(configuration.config.skills.adapters).includes("__proto__"), false);
    assert.equal(Object.getPrototypeOf(configuration.config.skills.adapters), Object.prototype);
    assert.ok(
      configuration.diagnostics.some((diagnostic) => diagnostic.code === "unsafe-adapter-name"),
    );
  });

  it("ignores project settings for an untrusted project", async () => {
    const fixture = await createSettingsFixture();
    await writeSettings(fixture.projectSettingsPath, {
      discovery: { rootPatterns: [] },
      skills: { enabled: false },
      ui: { showWarnings: false },
    });

    const untrusted = await loadFixture(fixture, false);

    assert.deepEqual(untrusted.config.discovery.rootPatterns, [".git", ".repo"]);
    assert.equal(untrusted.config.skills.enabled, true);
    assert.equal(untrusted.config.ui.showWarnings, true);
    assert.ok(
      untrusted.diagnostics.some(
        (diagnostic) =>
          diagnostic.code === "project-settings-untrusted" && diagnostic.level === "info",
      ),
    );

    const trusted = await loadFixture(fixture, true);

    assert.deepEqual(trusted.config.discovery.rootPatterns, []);
    assert.equal(trusted.config.skills.enabled, false);
    assert.equal(trusted.config.ui.showWarnings, true);
  });

  it("never reads the project layer through the port when the project is untrusted", async () => {
    const fixture = await createSettingsFixture();
    const readScopes: string[] = [];
    const port: SettingsPort = {
      readLayer(scope) {
        readScopes.push(scope);
        if (scope === "project") {
          throw new Error("project settings must not be read for an untrusted project");
        }
        return Promise.resolve({
          path: fixture.globalSettingsPath,
          data: { skills: { enabled: false } },
          diagnostics: [],
        });
      },
    };

    const configuration = await loadConfiguration(
      { cwd: fixture.cwd, isProjectTrusted: () => false },
      fixture.cwd,
      port,
    );

    assert.deepEqual(readScopes, ["global"]);
    assert.equal(configuration.config.skills.enabled, false);
    assert.equal(configuration.provenance["skills.enabled"], "global");
  });

  it("turns a failing settings port into a diagnostic", async () => {
    const fixture = await createSettingsFixture();
    const port: SettingsPort = {
      readLayer() {
        return Promise.reject(new Error("disk unavailable"));
      },
    };

    const configuration = await loadConfiguration(
      { cwd: fixture.cwd, isProjectTrusted: () => true },
      fixture.cwd,
      port,
    );

    assert.deepEqual(configuration.config, defaults);
    assert.ok(diagnosticCodes(configuration).includes("settings-unreadable"));
  });
});
