/**
 * The assistant's own tools (`uno-manager`) in a conversation that holds text
 * from outside (`automations/outsideThreads.ts`): a group member the owner let
 * in, a site form, a webhook, a colleague.
 *
 * Such a conversation asks its owner before it acts. These tools have no
 * question of their own, so there they are off, except a few that only list
 * the assistant's routines or ask the person; the refusal names the `uno-work`
 * tool that does ask.
 *
 * The conversation comes from the call's header, which the engine's config
 * sets, not the model; an assistant has no terminal there
 * (`HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS`). The owner's "Trust this chat"
 * lifts the mark, and the refusal with it.
 *
 * Pure: `mcp.ts` calls it on every tool call.
 *
 * @module manager/outsideTextGate
 */

/** Runs anyway. A tool that is not here is refused: a new one starts closed. */
export const OUTSIDE_TEXT_FREE_MANAGER_TOOLS: ReadonlySet<string> = new Set([
  "schedule_list",
  "automation_list",
  "ask_user",
]);

/** Why `tool` doesn't run from such a conversation (for the model), or null. */
export function outsideTextRefusal(tool: string): string | null {
  if (OUTSIDE_TEXT_FREE_MANAGER_TOOLS.has(tool)) return null;
  return (
    `Not done: this conversation holds text from people outside Uno, so ${tool} doesn't run from it. ` +
    "To start, continue or look into a chat use uno-work's chat_create, chat_message or chat_status: the owner is asked first. " +
    "For anything else say that the owner can ask you in their own chat with you. Don't retry or work around it."
  );
}
