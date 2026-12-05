import {
  INSTRUCTION_BLOCK_HEADER,
  INSTRUCTION_HASH_LABEL,
  INSTRUCTION_SCOPE_LABEL,
} from "./inject.js";
import {
  CONTENT_SHA256_PATTERN,
  type InstructionState,
  instructionDirectReadSourceIds,
  instructionSourceId,
} from "./state.js";

/** The message shape that visibility inspection needs; Pi messages satisfy it. */
export interface ContextMessageLike {
  readonly role: string;
  readonly toolName?: string | undefined;
  readonly toolCallId?: string | undefined;
  readonly content?: unknown;
}

/**
 * Collects the instruction sources whose content the model can currently see:
 * instruction blocks appended to visible read results, plus direct instruction
 * reads whose tool results are still in context.
 *
 * A block only counts for the snapshot the branch currently knows. A block for
 * the same path but different content belongs to a stale or other-generation
 * snapshot, so it must not suppress the source the next read has to add.
 */
export function visibleInstructionSourceIds(
  messages: readonly ContextMessageLike[],
  state: InstructionState,
): Set<string> {
  const visible = new Set<string>();
  const toolCallIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== "toolResult" || message.toolName !== "read") {
      continue;
    }
    if (typeof message.toolCallId === "string") {
      toolCallIds.add(message.toolCallId);
    }
    for (const text of textBlocks(message.content)) {
      const block = parseInstructionBlock(text);
      if (block === null) {
        continue;
      }
      if (state.known.get(block.sourceId)?.contentSha256 !== block.contentSha256) {
        continue;
      }
      visible.add(block.sourceId);
    }
  }
  for (const sourceId of instructionDirectReadSourceIds(state, toolCallIds)) {
    visible.add(sourceId);
  }
  return visible;
}

function textBlocks(content: unknown): string[] {
  if (!Array.isArray(content)) {
    return [];
  }
  const texts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const candidate = block as { type?: unknown; text?: unknown };
    if (candidate.type === "text" && typeof candidate.text === "string") {
      texts.push(candidate.text);
    }
  }
  return texts;
}

/**
 * Recognizes one appended instruction block. The three header lines are the
 * extension-owned metadata that makes a source recognizable after a resume or
 * a pruned-then-restored context.
 */
function parseInstructionBlock(text: string): { sourceId: string; contentSha256: string } | null {
  const lines = text.split("\n");
  const header = lines[0];
  const scope = lines[1];
  const hash = lines[2];
  if (
    header === undefined ||
    scope === undefined ||
    hash === undefined ||
    !header.startsWith(INSTRUCTION_BLOCK_HEADER) ||
    !scope.startsWith(INSTRUCTION_SCOPE_LABEL) ||
    !hash.startsWith(INSTRUCTION_HASH_LABEL)
  ) {
    return null;
  }
  const sourcePath = header.slice(INSTRUCTION_BLOCK_HEADER.length).trim();
  const contentSha256 = hash.slice(INSTRUCTION_HASH_LABEL.length).trim();
  if (sourcePath.length === 0 || !CONTENT_SHA256_PATTERN.test(contentSha256)) {
    return null;
  }
  return { sourceId: instructionSourceId(sourcePath), contentSha256 };
}
