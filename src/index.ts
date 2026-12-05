import path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadConfiguration } from "./config/settings.js";
import { isInside } from "./discovery/paths.js";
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
import { discoverSkillRoots } from "./skills/discover.js";
import {
  appendPersistedState,
  createPersistedStateEntry,
  readPersistedState,
} from "./shared/persistence.js";
import type { Diagnostic, EffectiveConfig } from "./shared/types.js";

const INSTRUCTION_STATE_KIND = "instructions";

/**
 * Pi entry point. Startup and native `/reload` both emit `resources_discover`,
 * so every pass recomputes configuration and candidates from disk. Directory
 * instructions augment successful read results and keep their own
 * visibility-aware cache, which compaction and reload reset.
 */
export default function piStackedContext(pi: ExtensionAPI): void {
  const instructionState = createInstructionState();

  pi.on("resources_discover", async (event, ctx) => {
    const configuration = await loadConfiguration(ctx, event.cwd);
    const discovery = await discoverSkillRoots({ cwd: event.cwd, config: configuration.config });
    return { skillPaths: [...discovery.skillPaths] };
  });

  pi.on("session_start", (event, ctx) => {
    if (event.reason === "resume" || event.reason === "fork") {
      restoreBranchInstructionState(ctx, instructionState);
      return;
    }
    resetInstructionState(instructionState);
    if (event.reason === "reload") {
      // Reload starts a fresh runtime with empty memory, so the reset has to be
      // persisted; otherwise a resume before the next read would restore the
      // snapshots of the context that was replaced.
      persistInstructionState(pi, instructionState, [], true);
    }
  });

  pi.on("session_compact", () => {
    resetInstructionState(instructionState);
    persistInstructionState(pi, instructionState, [], true);
  });

  pi.on("session_tree", (_event, ctx) => {
    restoreBranchInstructionState(ctx, instructionState);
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
    if (event.toolName !== "read" || event.isError || event.parentToolCallId !== undefined) {
      return undefined;
    }
    const requestedPath = event.input.path;
    if (typeof requestedPath !== "string" || requestedPath.length === 0) {
      return undefined;
    }

    const cwd = await resolveInstructionPath(ctx.cwd);
    const configuration = await loadConfiguration(ctx, cwd);
    const { config } = configuration;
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
    reportInstructionDiagnostics(ctx, config, event.toolCallId, plan.diagnostics);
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

function reportInstructionDiagnostics(
  ctx: ExtensionContext,
  config: EffectiveConfig,
  toolCallId: string,
  diagnostics: readonly Diagnostic[],
): void {
  if (!config.ui.showWarnings || !ctx.hasUI) {
    return;
  }
  for (const diagnostic of diagnostics) {
    if (diagnostic.level === "info") {
      continue;
    }
    ctx.ui.notify(
      `Directory instructions (${diagnostic.code}, read ${toolCallId}): ${diagnostic.message}`,
      diagnostic.level === "error" ? "error" : "warning",
    );
  }
}
