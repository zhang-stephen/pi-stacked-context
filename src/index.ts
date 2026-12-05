import path from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { completeStackedContextArgument } from "./commands/arguments.js";
import { buildExplainReport } from "./commands/explain.js";
import { runSettingsCommand } from "./commands/settings.js";
import { buildStatusReport, type OperationsState } from "./commands/status.js";
import { loadConfiguration } from "./config/settings.js";
import { isInside, pathKey } from "./discovery/paths.js";
import { findWorkspaceRoot } from "./discovery/roots.js";
import { isInstructionFileName, resolveInstructionPath } from "./instructions/discover.js";
import {
  applyInstructionPlan,
  formatInstructionBlock,
  prepareInstructionAddition,
} from "./instructions/inject.js";
import {
  createInstructionState,
  type InstructionSnapshot,
  type InstructionState,
  instructionSourceId,
  instructionStateData,
  recordDirectInstructionRead,
  reconcileVisibleInstructions,
  resetInstructionState,
  restoreInstructionState,
} from "./instructions/state.js";
import { visibleInstructionSourceIds } from "./instructions/visibility.js";
import {
  activateRuleScope,
  refreshRuleScope,
  ruleActivationTarget,
  ruleTargetDirectory,
  type RuleTarget,
} from "./rules/activate.js";
import { formatRulePointer, RULE_POINTER_CUSTOM_TYPE, type RuleBundle } from "./rules/bundles.js";
import { resolveRulePath, ruleScopeForDirectory } from "./rules/discover.js";
import {
  createRuleState,
  hasRulePointerEmitted,
  markRulePointerEmitted,
  resetRuleState,
  restoreRulePointerScopes,
  restoreRuleState,
  retainedRuleBranchEntries,
  type RuleState,
  type RuleStateData,
  ruleStateData,
} from "./rules/state.js";
import { createRulesTool } from "./rules/tool.js";
import { notifyDiagnosticSummary } from "./shared/notifications.js";
import { discoverSkillRoots } from "./skills/discover.js";
import {
  createDiagnosticsState,
  diagnosticsStateData,
  type DiagnosticResource,
  type DiagnosticsState,
  type DiagnosticsStateData,
  recordDiagnosticSnapshot,
  resetDiagnosticsState,
  restoreDiagnosticsState,
} from "./shared/diagnostics.js";
import {
  appendPersistedState,
  createPersistedStateEntry,
  readPersistedState,
} from "./shared/persistence.js";
import type { Diagnostic, EffectiveConfig } from "./shared/types.js";

const INSTRUCTION_STATE_KIND = "instructions";

/** Rule lifecycle state is persisted separately from instruction state. */
const RULE_STATE_KIND = "rules";

/** Diagnostics history is its own branch-local kind, never resource state. */
const DIAGNOSTICS_STATE_KIND = "diagnostics";

/**
 * Pi entry point. Startup and native `/reload` both emit `resources_discover`,
 * so every pass recomputes configuration and candidates from disk.
 *
 * Directory instructions augment successful read results and keep their own
 * visibility-aware cache. Additive rule packs activate scopes from structured
 * tool targets, emit body-free pointers, and return bodies only through
 * `stacked_context_rules`, so pruning a result never destroys recovery.
 */
