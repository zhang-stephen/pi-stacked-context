import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, it, vi } from "vitest";
import extension from "../../src/index.js";
import { discoverRulePack } from "../../src/rules/discover.js";

type Handler = (event: unknown, ctx: unknown) => unknown;
type CommandHandler = (args: string, ctx: unknown) => Promise<void>;

interface ToolDefinition {
  name: string;
  execute(
    toolCallId: string,
    params: unknown,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<{
    content: { type: string; text: string }[];
    details: { status: string; diagnostics: unknown[] };
    isError: boolean;
  }>;
}

interface FakeApi {
  readonly entries: { customType: string; data: unknown }[];
  readonly sentMessages: unknown[];
  readonly tools: Map<string, ToolDefinition>;
  readonly command: CommandHandler;
  emit(event: string, payload: unknown, ctx: FakeContext): Promise<unknown>;
  on(event: string, handler: Handler): () => void;
  registerTool(tool: ToolDefinition): void;
  registerCommand(name: string, options: { handler: CommandHandler }): void;
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(message: unknown): void;
}

interface FakeContext {
  readonly cwd: string;
  readonly mode: string;
  readonly hasUI: boolean;
  readonly notifications: { message: string; type: string | undefined }[];
  branch: readonly unknown[];
  signal: undefined;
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
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-cross-"));
  temporaryRoots.push(root);
  const repo = path.join(root, "repo");
  await mkdir(path.join(repo, ".git"), { recursive: true });
  const cwd = path.join(repo, "A", "B");
  await mkdir(path.join(cwd, "C", "D"), { recursive: true });
  await writeFile(path.join(cwd, "C", "D", "file.py"), "print('file')\n");
  await writeFile(path.join(cwd, "C", "D", "other.py"), "print('other')\n");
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

function createApi(options: { readonly failDiagnostics?: boolean } = {}): FakeApi {
  const handlers = new Map<string, Handler[]>();
  const entries: { customType: string; data: unknown }[] = [];
  const sentMessages: unknown[] = [];
  const tools = new Map<string, ToolDefinition>();
  let command: CommandHandler = async () => undefined;

  return {
    entries,
    sentMessages,
    tools,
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
    registerTool(tool: ToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand(_name: string, options: { handler: CommandHandler }) {
      command = options.handler;
    },
    appendEntry(customType: string, data?: unknown) {
      const kind = (data as { kind?: unknown } | undefined)?.kind;
      if (options.failDiagnostics === true && kind === "diagnostics") {
        throw new Error("session rejected the diagnostics entry");
      }
      entries.push({ customType, data });
    },
    sendMessage(message: unknown) {
      sentMessages.push(message);
    },
  };
}

function createContext(
  cwd: string,
  trusted = true,
  branch: readonly unknown[] = [],
  hasUI = false,
): FakeContext {
  const notifications: { message: string; type: string | undefined }[] = [];
  return {
    cwd,
    mode: "print",
    hasUI,
    notifications,
    branch,
    signal: undefined,
    ui: {
      notify(message: string, type?: string) {
        notifications.push({ message, type });
      },
    },
    isProjectTrusted: () => trusted,
    sessionManager: { getBranch: () => branch },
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

async function start(api: FakeApi, ctx: FakeContext): Promise<string[]> {
  const discovery = (await api.emit(
    "resources_discover",
    { cwd: ctx.cwd, reason: "startup" },
    ctx,
  )) as { skillPaths?: string[] } | undefined;
  await api.emit("session_start", { reason: "startup" }, ctx);
  return discovery?.skillPaths ?? [];
}

async function readFile(api: FakeApi, ctx: FakeContext, target: string, id: string) {
  return (await api.emit("tool_result", readEvent(target, id), ctx)) as
    | { content: { type: string; text: string }[] }
    | undefined;
}

async function callRules(
  api: FakeApi,
  ctx: FakeContext,
  params: Record<string, unknown>,
): Promise<{ status: string; text: string }> {
  const tool = api.tools.get("stacked_context_rules");
  assert.ok(tool, "stacked_context_rules must be registered");
  const result = await tool.execute("rules-call", params, undefined, undefined, ctx);
  return { status: result.details.status, text: result.content[0]?.text ?? "" };
}

function branchFrom(api: FakeApi): readonly unknown[] {
  return api.entries.map((entry) => ({
    type: "custom",
    customType: entry.customType,
    data: entry.data,
  }));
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

describe("cross-resource lifecycle", () => {
  it("keeps skills, instructions, and rules operational together across one session", async () => {
    const fixture = await createFixture();
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    const skillPaths = await start(api, ctx);
    assert.equal(skillPaths.length, 1);
    assert.match(skillPaths[0] ?? "", /\.agents[\\/]skills$/);

    const first = await readFile(api, ctx, fixture.target, "call-1");
    assert.ok(first);
    assert.match(first.content[1]?.text ?? "", /# C instructions/);
    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    assert.match(pointer?.content ?? "", /Scope: A[\\/]B[\\/]C[\\/]D/);
    const scopeRef = /Scope-Ref: (scope_[0-9a-f]+)/.exec(pointer?.content ?? "")?.[1];
    assert.ok(scopeRef);

    const body = await callRules(api, ctx, { scopeRef });
    assert.equal(body.status, "current");
    assert.match(body.text, /# C rule/);

    const entriesAfterInjection = api.entries.length;
    const messagesAfterInjection = api.sentMessages.length;
    const repeated = await readFile(api, ctx, fixture.target, "call-2");
    assert.equal(repeated, undefined, "a still-visible source is not appended twice");
    assert.equal(api.entries.length, entriesAfterInjection, "no no-change persistence entry");
    assert.equal(api.sentMessages.length, messagesAfterInjection, "no no-change pointer");

    const sibling = path.join(fixture.cwd, "X", "Y", "sibling.py");
    await mkdir(path.dirname(sibling), { recursive: true });
    await writeFile(sibling, "print('sibling')\n");
    await mkdir(path.join(fixture.cwd, "X", "Y", ".agents", "rules"), { recursive: true });
    await writeFile(
      path.join(fixture.cwd, "X", "Y", ".agents", "rules", "sibling.md"),
      "# sibling rule\n",
    );
    await readFile(api, ctx, sibling, "call-3");
    const siblingPointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    assert.match(siblingPointer?.content ?? "", /Scope: A[\\/]B[\\/]X[\\/]Y/);
  });

  it("keeps instruction and rule pipelines unchanged by adapter declarations", async () => {
    const fixture = await createFixture();
    await writeSettings(
      fixture,
      {
        version: 1,
        skills: {
          adapters: {
            claude: { local: "**/.claude" },
            custom: { global: null, local: "**/.custom" },
          },
        },
      },
      null,
    );
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    const skillPaths = await start(api, ctx);
    assert.equal(skillPaths.length, 1);
    assert.match(skillPaths[0] ?? "", /\.agents[\\/]skills$/);

    const result = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(result?.content[1]?.text ?? "", /# C instructions/);
    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    const scopeRef = /Scope-Ref: (scope_[0-9a-f]+)/.exec(pointer?.content ?? "")?.[1];
    assert.ok(scopeRef);
    const body = await callRules(api, ctx, { scopeRef });
    assert.equal(body.status, "current");
    assert.match(body.text, /# C rule/);
  });

  it("keeps the other resources operational when a rule budget fails", async () => {
    const fixture = await createFixture();
    await writeSettings(fixture, null, {
      version: 1,
      rules: { maxBundleBytes: 1 },
    });
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    const skillPaths = await start(api, ctx);
    assert.equal(skillPaths.length, 1, "skills remain discoverable");

    const result = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(result?.content[1]?.text ?? "", /# C instructions/);
    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    const scopeRef = /Scope-Ref: (scope_[0-9a-f]+)/.exec(pointer?.content ?? "")?.[1];
    assert.ok(scopeRef);
    const body = await callRules(api, ctx, { scopeRef });
    assert.equal(body.status, "budget_exceeded");
    assert.doesNotMatch(body.text, /prefer tests/);
  });

  it("keeps injection working when diagnostics persistence fails", async () => {
    const fixture = await createFixture();
    await writeSettings(fixture, null, { version: 1, rules: { maxBundleBytes: 1 } });
    const api = createApi({ failDiagnostics: true });
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    await start(api, ctx);
    const result = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(result?.content[1]?.text ?? "", /# C instructions/);
    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    assert.match(pointer?.content ?? "", /Scope: A[\\/]B[\\/]C[\\/]D/);
  });

  it("keeps the other resources operational when project settings are malformed", async () => {
    const fixture = await createFixture();
    const projectSettings = path.join(fixture.cwd, ".pi", "stacked-context", "settings.json");
    await mkdir(path.dirname(projectSettings), { recursive: true });
    await writeFile(projectSettings, "{ not json");
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    const skillPaths = await start(api, ctx);
    assert.equal(skillPaths.length, 1);
    const result = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(result?.content[1]?.text ?? "", /# C instructions/);
    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    const scopeRef = /Scope-Ref: (scope_[0-9a-f]+)/.exec(pointer?.content ?? "")?.[1];
    const body = await callRules(api, ctx, { scopeRef: scopeRef ?? "" });
    assert.equal(body.status, "current");
  });

  it("rebuilds resources on compaction, reload, resume, tree navigation, and trust changes", async () => {
    const fixture = await createFixture();
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd);

    await start(api, ctx);
    await readFile(api, ctx, fixture.target, "call-1");
    assert.match(
      (api.sentMessages.at(-1) as { content?: string } | undefined)?.content ?? "",
      /Scope: A[\\/]B[\\/]C[\\/]D/,
    );

    await writeFile(path.join(fixture.cwd, "C", "AGENTS.md"), "# C instructions v2\nrefresh me\n");
    await api.emit("session_compact", {}, ctx);
    const afterCompact = await readFile(api, ctx, fixture.target, "call-2");
    assert.match(afterCompact?.content[1]?.text ?? "", /# C instructions v2/);
    assert.match(
      (api.sentMessages.at(-1) as { content?: string } | undefined)?.content ?? "",
      /Scope: A[\\/]B[\\/]C[\\/]D/,
    );

    await api.emit("session_start", { reason: "reload" }, ctx);
    const afterReload = await readFile(api, ctx, fixture.target, "call-3");
    assert.match(afterReload?.content[1]?.text ?? "", /# C instructions v2/);

    const branch = branchFrom(api);
    const resumeCtx = createContext(fixture.cwd, true, branch);
    await api.emit("session_start", { reason: "resume" }, resumeCtx);
    const messagesBeforeResumeRead = api.sentMessages.length;
    const resumed = await readFile(api, resumeCtx, fixture.target, "call-4");
    assert.equal(resumed, undefined, "visible snapshots restore from the branch");
    assert.equal(
      api.sentMessages.length,
      messagesBeforeResumeRead,
      "no duplicate pointer on resume",
    );

    await api.emit("session_tree", {}, createContext(fixture.cwd, true, []));
    const afterTree = await readFile(api, ctx, fixture.target, "call-5");
    assert.match(afterTree?.content[1]?.text ?? "", /# C instructions v2/);

    const untrusted = createContext(fixture.cwd, false);
    await writeSettings(fixture, null, {
      version: 1,
      skills: { enabled: false },
      rules: { enabled: false },
    });
    const untrustedSkills = await start(api, untrusted);
    assert.equal(
      untrustedSkills.length,
      1,
      "untrusted project settings cannot disable global features",
    );
    const untrustedRead = await readFile(api, untrusted, fixture.target, "call-6");
    assert.match(untrustedRead?.content[1]?.text ?? "", /# C instructions v2/);
  });

  it("does not follow symlinked rule sources outside the workspace or around a cycle", async (context) => {
    const fixture = await createFixture();
    const outside = path.join(fixture.root, "outside.md");
    await writeFile(outside, "# outside rule\nleaked\n");
    const ruleDirectory = path.join(fixture.cwd, "C", ".agents", "rules");
    try {
      await symlink(outside, path.join(ruleDirectory, "leak.md"));
      await symlink(ruleDirectory, path.join(ruleDirectory, "cycle"));
    } catch {
      context.skip("the platform cannot create symlinks");
      return;
    }

    const pack = await discoverRulePack(fixture.repo, "A/B/C");
    assert.deepEqual(
      pack.sources.map((source) => source.workspaceRelativePath),
      [path.join("A", "B", "C", ".agents", "rules", "rule.md")],
    );
    assert.ok(
      packetIncludesNoOutsideContent(pack),
      "outside rule content is never read into the pack",
    );
  });
});

function packetIncludesNoOutsideContent(pack: {
  sources: { content: string }[];
  diagnostics: { message: string }[];
}): boolean {
  return (
    pack.sources.every((source) => !source.content.includes("leaked")) &&
    pack.diagnostics.every((diagnostic) => !diagnostic.message.includes("leaked"))
  );
}

function diagnosticsEntries(api: FakeApi): unknown[] {
  return api.entries.filter(
    (entry) => (entry.data as { kind?: unknown } | undefined)?.kind === "diagnostics",
  );
}

function notificationMessages(ctx: FakeContext): string[] {
  return ctx.notifications.map((notification) => notification.message);
}

describe("diagnostic notification hygiene", () => {
  it("treats normally absent instruction files and rule directories as non-events", async () => {
    const fixture = await createFixture();
    await rm(path.join(fixture.cwd, "C", "AGENTS.md"));
    await rm(path.join(fixture.cwd, "C", ".agents", "rules"), { recursive: true });
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd, true, [], true);

    await start(api, ctx);
    const result = await readFile(api, ctx, fixture.target, "call-1");

    assert.equal(result, undefined, "no instruction source exists to append");
    assert.deepEqual(notificationMessages(ctx), []);
    assert.deepEqual(diagnosticsEntries(api), []);
  });

  it("stays silent when a visible instruction file and rule directory disappear", async () => {
    const fixture = await createFixture();
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd, true, [], true);

    await start(api, ctx);
    const first = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(first?.content[1]?.text ?? "", /# C instructions/);
    assert.deepEqual(notificationMessages(ctx), [], "informational passes never notify");

    await rm(path.join(fixture.cwd, "C", "AGENTS.md"));
    await rm(path.join(fixture.cwd, "C", ".agents", "rules"), { recursive: true });

    const sibling = path.join(fixture.cwd, "C", "D", "other.py");
    assert.equal(await readFile(api, ctx, sibling, "call-2"), undefined);

    await api.emit("session_compact", {}, ctx);
    assert.equal(await readFile(api, ctx, fixture.target, "call-3"), undefined);

    assert.deepEqual(notificationMessages(ctx), [], "removal after earlier visibility is silent");
    assert.deepEqual(diagnosticsEntries(api), [], "removal records no diagnostics history");
  });

  it("notifies once for unchanged diagnostics and again only for a changed snapshot", async () => {
    const fixture = await createFixture();
    await writeSettings(fixture, { version: 1, instructions: { maxFileBytes: 1 } }, null);
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd, true, [], true);

    await start(api, ctx);
    const baseline = ctx.notifications.length;

    await readFile(api, ctx, fixture.target, "call-1");
    assert.equal(ctx.notifications.length, baseline + 1);
    const firstSummary = ctx.notifications.at(-1);
    assert.equal(firstSummary?.type, "error");
    assert.match(firstSummary?.message ?? "", /^Stacked context instructions:/);
    assert.match(firstSummary?.message ?? "", /instruction-file-too-large/);
    assert.match(firstSummary?.message ?? "", /\/stacked-context status/);
    const recordedAfterFirst = diagnosticsEntries(api).length;
    assert.equal(recordedAfterFirst, 1);

    const sibling = path.join(fixture.cwd, "C", "D", "other.py");
    await readFile(api, ctx, sibling, "call-2");
    await readFile(api, ctx, fixture.target, "call-3");
    assert.equal(
      ctx.notifications.length,
      baseline + 1,
      "repeated tool results with the same diagnostics stay silent",
    );
    assert.equal(diagnosticsEntries(api).length, recordedAfterFirst);

    await writeSettings(fixture, { version: 1, instructions: { maxInjectionBytes: 1 } }, null);
    await readFile(api, ctx, fixture.target, "call-4");
    assert.equal(ctx.notifications.length, baseline + 2);
    assert.match(
      ctx.notifications.at(-1)?.message ?? "",
      /instruction-addition-too-large/,
      "a newly changed actionable snapshot may notify again",
    );
  });

  it("emits one rules summary for a multi-scope reload and compaction", async () => {
    const fixture = await createFixture();
    await writeSettings(fixture, { version: 1, rules: { maxBundleBytes: 1 } }, null);
    const secondScope = path.join(fixture.cwd, "E");
    await mkdir(path.join(secondScope, ".agents", "rules"), { recursive: true });
    await writeFile(
      path.join(secondScope, ".agents", "rules", "rule.md"),
      "# E rule\nprefer docs\n",
    );
    await writeFile(path.join(secondScope, "file.py"), "print('e')\n");

    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd, true, [], true);
    await start(api, ctx);
    await readFile(api, ctx, fixture.target, "call-1");
    await readFile(api, ctx, path.join(secondScope, "file.py"), "call-2");
    assert.equal(ctx.notifications.length, 2, "single-scope tool results keep one summary each");

    const branch = branchFrom(api);
    const reloadCtx = createContext(fixture.cwd, true, branch, true);
    await api.emit("resources_discover", { cwd: fixture.cwd, reason: "reload" }, reloadCtx);
    await api.emit("session_start", { reason: "reload" }, reloadCtx);
    assert.equal(
      reloadCtx.notifications.length,
      1,
      "a reload that refreshes two failing scopes emits one rules summary",
    );
    assert.match(
      reloadCtx.notifications[0]?.message ?? "",
      /^Stacked context rule packs: 2 errors \(budget_exceeded\)/,
    );

    await api.emit("session_compact", {}, reloadCtx);
    assert.equal(
      reloadCtx.notifications.length,
      2,
      "a compaction that refreshes two failing scopes adds one rules summary",
    );

    await readFile(api, reloadCtx, fixture.target, "call-3");
    await readFile(api, reloadCtx, path.join(secondScope, "file.py"), "call-4");
    assert.equal(
      reloadCtx.notifications.length,
      2,
      "unchanged repeats of an already active scope stay silent",
    );
  });

  it("records diagnostics without notifying when showWarnings is disabled", async () => {
    const fixture = await createFixture();
    await writeSettings(
      fixture,
      { version: 1, rules: { maxBundleBytes: 1 }, ui: { showWarnings: false } },
      null,
    );
    const api = createApi();
    extension(api as unknown as ExtensionAPI);
    const ctx = createContext(fixture.cwd, true, [], true);

    await start(api, ctx);
    const result = await readFile(api, ctx, fixture.target, "call-1");
    assert.match(result?.content[1]?.text ?? "", /# C instructions/);
    assert.deepEqual(notificationMessages(ctx), [], "showWarnings disables notifications only");
    assert.ok(diagnosticsEntries(api).length > 0, "diagnostics are still recorded");

    const pointer = api.sentMessages.at(-1) as { content?: string } | undefined;
    const scopeRef = /Scope-Ref: (scope_[0-9a-f]+)/.exec(pointer?.content ?? "")?.[1];
    const body = await callRules(api, ctx, { scopeRef });
    assert.equal(
      body.status,
      "budget_exceeded",
      "tool-result errors are independent of showWarnings",
    );

    const statusCtx = createContext(fixture.cwd);
    await api.command("status", statusCtx as unknown as ExtensionCommandContext);
    const status = statusCtx.notifications.map((notification) => notification.message).join("\n");
    assert.match(status, /budget_exceeded/);
  });
});
