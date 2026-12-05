import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";

type CommandHandler = (args: string, ctx: ExtensionCommandContext) => Promise<void>;

type CommandArgumentCompletion = (argumentPrefix: string) =>
  | readonly {
      readonly value: string;
      readonly label: string;
      readonly description?: string;
    }[]
  | null;

interface RegisteredCommand {
  readonly name: string;
  readonly handler: CommandHandler;
  readonly getArgumentCompletions: CommandArgumentCompletion | undefined;
}

interface FakeNotification {
  readonly message: string;
  readonly type: string | undefined;
}

interface FakeContext {
  readonly cwd: string;
  readonly mode: string;
  readonly hasUI: boolean;
  readonly notifications: FakeNotification[];
  ui: { notify(message: string, type?: string): void };
  isProjectTrusted(): boolean;
  readonly sessionManager: { getBranch(): readonly unknown[] };
  readonly signal: undefined;
}

interface Fixture {
  readonly root: string;
  readonly cwd: string;
  readonly agentDir: string;
}

const temporaryRoots: string[] = [];

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-commands-"));
  temporaryRoots.push(root);
  const cwd = path.join(root, "repo");
  await mkdir(path.join(cwd, ".git"), { recursive: true });
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "src", "file.ts"), "export const value = 1;\n");
  const agentDir = path.join(root, "agent");
  const home = path.join(root, "home");
  await mkdir(agentDir, { recursive: true });
  await mkdir(home, { recursive: true });
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("HOME", home);
  return { root, cwd, agentDir };
}

function createFakeContext(cwd: string, trusted = true): FakeContext {
  const notifications: FakeNotification[] = [];
  return {
    cwd,
    mode: "print",
    hasUI: false,
    notifications,
    signal: undefined,
    ui: {
      notify(message: string, type?: string) {
        notifications.push({ message, type });
      },
    },
    isProjectTrusted: () => trusted,
    sessionManager: { getBranch: () => [] },
  };
}

function registerExtension(): {
  readonly commands: RegisteredCommand[];
  readonly flags: string[];
  readonly shortcuts: string[];
} {
  const commands: RegisteredCommand[] = [];
  const flags: string[] = [];
  const shortcuts: string[] = [];
  const api = {
    on() {
      return () => undefined;
    },
    registerTool() {
      return undefined;
    },
    registerCommand(
      name: string,
      options: {
        handler: CommandHandler;
        getArgumentCompletions?: CommandArgumentCompletion;
      },
    ) {
      commands.push({
        name,
        handler: options.handler,
        getArgumentCompletions: options.getArgumentCompletions,
      });
    },
    registerFlag(name: string) {
      flags.push(name);
    },
    registerShortcut(name: string) {
      shortcuts.push(name);
    },
    appendEntry() {
      return undefined;
    },
    sendMessage() {
      return undefined;
    },
  } as unknown as ExtensionAPI;
  extension(api);
  return { commands, flags, shortcuts };
}

function onlyCommand(): CommandHandler {
  const registered = registerExtension();
  assert.equal(registered.commands.length, 1, "the extension registers exactly one command");
  const command = registered.commands[0];
  assert.ok(command, "the stacked-context command must be registered");
  assert.equal(command.name, "stacked-context");
  return command.handler;
}

