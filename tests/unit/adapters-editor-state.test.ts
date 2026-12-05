import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  type AdapterMap,
  adapterChannelValueProblem,
  adapterMapDelta,
  adapterMapSummary,
  adapterNameProblem,
  adapterNames,
  addAdapterEntry,
  clearAdapterChannel,
  cloneAdapterMap,
  isAdapterChannelOverridden,
  mergeAdapterMaps,
  removeAdapterChannel,
  removeAdapterEntry,
  restoreAdapterChannel,
  restoreAdapterEntry,
  setAdapterChannel,
} from "../../src/config/adapters-editor.js";

describe("adapter map state", () => {
  it("clones declared adapters, keeps null disables, and drops non-object entries", () => {
    const source = {
      dsh: { global: "~/.dsh", local: "**/.dsh" },
      "team.alpha": { local: "**/.team" },
      paused: null,
      broken: "not-an-adapter",
    };
    const cloned = cloneAdapterMap(source);
    assert.deepEqual(cloned, {
      dsh: { global: "~/.dsh", local: "**/.dsh" },
      "team.alpha": { local: "**/.team" },
      paused: { global: null, local: null },
    });
    assert.notEqual(cloned.dsh, source.dsh);
    assert.deepEqual(cloneAdapterMap(null), {});
    assert.deepEqual(cloneAdapterMap(["dsh"]), {});
  });

  it("keeps only declarable names editable and counts them in the summary", () => {
    const adapters: AdapterMap = {
      dsh: { global: "~/.dsh" },
      "team.alpha": { local: "**/.team" },
      claude: { local: "**/.claude" },
    };
    assert.deepEqual(adapterNames(adapters), ["claude", "dsh"]);
    assert.equal(adapterMapSummary({}), "None declared");
    assert.equal(adapterMapSummary({ dsh: {} }), "1 adapter (dsh)");
    assert.equal(adapterMapSummary(adapters), "2 adapters (claude, dsh)");
  });

  it("rejects reserved, unsafe, and malformed names", () => {
    assert.match(adapterNameProblem("", {}) ?? "", /name/i);
    assert.match(adapterNameProblem("agents", {}) ?? "", /agentSkills/);
    assert.match(adapterNameProblem("agentSkills", {}) ?? "", /agentSkills/);
    assert.match(adapterNameProblem("team.alpha", {}) ?? "", /A-Za-z0-9/);
    assert.match(adapterNameProblem("team/alpha", {}) ?? "", /A-Za-z0-9/);
    assert.match(adapterNameProblem("team alpha", {}) ?? "", /A-Za-z0-9/);
    assert.match(adapterNameProblem("__proto__", {}) ?? "", /not allowed/);
    assert.match(adapterNameProblem("dsh", { dsh: {} }) ?? "", /already exists/);
    assert.equal(adapterNameProblem("team-alpha", {}), null);
    assert.equal(adapterNameProblem("team_alpha", { dsh: {} }), null);
    assert.equal(adapterNameProblem("dsh", { "team.alpha": {} }), null);
  });

  it("validates channel values and treats blank input as a disable", () => {
    const envFallback = ["$", "{DSH_HOME:-~/.dsh}"].join("");
    assert.equal(adapterChannelValueProblem("global", envFallback), null);
    assert.equal(adapterChannelValueProblem("global", "D:/shared/agents"), null);
    assert.equal(adapterChannelValueProblem("global", "   "), null);
    assert.match(adapterChannelValueProblem("global", "bad\0value") ?? "", /NUL/);
    assert.equal(adapterChannelValueProblem("local", "**/.dsh"), null);
    assert.match(adapterChannelValueProblem("local", "/absolute/.dsh") ?? "", /workspace root/);
    assert.match(adapterChannelValueProblem("local", "../.dsh") ?? "", /escape/);
    assert.match(adapterChannelValueProblem("local", "!**/.dsh") ?? "", /negation/);
    assert.match(adapterChannelValueProblem("local", "**") ?? "", /literal/);
  });

  it("adds, edits, disables, and removes adapter entries without mutating the input", () => {
    const start: AdapterMap = { dsh: { global: "~/.dsh" } };
    const added = addAdapterEntry(start, " claude ");
    assert.deepEqual(added, { dsh: { global: "~/.dsh" }, claude: {} });
    assert.deepEqual(addAdapterEntry(added, "dsh"), { dsh: { global: "~/.dsh" }, claude: {} });

    const edited = setAdapterChannel(added, "dsh", "local", "**/.dsh");
    assert.deepEqual(edited.dsh, { global: "~/.dsh", local: "**/.dsh" });

    const disabled = setAdapterChannel(edited, "dsh", "global", "   ");
    assert.deepEqual(disabled.dsh, { global: null, local: "**/.dsh" });

    const cleared = removeAdapterChannel(disabled, "dsh", "local");
    assert.deepEqual(cleared.dsh, { global: null });
    assert.deepEqual(clearAdapterChannel(disabled, "dsh", "local").dsh, {
      global: null,
      local: null,
    });

    assert.deepEqual(removeAdapterEntry(cleared, "dsh"), { claude: {} });
    assert.deepEqual(start, { dsh: { global: "~/.dsh" } });
  });

  it("merges inherited and overridden channels, including explicit disables", () => {
    const base: AdapterMap = {
      dsh: { global: "~/.dsh", local: "**/.dsh" },
      claude: { global: "~/.claude" },
    };
    const override: AdapterMap = {
      dsh: { global: null },
      opencode: { local: "**/.opencode" },
    };
    assert.deepEqual(mergeAdapterMaps(base, override), {
      dsh: { global: null, local: "**/.dsh" },
      claude: { global: "~/.claude" },
      opencode: { local: "**/.opencode" },
    });
    assert.deepEqual(mergeAdapterMaps(base, {}), base);
  });

  it("derives a project delta that keeps only channels differing from the inherited value", () => {
    const base: AdapterMap = {
      dsh: { global: "~/.dsh", local: "**/.dsh" },
      claude: { global: "~/.claude", local: "**/.claude" },
    };
    assert.deepEqual(adapterMapDelta(base, base), {});
    assert.deepEqual(
      adapterMapDelta({ ...base, dsh: { global: "~/elsewhere", local: "**/.dsh" } }, base),
      { dsh: { global: "~/elsewhere" } },
    );
    assert.deepEqual(adapterMapDelta({ ...base, dsh: { global: null, local: "**/.dsh" } }, base), {
      dsh: { global: null },
    });
    assert.deepEqual(adapterMapDelta({ ...base, extra: { global: null, local: null } }, base), {});
    assert.deepEqual(adapterMapDelta({ claude: base.claude ?? {} }, base), {});
  });

  it("tracks per-channel overrides and restores inherited values", () => {
    const baseline: AdapterMap = { dsh: { global: "~/.dsh", local: "**/.dsh" } };
    const overridden: AdapterMap = { dsh: { global: null, local: "**/.project" } };
    assert.equal(isAdapterChannelOverridden(overridden, "dsh", "global", baseline), true);
    assert.equal(isAdapterChannelOverridden(overridden, "dsh", "local", baseline), true);
    assert.equal(
      isAdapterChannelOverridden({ dsh: { global: "~/.dsh" } }, "dsh", "global", baseline),
      false,
    );

    assert.deepEqual(restoreAdapterChannel(overridden, "dsh", "global", baseline), {
      dsh: { global: "~/.dsh", local: "**/.project" },
    });
    assert.deepEqual(restoreAdapterChannel(overridden, "dsh", "local", baseline), {
      dsh: { global: null, local: "**/.dsh" },
    });
    assert.deepEqual(restoreAdapterChannel(overridden, "dsh", "global", {}), {
      dsh: { local: "**/.project" },
    });
    assert.deepEqual(restoreAdapterEntry(overridden, "dsh", baseline), { dsh: baseline.dsh });
    assert.deepEqual(restoreAdapterEntry(overridden, "dsh", {}), {});
  });
});