export default function piStackedContext(pi: ExtensionAPI): void {
  const instructionState = createInstructionState();
  const ruleState = createRuleState();
  const diagnosticsState = createDiagnosticsState();

  pi.on("resources_discover", async (event, ctx) => {
    const configuration = await loadConfiguration(ctx, event.cwd);
    const discovery = await discoverSkillRoots({ cwd: event.cwd, config: configuration.config });
    recordAndReportDiagnostics(
      pi,
      ctx,
      configuration.config,
      diagnosticsState,
      "configuration",
      configuration.diagnostics,
    );
    recordAndReportDiagnostics(
      pi,
      ctx,
      configuration.config,
      diagnosticsState,
      "skills",
      discovery.diagnostics,
    );
    return { skillPaths: [...discovery.skillPaths] };
  });

  pi.registerTool(createRulesTool(ruleState));

  pi.registerCommand("stacked-context", {
    description: "Open stacked context settings or show read-only diagnostics",
    getArgumentCompletions: (argumentPrefix) => completeStackedContextArgument(argumentPrefix),
    handler: async (args, ctx) => {
      await handleStackedContextCommand(ctx, args, {
        instructionState,
        ruleState,
        diagnosticsState,
      });
    },
  });

  pi.on("session_start", async (event, ctx) => {
    if (event.reason === "resume" || event.reason === "fork") {
      restoreBranchInstructionState(ctx, instructionState);
      restoreBranchRuleState(ctx, ruleState);
      restoreBranchDiagnosticsState(ctx, diagnosticsState);
      reconcileRulePointers(pi, ctx, ruleState);
      return;
    }
    resetInstructionState(instructionState);
    if (event.reason === "reload") {
      // Reload starts a fresh runtime with empty memory, so the reset has to be
      // persisted; otherwise a resume before the next read would restore the
      // snapshots of the context that was replaced.
      persistInstructionState(pi, instructionState, [], true);
    }
    const hadDiagnostics = prepareDiagnosticsReset(diagnosticsState, ctx);
    if (event.reason === "reload" && hadDiagnostics) {
      // The reload runtime starts empty, so a reset must supersede earlier
      // history; a session with none writes nothing.
      persistDiagnosticsState(pi, diagnosticsState, true);
    }
    await rebuildRuleState(pi, ctx, ruleState, event.reason === "reload", diagnosticsState);
  });

  pi.on("session_compact", async (_event, ctx) => {
    resetInstructionState(instructionState);
    persistInstructionState(pi, instructionState, [], true);
    const hadDiagnostics = prepareDiagnosticsReset(diagnosticsState, ctx);
    if (hadDiagnostics) {
      persistDiagnosticsState(pi, diagnosticsState, true);
    }
    await refreshRuleStateAfterCompaction(pi, ctx, ruleState, diagnosticsState);
  });

  pi.on("session_tree", (_event, ctx) => {
    restoreBranchInstructionState(ctx, instructionState);
    restoreBranchRuleState(ctx, ruleState);
    restoreBranchDiagnosticsState(ctx, diagnosticsState);
    reconcileRulePointers(pi, ctx, ruleState);
  });

  pi.on("context", (event) => {
    // Bookkeeping only: the transcript decides what is still model-visible.
    reconcileVisibleInstructions(
      instructionState,
      visibleInstructionSourceIds(event.messages, instructionState),
    );
    return undefined;
  });

  pi.on("tool_result", async (event, ctx) => {
    if (event.isError || event.parentToolCallId !== undefined) {
      return undefined;
    }
    const ruleTarget = ruleActivationTarget(event.toolName, event.input);
    if (event.toolName !== "read" && ruleTarget === null) {
      return undefined;
    }

    const cwd = await resolveInstructionPath(ctx.cwd);
    const configuration = await loadConfiguration(ctx, cwd);
    const { config } = configuration;

    if (ruleTarget !== null) {
      await activateRulesForToolResult(
        pi,
        ctx,
        config,
        cwd,
        ruleTarget,
        ruleState,
        diagnosticsState,
      );
    }

    if (event.toolName !== "read") {
      return undefined;
    }
    const requestedPath = event.input.path;
    if (typeof requestedPath !== "string" || requestedPath.length === 0) {
      return undefined;
    }
    if (!config.instructions.enabled) {
      return undefined;
    }

    const targetPath = await resolveInstructionPath(path.resolve(cwd, requestedPath));
    if (isInstructionFileName(path.basename(targetPath))) {
      if (isInside(cwd, targetPath)) {
        // The direct read is the visible representation of that source, so the
        // extension never appends the same file to its own result.
        recordDirectInstructionRead(
          instructionState,
          event.toolCallId,
          instructionSourceId(targetPath),
        );
        persistInstructionState(pi, instructionState, []);
      }
      return undefined;
    }

    const plan = await prepareInstructionAddition({
      targetPath,
      cwd,
      config,
      state: instructionState,
    });
    recordAndReportDiagnostics(pi, ctx, config, diagnosticsState, "instructions", plan.diagnostics);
    if (!plan.accepted || plan.snapshots.length === 0) {
      return undefined;
    }

    applyInstructionPlan(instructionState, plan);
    persistInstructionState(pi, instructionState, plan.snapshots);
    return {
      content: [
        ...event.content,
        ...plan.snapshots.map((snapshot) => ({
          type: "text" as const,
          text: formatInstructionBlock(snapshot),
        })),
      ],
      details: event.details,
    };
  });
}