async function run(command: CommandHandler, args: string, ctx: FakeContext): Promise<string[]> {
  await command(args, ctx as unknown as ExtensionCommandContext);
  return ctx.notifications.map((notification) => notification.message);
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("stacked-context command", () => {
  it("registers only the stacked-context command, with no flags or shortcuts", async () => {
    await createFixture();
    const registered = registerExtension();
    assert.deepEqual(
      registered.commands.map((command) => command.name),
      ["stacked-context"],
    );
    assert.deepEqual(registered.flags, []);
    assert.deepEqual(registered.shortcuts, []);
  });

  it("accepts settings, status, and explain and rejects every other subcommand", async () => {
    const fixture = await createFixture();
    const command = onlyCommand();
    const ctx = createFakeContext(fixture.cwd);

    const settings = await run(command, "settings", ctx);
    assert.ok(
      settings.some((message) => message.includes("interactive or RPC")),
      "settings in print mode explains where the editor is available",
    );
    assert.ok(settings.every((message) => !message.includes("Usage: /stacked-context")));

    const status = await run(command, "status", ctx);
    assert.ok(status.some((message) => message.includes("Stacked context status")));

    const explain = await run(command, "explain src/file.ts", ctx);
    assert.ok(explain.some((message) => message.includes("Stacked context explain")));

    const usage = await run(command, "configure", ctx);
    assert.ok(
      usage.some(
        (message) =>
          message.includes("/stacked-context settings") &&
          message.includes("/stacked-context status") &&
          message.includes("/stacked-context explain <path>"),
      ),
    );

    const missingPath = await run(command, "explain", ctx);
    assert.ok(missingPath.some((message) => message.includes("explain <path>")));
  });

  it("registers native argument completion for the supported subcommands", async () => {
    await createFixture();
    const registered = registerExtension();
    const command = registered.commands[0];
    assert.ok(command, "the stacked-context command must be registered");
    const completions = command.getArgumentCompletions;
    assert.ok(completions, "the command must register getArgumentCompletions");

    assert.deepEqual(
      completions("")?.map((item) => item.value),
      ["settings", "status", "explain "],
    );
    assert.deepEqual(
      completions("sta")?.map((item) => item.label),
      ["status"],
    );
    assert.equal(completions("sta "), null);
    assert.equal(completions("unknown"), null);

    const explainItem = completions("expl")?.[0];
    assert.ok(explainItem, "explain must be offered");
    assert.equal(
      explainItem.value.endsWith(" "),
      true,
      "accepting explain leaves a trailing space for the path",
    );
  });

  it("rejects a reload subcommand with native /reload guidance", async () => {
    const fixture = await createFixture();
    const command = onlyCommand();
    const ctx = createFakeContext(fixture.cwd);

    const messages = await run(command, "reload", ctx);
    const combined = messages.join("\n");
    assert.match(combined, /no extension reload command/i);
    assert.match(combined, /native \/reload/);
  });

  it("keeps status compact and never prints raw settings values or secrets", async () => {
    const fixture = await createFixture();
    vi.stubEnv("STACKED_CONTEXT_SECRET", "hunter2-secret-value");
    const settingsPath = path.join(fixture.agentDir, "stacked-context", "settings.json");
    await mkdir(path.dirname(settingsPath), { recursive: true });
    await writeFile(
      settingsPath,
      JSON.stringify({
        version: 1,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the settings value uses the documented environment form.
        skills: { adapters: { claude: { global: "${STACKED_CONTEXT_MISSING}/.claude" } } },
        instructions: { maxFileBytes: 16384 },
      }),
    );
    const command = onlyCommand();
    const ctx = createFakeContext(fixture.cwd);
    // Split the documented environment form so the assertion never contains a
    // literal placeholder that Biome flags as a suspicious template string.
    const adapterExpression = ["$", "{STACKED_CONTEXT_MISSING}", "/.claude"].join("");

    const messages = await run(command, "status", ctx);
    const combined = messages.join("\n");
    assert.match(combined, /Adapters: claude \(1 declared\)/);
    assert.match(combined, /Resources: skills on; instructions on; rules on/);
    assert.ok(!combined.includes("16384"), "status does not print effective budget values");
    assert.ok(
      !combined.includes(adapterExpression),
      "status does not print the raw adapter expression",
    );
    assert.ok(
      !combined.includes("hunter2-secret-value"),
      "unrelated environment values are absent",
    );
  });

  it("shows an untrusted project as ignored", async () => {
    const fixture = await createFixture();
    const projectSettings = path.join(fixture.cwd, ".pi", "stacked-context", "settings.json");
    await mkdir(path.dirname(projectSettings), { recursive: true });
    await writeFile(projectSettings, "{ not json");
    const command = onlyCommand();
    const ctx = createFakeContext(fixture.cwd, false);

    const messages = await run(command, "status", ctx);
    const combined = messages.join("\n");
    assert.match(combined, /Project trust: untrusted/);
    assert.ok(
      !combined.includes("settings-malformed-json"),
      "an untrusted project settings file is never read",
    );
  });
});
