import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { Diagnostic } from "../../src/shared/types.js";
import {
  notifyDiagnosticSummary,
  type NotificationSurface,
  summarizeDiagnostics,
} from "../../src/shared/notifications.js";

function diagnostic(level: Diagnostic["level"], code: string, message: string): Diagnostic {
  return { level, code, message };
}

function recordingSurface(hasUI = true): {
  surface: NotificationSurface;
  notifications: { message: string; type: string }[];
} {
  const notifications: { message: string; type: string }[] = [];
  return {
    surface: {
      hasUI,
      ui: {
        notify(message: string, type: string) {
          notifications.push({ message, type });
        },
      },
    },
    notifications,
  };
}

describe("diagnostic notification summaries", () => {
  it("summarizes actionable diagnostics as one bounded message", () => {
    const summary = summarizeDiagnostics("instructions", [
      diagnostic("error", "instruction-file-too-large", "too large"),
      diagnostic("warning", "instruction-source-unreadable", "unreadable"),
      diagnostic("warning", "instruction-source-unavailable", "unavailable"),
    ]);

    assert.ok(summary);
    assert.equal(summary.level, "error");
    assert.match(summary.message, /^Stacked context instructions: 1 error and 2 warnings/);
    assert.match(summary.message, /instruction-file-too-large/);
    assert.match(summary.message, /instruction-source-unreadable/);
    assert.match(summary.message, /instruction-source-unavailable/);
    assert.match(summary.message, /Run \/stacked-context status for detail\.$/);
  });

  it("ignores informational passes and empty lists", () => {
    assert.equal(summarizeDiagnostics("rules", []), null);
    assert.equal(
      summarizeDiagnostics("rules", [diagnostic("info", "rule-bundle-active", "active")]),
      null,
    );
  });

  it("bounds the named codes of a large snapshot", () => {
    const summary = summarizeDiagnostics(
      "rules",
      ["a", "b", "c", "d", "e"].map((code) => diagnostic("warning", code, code)),
    );

    assert.ok(summary);
    assert.equal(summary.level, "warning");
    assert.match(summary.message, /5 warnings/);
    assert.match(summary.message, /a, b, c, \+2 more/);
  });

  it("notifies once per recorded snapshot and honors showWarnings and UI availability", () => {
    const diagnostics = [diagnostic("warning", "rule-directory-unreadable", "unreadable")];

    const disabled = recordingSurface();
    notifyDiagnosticSummary(disabled.surface, false, "rules", diagnostics);
    assert.deepEqual(disabled.notifications, []);

    const headless = recordingSurface(false);
    notifyDiagnosticSummary(headless.surface, true, "rules", diagnostics);
    assert.deepEqual(headless.notifications, []);

    const enabled = recordingSurface();
    notifyDiagnosticSummary(enabled.surface, true, "rules", diagnostics);
    assert.equal(enabled.notifications.length, 1);
    assert.equal(enabled.notifications[0]?.type, "warning");
  });

  it("never lets a broken notification surface break the caller", () => {
    const surface: NotificationSurface = {
      hasUI: true,
      ui: {
        notify() {
          throw new Error("notification surface unavailable");
        },
      },
    };

    assert.doesNotThrow(() =>
      notifyDiagnosticSummary(surface, true, "instructions", [
        diagnostic("error", "instruction-file-too-large", "too large"),
      ]),
    );
  });
});