function persistInstructionState(
  pi: ExtensionAPI,
  state: InstructionState,
  snapshots: readonly InstructionSnapshot[],
  reset = false,
): void {
  appendPersistedState(
    pi,
    createPersistedStateEntry(
      INSTRUCTION_STATE_KIND,
      state.generation,
      instructionStateData(state, snapshots),
      reset,
    ),
  );
}

function restoreBranchInstructionState(ctx: ExtensionContext, state: InstructionState): void {
  restoreInstructionState(
    state,
    readPersistedState(ctx.sessionManager.getBranch(), INSTRUCTION_STATE_KIND),
  );
}

/**
 * Builds the rule state for a startup, new session, or reload. Reload refreshes
 * the previously active scopes from disk; startup activates only the cwd scope.
 */
async function rebuildRuleState(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  state: RuleState,
  reload: boolean,
  diagnosticsState: DiagnosticsState,
): Promise<void> {
  const cwd = await resolveRulePath(ctx.cwd);
  const { config } = await loadConfiguration(ctx, cwd);
  const persisted = readPersistedState<RuleStateData>(
    ctx.sessionManager.getBranch(),
    RULE_STATE_KIND,
  );
  const previous: RuleBundle[] = [];
  if (reload && persisted.length > 0) {
    // Restoring first seeds capture revisions, then the generation advances so
    // the refreshed bundles supersede the entries they replace.
    restoreRuleState(state, persisted);
    previous.push(...state.activeByScope.values());
  }

  resetRuleState(state);
  if (config.rules.enabled) {
    const workspace = await findWorkspaceRoot(cwd, config.discovery.rootPatterns);
    const cwdScope = await ruleScopeForDirectory(workspace.root, cwd);
    const scopes = new Map<string, RuleBundle | null>();
    for (const bundle of previous) {
      scopes.set(bundle.scope, bundle);
    }
    if (cwdScope !== null && !scopes.has(cwdScope)) {
      scopes.set(cwdScope, null);
    }
    const changedDiagnostics: Diagnostic[] = [];
    for (const [scope, previousBundle] of scopes) {
      const activation =
        previousBundle === null
          ? await activateRuleScope({ root: workspace.root, scope, state, config })
          : await refreshRuleScope({
              root: workspace.root,
              scope,
              state,
              config,
              previous: previousBundle,
            });
      collectChangedRuleDiagnostics(
        pi,
        diagnosticsState,
        changedDiagnostics,
        activation.diagnostics,
      );
    }
    notifyChangedRuleDiagnostics(ctx, config, changedDiagnostics);
  }

  // A session without any rule state writes nothing, so rule lifecycle entries
  // never appear for repositories that have no rule packs.
  if (state.activeByScope.size > 0 || (reload && persisted.length > 0)) {
    persistRuleState(pi, state, true);
  }
  reconcileRulePointers(pi, ctx, state);
}

/**
 * Compaction rebuilds the model-visible context, so every active scope is
 * re-read and its pointer is reconciled rather than assumed retained.
 */
async function refreshRuleStateAfterCompaction(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  state: RuleState,
  diagnosticsState: DiagnosticsState,
): Promise<void> {
  const previous = [...state.activeByScope.values()];
  const cwd = await resolveRulePath(ctx.cwd);
  const { config } = await loadConfiguration(ctx, cwd);

  resetRuleState(state);
  if (config.rules.enabled) {
    const workspace = await findWorkspaceRoot(cwd, config.discovery.rootPatterns);
    const changedDiagnostics: Diagnostic[] = [];
    for (const bundle of previous) {
      const activation = await refreshRuleScope({
        root: workspace.root,
        scope: bundle.scope,
        state,
        config,
        previous: bundle,
      });
      collectChangedRuleDiagnostics(
        pi,
        diagnosticsState,
        changedDiagnostics,
        activation.diagnostics,
      );
    }
    notifyChangedRuleDiagnostics(ctx, config, changedDiagnostics);
  }

  if (previous.length > 0) {
    persistRuleState(pi, state, true);
  }
  reconcileRulePointers(pi, ctx, state);
}

