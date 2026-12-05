import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { completeStackedContextArgument } from "../../src/commands/arguments.js";

function values(prefix: string): string[] | null {
  const items = completeStackedContextArgument(prefix);
  return items === null ? null : items.map((item) => item.value);
}

describe("stacked-context argument completion", () => {
  it("offers every supported subcommand for an empty prefix", () => {
    const items = completeStackedContextArgument("");
    assert.ok(items, "an empty prefix must offer the subcommands");
    assert.deepEqual(
      items.map((item) => item.label),
      ["settings", "status", "explain"],
    );
    assert.equal(items[0]?.description?.length ? true : false, true);
  });

  it("adds a trailing space only for the subcommand that takes a path", () => {
    assert.deepEqual(values(""), ["settings", "status", "explain "]);
    assert.deepEqual(values("exp"), ["explain "]);
    assert.deepEqual(values("status"), ["status"]);
  });

  it("filters by the typed prefix", () => {
    assert.deepEqual(values("s"), ["settings", "status"]);
    assert.deepEqual(values("st"), ["status"]);
    assert.deepEqual(values("set"), ["settings"]);
    assert.deepEqual(values("e"), ["explain "]);
    assert.deepEqual(values("explain"), ["explain "]);
  });

  it("returns null when no subcommand matches", () => {
    assert.equal(values("nope"), null);
    assert.equal(values("statuses"), null);
    assert.equal(values("S"), null, "subcommands are matched case-sensitively");
    assert.equal(values("reload"), null, "reload is guidance, not a supported subcommand");
  });

  it("leaves argument and path prefixes to Pi instead of completing them", () => {
    assert.equal(values("explain "), null);
    assert.equal(values("explain src/"), null);
    assert.equal(values("explain ~/notes.md"), null);
    assert.equal(values("settings extra"), null);
    assert.equal(values(" "), null);
  });
});
