import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadConfiguration } from "./config/settings.js";
import { discoverSkillRoots } from "./skills/discover.js";

/**
 * Pi entry point. Startup and native `/reload` both emit `resources_discover`,
 * so every pass recomputes configuration and candidates from disk.
 */
export default function piStackedContext(pi: ExtensionAPI): void {
  pi.on("resources_discover", async (event, ctx) => {
    const configuration = await loadConfiguration(ctx, event.cwd);
    const discovery = await discoverSkillRoots({ cwd: event.cwd, config: configuration.config });
    return { skillPaths: [...discovery.skillPaths] };
  });
}
