/**
 * Whether a chat is open work a bot could take: the one rule both for the line
 * in the sidebar that offers it and for the screen that takes it. They know a
 * chat from different places, so each says its facts and the rule is here.
 *
 * Alive: work goes on, it waits for the person, or it broke off in the last
 * days. One that works in passes goes on between them too. Pure, tested in pickupPlan.test.ts and pickupOffer.test.ts.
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
  /** Comes back to its work every few hours, or a schedule writes there: its computer says so. */
  readonly passes?: boolean | undefined;
  /** A step or two and no more: begun by the person and left for a day, or by somebody else. */
  readonly barely?: "theirs" | "others" | undefined;
  /** Waits for the person to approve a plan: only they can, in the chat. */
  readonly plan: boolean;
  readonly ageMs: number;
  /** Why it stands still, as far as it is known here. */
  readonly standstill: () => ChatStandstill;
}

export type ChatLife =
  /** `between`: no step runs now, it works in passes. */
  | { readonly reason: Exclude<LiveReason, "asks" | "stopped">; readonly between?: true }
  /** `barely`: it never became work, so it is shown apart, and only the person's own tick hands it over. */
  | {
      readonly reason: "stopped";
      readonly stopped: NonNullable<ChatStandstill["stopped"]>;
      readonly barely?: true;
    }
  | { readonly reason: "asks"; readonly question: string; readonly barely?: true };

/** Null: finished, or not to be touched. "plan": waits for the person's Implement. */
export function chatLife(chat: ChatFacts): ChatLife | "plan" | null {
  if (chat.taken) return null;
  const within = (days: number) => chat.ageMs <= days * DAY_MS;
  if (chat.waits) return within(WAITING_DAYS) ? { reason: chat.waits } : null;
  // Nothing is heard of a step for days: it went down with its agent, or never began.
  if (chat.working && within(STANDSTILL_DAYS)) return { reason: "working" };
  if (chat.plan) return within(WAITING_DAYS) ? "plan" : null;
  const between = chat.passes ? ({ reason: "working", between: true } as const) : null;
  if (!within(STANDSTILL_DAYS)) return between;
  const { stopped, asks, offer } = chat.standstill();
  if (stopped) return { reason: "stopped", stopped, ...(chat.barely ? { barely: true } : {}) };
  // A server it left running is no work any more the day after.
  if (!asks && chat.behind && within(OFFER_DAYS)) return { reason: "working" };
  if (!asks || (offer === true && !within(OFFER_DAYS))) return between;
  // "Hi", and it asked what to do. What a schedule's chat asks is meant for the person.
  return { reason: "asks", question: asks, ...(chat.barely === "theirs" ? { barely: true } : {}) };
}
