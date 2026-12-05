import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";

type Handler = (event: unknown, ctx: unknown) => unknown;
type CommandHandler = (args: string, ctx: unknown) => Promise<void>;

interface FakeApi {
  readonly entries: { customType: string; data: unknown }[];
  readonly sentMessages: unknown[];
  readonly command: CommandHandler;
  emit(event: string, payload: unknown, ctx: FakeContext): Promise<unknown>;
  on(event: string, handler: Handler): () => void;
  registerTool(): void;
  registerCommand(name: string, options: { handler: CommandHandler }): void;
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(message: unknown): void;
}

interface FakeContext {
  readonly cwd: string;
  readonly mode: string;
  readonly hasUI: boolean;
  readonly notifications: { message: string; type: string | undefined }[];
  readonly branch: readonly unknown[];
  readonly signal: undefined;
  ui: { notify(message: string, type?: string): void };
  isProjectTrusted(): boolean;
  readonly sessionManager: { getBranch(): readonly unknown[] };
}

interface Fixture {
  readonly root: string;
  readonly repo: string;
  readonly cwd: string;
  readonly agentDir: string;
  readonly target: string;
}

const temporaryRoots: string[] = [];

async function createFixture(): Promise<Fixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-status-"));
  temporaryRoots.push(root);
  const repo = path.join(root, "repo");
  await mkdir(path.join(repo, ".git"), { recursive: true });
  const cwd = path.join(repo, "A", "B");
  await mkdir(path.join(cwd, "C", "D"), { recursive: true });
  await writeFile(path.join(cwd, "C", "D", "file.py"), "print('file')\n");
  await writeFile(path.join(cwd, "C", "AGENTS.md"), "# C instructions\nread carefully\n");
  await mkdir(path.join(cwd, "C", ".agents", "rules"), { recursive: true });
  await writeFile(path.join(cwd, "C", ".agents", "rules", "rule.md"), "# C rule\nprefer tests\n");
  await mkdir(path.join(cwd, "C", ".agents", "skills", "demo"), { recursive: true });
  const agentDir = path.join(root, "agent");
  const home = path.join(root, "home");
  await mkdir(agentDir, { recursive: true });
  await mkdir(home, { recursive: true });
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("HOME", home);
  return { root, repo, cwd, agentDir, target: path.join(cwd, "C", "D", "file.py") };
}

function createFakeApi(commandFactory: (handler: CommandHandler) => void): FakeApi {
  const handlers = new Map<string, Handler[]>();
  const entries: { customType: string; data: unknown }[] = [];
  const sentMessages: unknown[] = [];
  let command: CommandHandler = async () => undefined;

  return {
    entries,
    sentMessages,
    get command() {
      return command;
    },
    async emit(event, payload, ctx) {
      let result: unknown;
      for (const handler of handlers.get(event) ?? []) {
        const value = await handler(payload, ctx);
        if (value !== undefined) {
          result = value;
        }
      }
      return result;
    },
    on(event: string, handler: Handler) {
      const existing = handlers.get(event) ?? [];
      existing.push(handler);
      handlers.set(event, existing);
      return () => undefined;
    },
    registerTool() {
      return undefined;
    },
    registerCommand(_name: string, options: { handler: CommandHandler }) {
      command = options.handler;
      commandFactory(command);
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push({ customType, data });
    },
    sendMessage(message: unknown) {
      sentMessages.push(message);
    },
  };
}

