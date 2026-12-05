import type { DiagnosticResource } from "./diagnostics.js";
import type { Diagnostic } from "./types.js";

/** UI capabilities a diagnostic notification needs; a print-mode session has no UI. */
export interface NotificationSurface {
  readonly hasUI: boolean;
  ui: { notify(message: string, type: "info" | "warning" | "error"): void };
}

export interface DiagnosticSummary {
  readonly message: string;
  readonly level: "warning" | "error";
}

const RESOURCE_LABELS: Record<DiagnosticResource, string> = {
  configuration: "Stacked context configuration",
  skills: "Stacked context skills",
  instructions: "Stacked context instructions",
  rules: "Stacked context rule packs",
};

const SUMMARY_HINT = "Run /stacked-context status for detail.";

/** Codes named in one summary, so a large snapshot still produces a short message. */
const NAMED_CODE_LIMIT = 3;

/**
 * One concise summary for the actionable part of a diagnostic pass. It returns
 * null when the pass has no warning or error, so an informational pass is never
 * turned into a notification.
 */
export function summarizeDiagnostics(
  resource: DiagnosticResource,
  diagnostics: readonly Diagnostic[],
): DiagnosticSummary | null {
  const actionable = diagnostics.filter((diagnostic) => diagnostic.level !== "info");
  if (actionable.length === 0) {
    return null;
  }
  const errors = actionable.filter((diagnostic) => diagnostic.level === "error").length;
  const warnings = actionable.length - errors;
  const counts: string[] = [];
  if (errors > 0) {
    counts.push(`${errors} ${errors === 1 ? "error" : "errors"}`);
  }
  if (warnings > 0) {
    counts.push(`${warnings} ${warnings === 1 ? "warning" : "warnings"}`);
  }
  const codes = [...new Set(actionable.map((diagnostic) => diagnostic.code))];
  const named = codes.slice(0, NAMED_CODE_LIMIT).join(", ");
  const remainder = codes.length - NAMED_CODE_LIMIT;
  return {
    message: `${RESOURCE_LABELS[resource]}: ${counts.join(" and ")} (${named}${
      remainder > 0 ? `, +${remainder} more` : ""
    }). ${SUMMARY_HINT}`,
    level: errors > 0 ? "error" : "warning",
  };
}

/**
 * Sends at most one summary notification for a pass the caller already proved
 * newly recorded in the current generation. Repeated unchanged snapshots never
 * reach this call, and `showWarnings` controls notifications only.
 */
export function notifyDiagnosticSummary(
  surface: NotificationSurface,
  showWarnings: boolean,
  resource: DiagnosticResource,
  diagnostics: readonly Diagnostic[],
): void {
  if (!showWarnings || !surface.hasUI) {
    return;
  }
  const summary = summarizeDiagnostics(resource, diagnostics);
  if (summary === null) {
    return;
  }
  try {
    surface.ui.notify(summary.message, summary.level);
  } catch {
    // A broken notification surface must never break injection or tool results.
    return;
  }
}
