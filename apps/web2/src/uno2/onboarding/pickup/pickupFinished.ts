/**
 * Chats that had finished before the press. Nobody takes them over, and from
 * then on they don't ask for a look either: they are marked read, stay where
 * they were, and ask again when somebody writes there. Pure, tested in
 * pickupFinished.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupFinished
 */
import { isYourTurn } from "../../../components/Sidebar.yourTurn";
import type { SidebarThreadSummary } from "../../../types";
import { chatKey, type PickupPlan } from "./pickupPlan";

export function finishedBefore(
  threads: readonly SidebarThreadSummary[],
  plan: PickupPlan,
  now: string,
): readonly SidebarThreadSummary[] {
  // Those the person keeps for themselves are open as well.
  const live = new Set(plan.bots.flatMap((bot) => bot.chats.map((chat) => chat.key)));
  return threads.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.handler?.kind !== "bot" &&
      !live.has(chatKey(thread.environmentId, thread.id)) &&
      isYourTurn(thread, now),
  );
}
