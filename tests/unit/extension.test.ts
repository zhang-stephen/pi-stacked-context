import assert from "node:assert/strict";
import { describe, it } from "vitest";
import extension from "../../src/index.js";

describe("placeholder package", () => {
  it("exports a Pi extension factory", () => {
    assert.equal(typeof extension, "function");
    assert.doesNotThrow(() => extension());
  });
});
