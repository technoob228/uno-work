/**
 * For a person who has bots and runs chats by hand as before: one quiet line
 * in the sidebar that opens the pickup. It is said once: a press or a "no"
 * puts it away for good, and so does a chat that a bot leads already.
 *
 * @module uno2/onboarding/pickup/pickupOffer
 */
import { isAssistantProjectId } from "@t3tools/contracts";

import { isLedByBot } from "../../../agentTasks.logic";
import { threadActivityAt } from "../../../components/computer/home/homeModel";
import { resolveSidebarThreadStatus } from "../../../components/Sidebar.logic";
import { isAgentStartedChat } from "../../../components/Sidebar.owner";
import type { SidebarThreadSummary } from "../../../types";
import { ownStorage } from "../../ownStorage";

const KEY = "uno2.pickup.offer.v1";
const DAY_MS = 24 * 60 * 60_000;
const WAITING_DAYS = 14;
const STANDSTILL_DAYS = 3;

/** Something a bot could take over: it goes on, waits for the person, or broke off lately. */
function isLive(chat: SidebarThreadSummary, now: number): boolean {
  if (chat.archivedAt !== null || isAssistantProjectId(chat.projectId)) return false;
  if (isAgentStartedChat(chat)) return false;
  const days = (now - threadActivityAt(chat)) / DAY_MS;
  switch (resolveSidebarThreadStatus(chat)) {
    case "approval":
    case "input":
    case "working":
      return days <= WAITING_DAYS;
    case "failed":
    case "stopped":
      return days <= STANDSTILL_DAYS;
    default:
      return false;
  }
}

/** The line makes sense: nothing was handed over yet, and there is something to hand over. */
export function chatsForBots(chats: ReadonlyArray<SidebarThreadSummary>, now: number): boolean {
  return !chats.some((chat) => isLedByBot(chat)) && chats.some((chat) => isLive(chat, now));
}

export function isPickupOffered(): boolean {
  try {
    return (ownStorage()?.getItem(KEY) ?? null) === null;
  } catch {
    return false;
  }
}

export function putPickupOfferAway(): void {
  try {
    ownStorage()?.setItem(KEY, "1");
  } catch {
    // Said again after a reload, nothing worse.
  }
}
