import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, it } from "vitest";
import extension from "../../src/index.js";

describe("extension entry point", () => {
  it("registers the resources_discover handler when Pi loads the factory", () => {
    const registeredEvents: string[] = [];
    const api = {
      on(event: string) {
        registeredEvents.push(event);
        return () => undefined;
      },
    } as unknown as ExtensionAPI;

    extension(api);

    assert.deepEqual(registeredEvents, ["resources_discover"]);
  });
});
