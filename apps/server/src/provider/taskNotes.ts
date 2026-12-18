/**
 * A chat's task notes: one file per chat in Uno Work's own data (never in
 * the project folder — parallel chats of a project would overwrite each
 * other, and the folder travels with project sync). The agent keeps it
 * (the goal, the person's requirements word for word, decisions, done, left)
 * and reads it after its context was squeezed; Work hands it to a fresh
 * session (`orchestration/contextCarry.ts`).
 *
 * The instructions ride in the session's system prompt (Antigravity:
 * `_meta.antigravity.systemPrompt.append` on `session/new`), which agy keeps
 * through `/compact` and `session/load` (checked live against agy 1.6.0,
 * 17.12.2026); a first-prompt brief goes into its compaction summary.
 *
 * @module provider/taskNotes
 */
import { readFile, realpath } from "node:fs/promises";
import * as path from "node:path";

import type * as EffectAcpSchema from "effect-acp/schema";

/** The chat's task notes file. */
export function taskNotePath(stateDir: string, threadId: string): string {
  return path.join(stateDir, "task-notes", `${threadId}.md`);
}

/** At most this much of the notes goes into a prompt. */
const TASK_NOTES_MAX_CHARS = 24_000;

/** The notes as they are now; null when the agent hasn't written any. */
export async function readTaskNotes(notePath: string): Promise<string | null> {
  const text = await readFile(notePath, "utf8").catch(() => null);
  if (text === null || text.trim().length === 0) return null;
  return text.length > TASK_NOTES_MAX_CHARS
    ? `${text.slice(0, TASK_NOTES_MAX_CHARS)}\n…(the rest of the notes is in the file)`
    : text.trim();
}

/** The system-prompt part: the notes and how to keep the context lean. */
export function taskNotesBrief(notePath: string): string {
  return [
    "Task notes and working memory:",
    `- Keep this chat's task notes in ${notePath} (create it on the first real task; the folder exists). Write: the goal; the person's requirements and constraints word for word; decisions made and why; what is done; what is left. Update it whenever one of these changes, and before a long run of work.`,
    "- Your context may be compacted in the middle of a long task. If earlier details seem missing, or you are not sure what was agreed, read the task notes before going on, and follow the person's requirements from there.",
    "- Keep your context lean: hand wide reading and searching (many files, logs, long outputs) to subagents and take back their conclusions; don't re-read a file you already read unless it changed; ask tools for the part you need.",
  ].join("\n");
}

/**
 * The agent asks to read or edit nothing but this chat's task notes: Work
 * answers yes in any permission mode (a card about Work's own file would be
 * noise for the person). Paths come from `locations` and the tool's input.
 */
export function permissionTouchesOnlyTaskNotes(
  request: EffectAcpSchema.RequestPermissionRequest,
  notePaths: ReadonlySet<string>,
): boolean {
  const toolCall = request.toolCall;
  const kind = toolCall.kind ?? undefined;
  if (kind !== "read" && kind !== "edit") return false;
  const targets = (toolCall.locations ?? []).map((location) => location.path);
  const rawInput = toolCall.rawInput;
  if (typeof rawInput === "object" && rawInput !== null && !Array.isArray(rawInput)) {
    for (const [key, value] of Object.entries(rawInput as Record<string, unknown>)) {
      if (typeof value === "string" && /path|file/i.test(key)) targets.push(value);
    }
  }
  return targets.length > 0 && targets.every((target) => notePaths.has(path.normalize(target)));
}

/** The note's path as written and as the OS resolves it (`/tmp` → `/private/tmp` on a Mac). */
export async function taskNotePathVariants(notePath: string): Promise<ReadonlySet<string>> {
  const directory = path.dirname(notePath);
  const resolved = await realpath(directory).catch(() => directory);
  return new Set([path.normalize(notePath), path.join(resolved, path.basename(notePath))]);
}
