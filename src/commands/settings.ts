import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  openStackedContextSettings,
  stackedContextSettingsPaths,
  type StackedContextSettingsOpener,
} from "../config/ui.js";
import { resolveSessionCwd } from "./status.js";

export interface SettingsCommandDependencies {
  readonly openSettings?: StackedContextSettingsOpener;
}

export interface CommandMessage {
  readonly text: string;
  readonly type: "info" | "warning" | "error";
}

/**
 * Opens the native settings editor through `pi-extension-settings-tui`. The
 * project scope stays locked for an untrusted project, and saving never starts
 * automatic rediscovery: the message names Pi's native `/reload` instead.
 */
export async function runSettingsCommand(
  ctx: ExtensionCommandContext,
  dependencies: SettingsCommandDependencies = {},
): Promise<CommandMessage[]> {
  const cwd = resolveSessionCwd(ctx.cwd);
  if (cwd === null) {
    return [{ text: "Stacked context settings: the session cwd is unavailable.", type: "warning" }];
  }
  if (!ctx.hasUI) {
    const paths = stackedContextSettingsPaths({ cwd });
    return [
      {
        text: `Stacked context settings need Pi's interactive or RPC UI. Edit ${paths.global} or ${paths.project} directly, then run Pi's native /reload command.`,
        type: "warning",
      },
    ];
  }

  const openSettings = dependencies.openSettings ?? openStackedContextSettings;
  const result = await openSettings(ctx, {
    cwd,
    trustedProject: ctx.isProjectTrusted(),
  });
  const messages: CommandMessage[] = [];
  if (result.saved) {
    messages.push({
      text: "Stacked context settings saved. Run Pi's native /reload command for full resource rediscovery and reconstruction; the editor's own Reload action only reloads its form state.",
      type: "info",
    });
  }
  for (const warning of result.warnings) {
    messages.push({ text: `Stacked context settings: ${warning}`, type: "warning" });
  }
  return messages;
}