async function activateRulesForToolResult(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  config: EffectiveConfig,
  cwd: string,
  target: RuleTarget,
  state: RuleState,
  diagnosticsState: DiagnosticsState,
): Promise<void> {
  if (!config.rules.enabled) {
    return;
  }
  const requested = target.requestedPath === null ? cwd : path.resolve(cwd, target.requestedPath);
  const resolved = await resolveRulePath(requested);
  if (!isInside(cwd, resolved) && pathKey(resolved) !== pathKey(cwd)) {
    return;
  }

  const workspace = await findWorkspaceRoot(cwd, config.discovery.rootPatterns);
  const scope = await ruleScopeForDirectory(workspace.root, ruleTargetDirectory(target, resolved));
  if (scope === null) {
    return;
  }

  const activation = await activateRuleScope({
    root: workspace.root,
    scope,
    state,
    config,
  });
  reportRuleDiagnostics(pi, ctx, config, diagnosticsState, activation.diagnostics);
  if (activation.status !== "active" || activation.bundle === null) {
    return;
  }
  if (activation.pointer === null || hasRulePointerEmitted(state, scope)) {
    // An already active scope keeps its cached bundle and its pointer.
    return;
  }
  persistRuleState(pi, state, false);
  emitRulePointer(pi, state, activation.bundle);
}

function persistRuleState(pi: ExtensionAPI, state: RuleState, reset: boolean): void {
  appendPersistedState(
    pi,
    createPersistedStateEntry(RULE_STATE_KIND, state.generation, ruleStateData(state), reset),
  );
}

function restoreBranchRuleState(ctx: ExtensionContext, state: RuleState): void {
  restoreRuleState(
    state,
    readPersistedState<RuleStateData>(ctx.sessionManager.getBranch(), RULE_STATE_KIND),
  );
}

/** Emits a body-free pointer for every active scope that lacks one on this branch. */
function reconcileRulePointers(pi: ExtensionAPI, ctx: ExtensionContext, state: RuleState): void {
  restoreRulePointerScopes(state, retainedRuleBranchEntries(ctx.sessionManager.getBranch()));
  for (const bundle of state.activeByScope.values()) {
    if (!hasRulePointerEmitted(state, bundle.scope)) {
      emitRulePointer(pi, state, bundle);
    }
  }
}

function emitRulePointer(pi: ExtensionAPI, state: RuleState, bundle: RuleBundle): void {
  pi.sendMessage({
    customType: RULE_POINTER_CUSTOM_TYPE,
    content: formatRulePointer(bundle),
    display: false,
    details: {
      scope: bundle.scope,
      scopeRef: bundle.scopeRef,
      contentHash: bundle.contentHash,
    },
  });
  markRulePointerEmitted(state, bundle.scope);
}

function reportRuleDiagnostics(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  config: EffectiveConfig,
  diagnosticsState: DiagnosticsState,
  diagnostics: readonly Diagnostic[],
): void {
  const changed: Diagnostic[] = [];
  collectChangedRuleDiagnostics(pi, diagnosticsState, changed, diagnostics);
  notifyChangedRuleDiagnostics(ctx, config, changed);
}

/**
 * Records one rules pass and collects the diagnostics that formed a new
 * snapshot. A loop over several scopes is one processing event, so it collects
 * across the whole loop and notifies once instead of once per scope.
 */
function collectChangedRuleDiagnostics(
  pi: ExtensionAPI,
  state: DiagnosticsState,
  changed: Diagnostic[],
  diagnostics: readonly Diagnostic[],
): void {
  if (recordResourceDiagnostics(pi, state, "rules", diagnostics)) {
    changed.push(...diagnostics);
  }
}

