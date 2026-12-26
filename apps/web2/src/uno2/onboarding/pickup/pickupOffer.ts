/**
 * For a person who has bots and runs chats by hand as before: one quiet line
 * in the sidebar that opens the pickup. It goes by the rule of the screen
 * (chatLife.ts) and says only what is certain from the list: where the line
 * stands, the screen has something to hand over. A chat that merely ended with
 * a question the list doesn't know of; the screen finds it all the same.
 *
 * After a press, or when the screen had nothing to hand over, the line is gone
 * until there is new work by hand. After a "no" it also rests for a week.
 *
 * @module uno2/onboarding/pickup/pickupOffer
 */
import { isAssistantProjectId } from "@t3tools/contracts";
import { chatStandstill } from "@t3tools/shared/chatStandstill";

import { threadActivityAt } from "../../../components/computer/home/homeModel";
import { isAgentStartedChat } from "../../../components/Sidebar.owner";
import type { SidebarThreadSummary } from "../../../types";
import { ownStorage } from "../../ownStorage";
import { chatLife } from "./chatLife";

const KEY = "uno2.pickup.offer.v2";
/** Before 0.0.253: "1", put away for good. */
const OLD_KEY = "uno2.pickup.offer.v1";
/** What the person has only just begun is in their hands: nothing to offer yet. */
const YOUNG_MS = 60 * 60_000;
const REST_MS = 7 * 24 * 60 * 60_000;

/** The last time the line was put away; work since then is new. */
export interface OfferAway {
  readonly at: number;
  /** Not before this, whatever comes up. */
  readonly until: number;
}

const time = (iso: string | null | undefined): number => Date.parse(iso ?? "") || 0;

/** What a computer says of its chats over days (`/api/manager/onboarding/rhythm`), by id. */
export interface ChatRhythms {
  readonly passes: ReadonlySet<string>;
  readonly barely: ReadonlySet<string>;
}

function isOpenWork(
  chat: SidebarThreadSummary,
  now: number,
  tellsTree: boolean,
  rhythms: ChatRhythms | undefined,
): boolean {
  const { session } = chat;
  const taken =
    chat.archivedAt !== null ||
    chat.agentsClosedAt != null ||
    chat.handler != null ||
    isAssistantProjectId(chat.projectId) ||
    isAgentStartedChat(chat);
  const life = chatLife({
    taken,
    waits: chat.hasPendingApprovals ? "allow" : chat.hasPendingUserInput ? "answer" : null,
    working:
      session?.orchestrationStatus === "running" || session?.orchestrationStatus === "starting",
    plan: chat.hasActionableProposedPlan,
    ageMs: now - threadActivityAt(chat),
    standstill: () =>
      chatStandstill({
        status: session?.orchestrationStatus === "error" ? "error" : "idle",
        lastError: session?.lastError,
        stoppedByPerson: chat.latestTurn?.state === "interrupted",
        last: null,
      }),
    // The screen learns of this only from a computer that says who started whom.
    behind: tellsTree && (chat.backgroundWork?.count ?? 0) > 0 && session?.status !== "closed",
    passes: rhythms?.passes.has(chat.id) === true,
    // Not told yet: one that has stopped may be such a one, so it is no reason for the line.
    barely: tellsTree && rhythms?.barely.has(chat.id) !== false ? "others" : undefined,
  });
  if (life !== null) return life !== "plan" && !("barely" in life);
  return tellsTree && !taken && !chat.hasActionableProposedPlan && (chat.childWork?.working ?? 0) > 0;
}

/** There is something to hand over that the person hasn't been offered yet. */
export function offersPickup(input: {
  readonly chats: ReadonlyArray<SidebarThreadSummary>;
  /** Computers that answer now (`environmentId`): the screen can't take from the others. */
  readonly answering: ReadonlySet<string>;
  /** Those of them that say which chat started which. */
  readonly tellTree?: ReadonlySet<string> | undefined;
  /** What those say of their chats over days, by `environmentId`; one that hasn't answered isn't here. */
  readonly rhythms?: ReadonlyMap<string, ChatRhythms> | undefined;
  readonly away: OfferAway | null;
  readonly now: number;
}): boolean {
  const { chats, answering, away, now } = input;
  if (away && now < away.until) return false;
  return chats.some((chat) => {
    if (!answering.has(chat.environmentId) || now - time(chat.createdAt) < YOUNG_MS) return false;
    // New work is what the person wrote since, in an old chat too. One they never wrote in was
    // begun by a chat on another computer: a bot may lead that one already.
    if (away && time(chat.latestPersonMessageAt) <= away.at) return false;
    return isOpenWork(
      chat,
      now,
      input.tellTree?.has(chat.environmentId) === true,
      input.rhythms?.get(chat.environmentId),
    );
  });
}

const listeners = new Set<() => void>();
let known: { readonly raw: string; readonly away: OfferAway | null } | null = null;

export function readOfferAway(now: number = Date.now()): OfferAway | null {
  try {
    const store = ownStorage();
    if (store?.getItem(OLD_KEY) != null) {
      store.setItem(KEY, JSON.stringify({ at: now, until: now }));
      store.removeItem(OLD_KEY);
    }
    const raw = store?.getItem(KEY) ?? "";
    if (known?.raw !== raw) {
      const { at, until } = raw ? JSON.parse(raw) : {};
      const fine = Number.isFinite(at) && Number.isFinite(until);
      known = { raw, away: fine ? { at, until } : null };
    }
    return known.away;
  } catch {
    return null;
  }
}

/** "no": the person closed the line. Otherwise they have been to the screen. */
export function putPickupOfferAway(why: "no" | "seen" = "seen", now: number = Date.now()): void {
  try {
    const until = Math.max(readOfferAway(now)?.until ?? 0, why === "no" ? now + REST_MS : now);
    ownStorage()?.setItem(KEY, JSON.stringify({ at: now, until }));
  } catch {
    // Said again after a reload, nothing worse.
  }
  for (const tell of listeners) tell();
}

/** This window's and the others'. */
export function watchOfferAway(tell: () => void): () => void {
  listeners.add(tell);
  globalThis.addEventListener?.("storage", tell);
  return () => {
    listeners.delete(tell);
    globalThis.removeEventListener?.("storage", tell);
  };
}
