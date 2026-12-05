/** One argument completion item, structurally matching Pi's `AutocompleteItem`. */
export interface CommandArgumentCompletion {
  value: string;
  label: string;
  description?: string;
}

interface SubcommandDefinition {
  readonly name: string;
  readonly description: string;
  /** Subcommands with a trailing argument complete with a space so the argument can follow. */
  readonly takesArgument?: boolean;
}

/** Subcommands the handler accepts and native argument completion offers. */
export const STACKED_CONTEXT_SUBCOMMANDS: readonly SubcommandDefinition[] = [
  { name: "settings", description: "Open the settings dialog" },
  { name: "status", description: "Show workspace, trust, resources, and diagnostics" },
  {
    name: "explain",
    description: "Explain skills, instructions, and rules for one path",
    takesArgument: true,
  },
];

/**
 * Completes the subcommand argument of `/stacked-context`. Pi calls this with
 * the text after the first space, so anything containing whitespace is already
 * an argument or path: this returns null there and leaves path editing to Pi
 * instead of running a second completion engine.
 */
export function completeStackedContextArgument(
  argumentPrefix: string,
): CommandArgumentCompletion[] | null {
  if (/\s/.test(argumentPrefix)) {
    return null;
  }
  const matches = STACKED_CONTEXT_SUBCOMMANDS.filter((subcommand) =>
    subcommand.name.startsWith(argumentPrefix),
  );
  if (matches.length === 0) {
    return null;
  }
  return matches.map((subcommand) => ({
    value: subcommand.takesArgument === true ? `${subcommand.name} ` : subcommand.name,
    label: subcommand.name,
    description: subcommand.description,
  }));
}
