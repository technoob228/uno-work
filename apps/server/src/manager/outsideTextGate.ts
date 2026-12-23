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

import { namesAnotherComputer } from "../unoWork/policy.ts";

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

/**
 * Calls that hand a conversation's words to work Uno Work can't mark: a chat
 * on another computer, a schedule or an automation the assistant runs in a
 * conversation of its own, the standing tasks of its profile, a reminder to a
 * chat named by id. Chats started or written to here take the mark along
 * instead (`carryLetters`, `mcp.ts`).
 */
function handsLettersOn(tool: string, raw: unknown): boolean {
  const args = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  switch (tool) {
    case "create_thread":
      return namesAnotherComputer(args["computerId"]);
    case "schedule_create":
    case "automation_create":
      return true;
    case "automation_update":
      return args["instruction"] !== undefined;
    case "assistant_profile_set":
      return (
        args["firstTask"] !== undefined ||
        args["duties"] !== undefined ||
        args["routine"] !== undefined
      );
    case "create_reminder":
      return args["chatId"] !== undefined;
    default:
      return false;
  }
}

/**
 * Why `tool` doesn't run from a conversation whose agent read someone's letter
 * (`OutsideThreads.hasLetters`), or null. These tools have no question of their
 * own, so such a call is refused; the refusal names the `uno-work` tools that
 * ask. `unknownCaller`: the call names no conversation, and some chat here
 * holds the mark.
 */
export function letterRefusal(tool: string, args: unknown, unknownCaller: boolean): string | null {
  if (!handsLettersOn(tool, args)) return null;
  const why = unknownCaller
    ? "a chat on this computer read a letter someone sent, and this call doesn't say which conversation it comes from"
    : "this conversation read a letter someone sent";
  return (
    `Not done: ${why}, so ${tool} doesn't run from it. ` +
    "To start a chat on another computer or set up an automation use uno-work's chat_create or automation_create: the owner is asked first. " +
    "For anything else tell the owner what you wanted to do. Don't retry or work around it."
  );
}
