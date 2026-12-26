/**
 * Whether a chat is open work a bot could take: the one rule both for the line
 * in the sidebar that offers it and for the screen that takes it. They know a
 * chat from different places, so each says its facts and the rule is here.
 *
 * Alive: work goes on, it waits for the person, or it broke off in the last
 * days. Pure, tested in pickupPlan.test.ts and pickupOffer.test.ts.
 *
 * @module uno2/onboarding/pickup/chatLife
 */
import type { ChatStandstill } from "@t3tools/shared/chatStandstill";

const DAY_MS = 86_400_000;
/** A request older than this is forgotten, not waiting. */
export const WAITING_DAYS = 14;
/** Broke off or ended with a question this recently: the person still means it. */
export const STANDSTILL_DAYS = 3;
/** "Want me to…?" is worth an answer for a day. */
export const OFFER_DAYS = 1;

/**
 * allow = asks to run something; answer = asks and shows the choices;
 * asks = its last words are a question; stopped = broke off; working.
 */
export type LiveReason = "allow" | "answer" | "asks" | "stopped" | "working";

export interface ChatFacts {
  /** Archived, kept from agents, an assistant's own, or somebody already looks after it. */
  readonly taken: boolean;
  readonly waits: "allow" | "answer" | null;
  readonly working: boolean;
  /** Its turn is over, but what it started still runs. */
  readonly behind?: boolean | undefined;
  /** Waits for the person to approve a plan: only they can, in the chat. */
  readonly plan: boolean;
  readonly ageMs: number;
  /** Why it stands still, as far as it is known here. */
  readonly standstill: () => ChatStandstill;
}

export type ChatLife =
  | { readonly reason: Exclude<LiveReason, "asks" | "stopped"> }
  | { readonly reason: "stopped"; readonly stopped: NonNullable<ChatStandstill["stopped"]> }
  | { readonly reason: "asks"; readonly question: string };

/** Null: finished, or not to be touched. "plan": waits for the person's Implement. */
export function chatLife(chat: ChatFacts): ChatLife | "plan" | null {
  if (chat.taken) return null;
  const within = (days: number) => chat.ageMs <= days * DAY_MS;
  if (chat.waits) return within(WAITING_DAYS) ? { reason: chat.waits } : null;
  if (chat.working) return { reason: "working" };
  if (chat.plan) return within(WAITING_DAYS) ? "plan" : null;
  if (!within(STANDSTILL_DAYS)) return null;
  const { stopped, asks, offer } = chat.standstill();
  if (stopped) return { reason: "stopped", stopped };
  // A server it left running is no work any more the day after.
  if (!asks && chat.behind && within(OFFER_DAYS)) return { reason: "working" };
  if (!asks || (offer === true && !within(OFFER_DAYS))) return null;
  return { reason: "asks", question: asks };
}
