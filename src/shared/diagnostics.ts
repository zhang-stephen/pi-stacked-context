import type { ConfigLayer, Diagnostic, DiagnosticLevel } from "./types.js";

/**
 * Shared diagnostic code for a resource that exceeded its byte budget. It
 * matches the `budget_exceeded` tool-result status so diagnostics and results
 * name the same condition.
 */
export const BUDGET_EXCEEDED_CODE = "budget_exceeded";

export interface DiagnosticDetails {
  readonly layer?: ConfigLayer | undefined;
  readonly sourcePath?: string | undefined;
  readonly field?: string | undefined;
}

export function createDiagnostic(
  level: DiagnosticLevel,
  code: string,
  message: string,
  details?: DiagnosticDetails,
): Diagnostic {
  const diagnostic: Diagnostic = { level, code, message };
  if (details?.layer !== undefined) {
    diagnostic.layer = details.layer;
  }
  if (details?.sourcePath !== undefined) {
    diagnostic.sourcePath = details.sourcePath;
  }
  if (details?.field !== undefined) {
    diagnostic.field = details.field;
  }
  return diagnostic;
}

/** Native error code such as `EACCES`, when the thrown value carries one. */
export function nativeErrorCode(error: unknown): string | null {
  if (error instanceof Error && "code" in error) {
    const code: unknown = (error as { code?: unknown }).code;
    return typeof code === "string" ? code : null;
  }
  return null;
}