function createFakeContext(cwd: string, trusted = true): FakeContext {
  const notifications: { message: string; type: string | undefined }[] = [];
  return {
    cwd,
    mode: "print",
    hasUI: false,
    notifications,
    branch: [],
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

function readEvent(targetPath: string, toolCallId: string): Record<string, unknown> {
  return {
    type: "tool_result",
    toolName: "read",
    toolCallId,
    input: { path: targetPath },
    content: [{ type: "text", text: "print('file')\n" }],
    isError: false,
  };
}

async function runCommand(api: FakeApi, ctx: FakeContext, args: string): Promise<string> {
  await api.command(args, ctx as unknown as ExtensionCommandContext);
  return ctx.notifications.map((notification) => notification.message).join("\n");
}

async function writeSettings(
  fixture: Fixture,
  global: unknown | null,
  project: unknown | null,
): Promise<void> {
  if (global !== null) {
    const target = path.join(fixture.agentDir, "stacked-context", "settings.json");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(global));
  }
  if (project !== null) {
    const target = path.join(fixture.cwd, ".pi", "stacked-context", "settings.json");
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, JSON.stringify(project));
  }
}

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("status and explain commands", () => {
  it("reports effective provenance with disabled, clamped, project, and untrusted labels", async () => {
    const fixture = await createFixture();
    await writeSettings(
      fixture,
      {
        version: 1,
        skills: { enabled: false },
        instructions: { maxFileBytes: 2_000_000, maxVisibleBytes: 16384 },
      },
      { version: 1, skills: { enabled: true }, rules: { maxBundleBytes: 4096 } },
    );

    const api = createFakeApi(() => undefined);
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd, true);
    const status = await runCommand(api, ctx, "status");

    assert.match(status, /skills\.enabled: false \[Disabled by global policy\]/);
    assert.match(status, /skills\.agentSkills\.global: true \[Default\]/);
    assert.match(status, /skills\.agentSkills\.local: true \[Default\]/);
    assert.doesNotMatch(status, /showStatus/);
    assert.match(status, /showWarnings/);
    assert.match(status, /instructions\.maxFileBytes: 32768 \[Default; Clamped by budget policy\]/);
    assert.match(status, /instructions\.maxVisibleBytes: 16384 \[Global\]/);
    assert.match(status, /rules\.maxBundleBytes: 4096 \[Project\]/);
    assert.match(status, /Global settings: .*\[loaded\]/);
    assert.match(status, /Project settings: .*\[loaded\]/);

    const untrustedContext = createFakeContext(fixture.cwd, false);
    const untrusted = await runCommand(api, untrustedContext, "status");
    assert.match(untrusted, /Ignored because project is untrusted/);
    assert.match(untrusted, /not present; Default|\[loaded\]/);
    assert.doesNotMatch(untrusted, /rules\.maxBundleBytes: 4096/);
  });

  it("shows candidates, hashes, activation, budgets, and recovery for one path", async () => {
    const fixture = await createFixture();
    const api = createFakeApi(() => undefined);
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd, true);

    await api.emit("resources_discover", { cwd: fixture.cwd, reason: "startup" }, ctx);
    await api.emit("session_start", { reason: "startup" }, ctx);
    await api.emit("tool_result", readEvent(fixture.target, "call-1"), ctx);

    const entriesBefore = api.entries.length;
    const messagesBefore = api.sentMessages.length;
    const explain = await runCommand(api, ctx, "explain C/D/file.py");

    assert.match(explain, new RegExp(`Workspace root: ${escapeRegExp(fixture.repo)}`));
    assert.match(explain, /extension: .*AGENTS\.md/);
    assert.match(explain, /scope: C[\\/]\*\*/);
    assert.match(explain, /snapshot: hash [0-9a-f]{64}/);
    assert.match(explain, /scope: A[\\/]B[\\/]C[\\/]D/);
    assert.match(explain, /reference: scope_[0-9a-f]{16}/);
    assert.match(explain, /activation: active/);
    assert.match(explain, /bundle budget: 65536 bytes/);
    assert.match(explain, /recovery: pruned bodies are recoverable/);
    assert.match(explain, /Recorded diagnostics:/);

    assert.equal(api.entries.length, entriesBefore, "explain writes no session entries");
    assert.equal(api.sentMessages.length, messagesBefore, "explain sends no context messages");
  });

  it("reports the descendant instruction chain when cwd and target enter through an alias", async () => {
    const fixture = await createFixture();
    await writeFile(path.join(fixture.cwd, "AGENTS.md"), "# native cwd\n");
    // A junction resolves to the same directory without following file symlinks,
    // so this reproduces the short/long identity split that a Windows 8.3
    // temporary root produces on CI on every platform.
    const alias = path.join(fixture.root, "alias-repo");
    await symlink(fixture.repo, alias, "junction");
    const aliasCwd = path.join(alias, "A", "B");
    const canonicalCwd = await realpath(fixture.cwd);
    const api = createFakeApi(() => undefined);
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(aliasCwd, true);

    const explain = await runCommand(api, ctx, `explain ${path.join("C", "D", "file.py")}`);

    assert.match(explain, new RegExp(`Session cwd: ${escapeRegExp(aliasCwd)}`));
    assert.doesNotMatch(explain, /outside the session cwd/);
    assert.match(
      explain,
      new RegExp(`native \\(excluded\\): ${escapeRegExp(path.join(canonicalCwd, "AGENTS.md"))}`),
    );
    assert.match(
      explain,
      new RegExp(`extension: ${escapeRegExp(path.join(canonicalCwd, "C", "AGENTS.md"))}`),
    );
    assert.ok(
      explain.indexOf(`native (excluded): ${path.join(canonicalCwd, "AGENTS.md")}`) <
        explain.indexOf(`extension: ${path.join(canonicalCwd, "C", "AGENTS.md")}`),
      "the chain stays ordered from the native cwd outward to the descendant",
    );
    assert.match(explain, /scope: C[\\/]\*\*/);
  });

  it("reports an outside-cwd target without extension instructions", async () => {
    const fixture = await createFixture();
    const api = createFakeApi(() => undefined);
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext(fixture.cwd, true);

    const explain = await runCommand(api, ctx, "explain ../outside.txt");
    assert.match(explain, /outside the session cwd/);
    assert.doesNotMatch(explain, /AGENTS\.md/);
  });

  it("handles an unavailable session cwd without throwing", async () => {
    const api = createFakeApi(() => undefined);
    extension(api as unknown as ExtensionAPI);
    const ctx = createFakeContext("", true);

    const status = await runCommand(api, ctx, "status");
    assert.match(status, /Session cwd: unavailable/);
    const explain = await runCommand(api, ctx, "explain file.ts");
    assert.match(explain, /Session cwd: unavailable/);
  });
});

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
