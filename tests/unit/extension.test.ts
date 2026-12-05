import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, it } from "vitest";
import extension from "../../src/index.js";

describe("extension entry point", () => {
  it("registers the resource handlers and the rule tool when Pi loads the factory", () => {
    const registeredEvents: string[] = [];
    const registeredTools: string[] = [];
    const api = {
      on(event: string) {
        registeredEvents.push(event);
        return () => undefined;
      },
      registerTool(tool: { name: string }) {
        registeredTools.push(tool.name);
      },
    } as unknown as ExtensionAPI;

    extension(api);

    assert.deepEqual(registeredEvents, [
      "resources_discover",
      "session_start",
      "session_compact",
      "session_tree",
      "context",
      "tool_result",
    ]);
    assert.deepEqual(registeredTools, ["stacked_context_rules"]);
  });
});