/** At most one summary for the rules diagnostics a processing event recorded. */
function notifyChangedRuleDiagnostics(
  ctx: ExtensionContext,
  config: EffectiveConfig,
  changed: readonly Diagnostic[],
): void {
  if (changed.length === 0) {
    return;
  }
  notifyDiagnosticSummary(ctx, config.ui.showWarnings, "rules", changed);
}

/**
 * Records one diagnostics pass, then notifies only when that pass became a new
 * snapshot in the current generation. All items of the pass share at most one
 * summary notification, and unchanged repeated results stay silent.
 */
function recordAndReportDiagnostics(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  config: EffectiveConfig,
  state: DiagnosticsState,
  resource: DiagnosticResource,
  diagnostics: readonly Diagnostic[],
): void {
  if (!recordResourceDiagnostics(pi, state, resource, diagnostics)) {
    return;
  }
  notifyDiagnosticSummary(ctx, config.ui.showWarnings, resource, diagnostics);
}

/**
 * Starts a diagnostics generation above every persisted one, then clears live
 * history. This keeps a reload or compact reset newer than a branch that already
 * advanced through earlier compactions.
 */
function prepareDiagnosticsReset(state: DiagnosticsState, ctx: ExtensionContext): boolean {
  const persisted = readPersistedState<DiagnosticsStateData>(
    ctx.sessionManager.getBranch(),
    DIAGNOSTICS_STATE_KIND,
  );
  const hadDiagnostics = state.snapshots.length > 0 || persisted.length > 0;
  for (const entry of persisted) {
    state.generation = Math.max(state.generation, entry.generation);
  }
  resetDiagnosticsState(state);
  return hadDiagnostics;
}

function persistDiagnosticsState(pi: ExtensionAPI, state: DiagnosticsState, reset: boolean): void {
  appendPersistedState(
    pi,
    createPersistedStateEntry(
      DIAGNOSTICS_STATE_KIND,
      state.generation,
      diagnosticsStateData(state),
      reset,
    ),
  );
}

function restoreBranchDiagnosticsState(ctx: ExtensionContext, state: DiagnosticsState): void {
  restoreDiagnosticsState(
    state,
    readPersistedState<DiagnosticsStateData>(
      ctx.sessionManager.getBranch(),
      DIAGNOSTICS_STATE_KIND,
    ),
  );
}

/**
 * Records a diagnostics pass without letting a rejected session entry or a
 * broken diagnostics renderer break instruction injection or rule tool results.
 */
function recordResourceDiagnostics(
  pi: ExtensionAPI,
  state: DiagnosticsState,
  resource: DiagnosticResource,
  diagnostics: readonly Diagnostic[],
): boolean {
  try {
    if (recordDiagnosticSnapshot(state, resource, state.generation, diagnostics)) {
      persistDiagnosticsState(pi, state, false);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

async function handleStackedContextCommand(
  ctx: ExtensionCommandContext,
  args: string,
  state: OperationsState,
): Promise<void> {
  const parsed = /^(\S+)(?:\s+([\s\S]*))?$/.exec(args.trim());
  const subcommand = parsed?.[1] ?? "";
  const rest = (parsed?.[2] ?? "").trim();
  try {
    switch (subcommand) {
      case "settings":
        for (const message of await runSettingsCommand(ctx)) {
          ctx.ui.notify(message.text, message.type);
        }
        return;
      case "status":
        ctx.ui.notify(await buildStatusReport(ctx, state), "info");
        return;
      case "explain":
        if (rest.length === 0) {
          ctx.ui.notify("Usage: /stacked-context explain <path>", "warning");
          return;
        }
        ctx.ui.notify(await buildExplainReport(ctx, state, rest), "info");
        return;
      case "reload":
        ctx.ui.notify(
          "There is no extension reload command. Use Pi's native /reload command to reconstruct configuration and resources.",
          "warning",
        );
        return;
      default:
        ctx.ui.notify(
          "Usage: /stacked-context settings | /stacked-context status | /stacked-context explain <path>",
          "warning",
        );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    ctx.ui.notify(`Stacked context command failed: ${message}`, "error");
  }
}
