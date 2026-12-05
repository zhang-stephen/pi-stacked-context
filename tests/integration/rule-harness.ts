import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export type RuleEventHandler = (event: unknown, ctx: unknown) => unknown;

export interface RuleToolDefinition {
  name: string;
  execute(
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ): Promise<unknown>;
}

export interface PersistedEntryRecord {
  type: "custom";
  customType: string;
  data: unknown;
}

export interface MessageEntryRecord {
  type: "custom_message";
  customType: string;
  content: string | unknown[];
  display: boolean;
  details?: unknown;
}

export type RecordedEntry = PersistedEntryRecord | MessageEntryRecord;

export interface SentMessage {
  customType: string;
  content: string;
  display: boolean;
  details?: unknown;
}

export interface RuleFakeApi {
  readonly registered: string[];
  readonly tools: Map<string, RuleToolDefinition>;
  readonly entries: RecordedEntry[];
  readonly sentMessages: SentMessage[];
  emit(event: string, payload: unknown, ctx: RuleFakeContext): Promise<unknown>;
  on(event: string, handler: RuleEventHandler): () => void;
  appendEntry(customType: string, data?: unknown): void;
  sendMessage(message: SentMessage): void;
  registerTool(tool: RuleToolDefinition): void;
  registerCommand(): void;
}

export interface RuleFakeContext {
  readonly cwd: string;
  readonly hasUI: boolean;
  readonly ui: { notify(message: string, type?: string): void };
  readonly notifications: { message: string; type: string | undefined }[];
  readonly branch: readonly unknown[];
  isProjectTrusted(): boolean;
  readonly sessionManager: { getBranch(): readonly unknown[] };
}

export interface RuleFixture {
  readonly root: string;
  readonly repo: string;
  readonly cwd: string;
  readonly agentDir: string;
}

const temporaryRoots: string[] = [];

export async function createRuleFixture(): Promise<RuleFixture> {
  const root = await mkdtemp(path.join(tmpdir(), "stacked-context-rules-"));
  temporaryRoots.push(root);
  const repo = path.join(root, "repo");
  await mkdir(path.join(repo, ".git"), { recursive: true });
  const cwd = path.join(repo, "A", "B");
  await mkdir(cwd, { recursive: true });
  const agentDir = path.join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  return { root, repo, cwd, agentDir };
}

export async function cleanupRuleFixtures(): Promise<void> {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
}

/** Writes one rule file using native paths, creating its rule directory chain. */
export async function writeRuleFile(
  directory: string,
  sourceDirectory: ".agents" | ".claude",
  relativePath: string,
  content: string,
): Promise<string> {
  const target = path.join(directory, sourceDirectory, "rules", relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
  return target;
}

export function createRuleFakeApi(): RuleFakeApi {
  const handlers = new Map<string, RuleEventHandler[]>();
  const registered: string[] = [];
  const tools = new Map<string, RuleToolDefinition>();
  const entries: RecordedEntry[] = [];
  const sentMessages: SentMessage[] = [];

  async function emit(event: string, payload: unknown, ctx: RuleFakeContext): Promise<unknown> {
    let result: unknown;
    for (const handler of handlers.get(event) ?? []) {
      const value = await handler(payload, ctx);
      if (value !== undefined) {
        result = value;
      }
    }
    return result;
  }

  return {
    registered,
    tools,
    entries,
    sentMessages,
    emit,
    on(event: string, handler: RuleEventHandler) {
      registered.push(event);
      const existing = handlers.get(event) ?? [];
      existing.push(handler);
      handlers.set(event, existing);
      return () => undefined;
    },
    appendEntry(customType: string, data?: unknown) {
      entries.push({ type: "custom", customType, data });
    },
    sendMessage(message: SentMessage) {
      // Pi stores a sent custom message as a transcript entry as well as a
      // model-visible message, which is what branch reconciliation reads.
      sentMessages.push(message);
      entries.push({
        type: "custom_message",
        customType: message.customType,
        content: message.content,
        display: message.display,
        details: message.details,
      });
    },
    registerTool(tool: RuleToolDefinition) {
      tools.set(tool.name, tool);
    },
    registerCommand() {
      return undefined;
    },
  };
}

export function createRuleFakeContext(
  cwd: string,
  branch: readonly unknown[] = [],
): RuleFakeContext {
  const notifications: { message: string; type: string | undefined }[] = [];
  return {
    cwd,
    hasUI: false,
    notifications,
    branch,
    ui: {
      notify(message: string, type?: string) {
        notifications.push({ message, type });
      },
    },
    isProjectTrusted: () => true,
    sessionManager: { getBranch: () => branch },
  };
}

/** Replays recorded entries as one branch, the way resume or tree navigation sees them. */
export function ruleBranchEntries(entries: readonly RecordedEntry[]): Record<string, unknown>[] {
  return entries.map((entry, index) => {
    const base = {
      type: entry.type,
      id: `entry-${index}`,
      parentId: index === 0 ? null : `entry-${index - 1}`,
      timestamp: new Date(0).toISOString(),
      customType: entry.customType,
    };
    if (entry.type === "custom") {
      return { ...base, data: entry.data };
    }
    return { ...base, content: entry.content, display: entry.display, details: entry.details };
  });
}

export function ruleToolResult(event: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "tool_result",
    toolCallId: "read-call",
    input: {},
    content: [{ type: "text", text: "file contents\n" }],
    isError: false,
    details: undefined,
    ...event,
  };
}

export function resultText(result: unknown): string {
  const content = (result as { content?: { type?: string; text?: string }[] } | undefined)?.content;
  return (content ?? []).map((block) => block.text ?? "").join("\n");
}

export function resultDetails(result: unknown): { status?: string; diagnostics?: unknown[] } {
  return (
    (result as { details?: { status?: string; diagnostics?: unknown[] } } | undefined)?.details ??
    {}
  );
}

export async function invokeRulesTool(
  api: RuleFakeApi,
  ctx: RuleFakeContext,
  params: Record<string, unknown>,
): Promise<unknown> {
  const tool = api.tools.get("stacked_context_rules");
  if (tool === undefined) {
    throw new Error("stacked_context_rules was not registered");
  }
  return tool.execute("rules-call", params, undefined, undefined, ctx);
}
