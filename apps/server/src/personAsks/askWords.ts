/**
 * What an agent is told about a request that waits: where the person can see
 * it, from what the console says — never "in your Inbox" when that Inbox is
 * on a computer the person isn't at.
 *
 * @module personAsks/askWords
 */
import type { AskReach } from "./askCourier.ts";

/** Telegram already shows the request (or counts it in its summary line). */
export function telegramHasIt(reach: AskReach | null): boolean {
  return (
    reach !== null &&
    (reach.telegram === "sent" || reach.telegram === "digest" || reach.telegram === "own_bot")
  );
}

export interface ApprovalPlace {
  /** Filed with the console; null — it lives on this computer only. */
  readonly reach: AskReach | null;
  /** The other computer this chat was started from (where the person sits). */
  readonly startedFrom: string | null;
  /** This computer's own message to their Telegram or Slack went out. */
  readonly messaged: boolean;
  /** Allow / Decline work only in Uno Work itself (the app does the step). */
  readonly onlyInApp: boolean;
}

const oneLine = (name: string): string => name.replace(/\s+/g, " ").trim().slice(0, 80);

function consoleLink(reach: AskReach): string {
  return reach.consoleUrl === null ? "the Uno console" : `the Uno console (${reach.consoleUrl})`;
}

/**
 * Where the person can answer, for the model to repeat. Null: nothing to add
 * to the usual words — asked on this computer, where the person is.
 */
export function whereToAnswer(place: ApprovalPlace): string | null {
  const { reach, startedFrom } = place;
  if (reach === null) {
    if (startedFrom === null) return null;
    return place.messaged
      ? `They got it in their messenger. In Uno Work it is only in this chat, on this chat's own computer, not on "${oneLine(startedFrom)}" where they started the work: don't say it is in their Inbox.`
      : `It is only in this chat, on this chat's own computer, not on "${oneLine(startedFrom)}" where they started the work, so they may not see it: say so and ask them to open this chat. Don't say it is in their Inbox.`;
  }
  if (place.onlyInApp) {
    return `It can be answered only in this chat in Uno Work; ${consoleLink(reach)}${telegramHasIt(reach) ? " and their Telegram have" : " has"} the link to it. Say exactly that.`;
  }
  const elsewhere = `${consoleLink(reach)} or in Uno Work on any of their devices`;
  switch (reach.telegram) {
    case "sent":
      return `They have it in Telegram with Allow and Decline; it can also be answered in ${elsewhere}. Say exactly that.`;
    case "own_bot":
      return `They have it in their Telegram bot with Allow and Decline; it can also be answered in ${elsewhere}. Say exactly that.`;
    case "digest":
      return `Telegram got many requests this hour, so this one is only counted in a summary there: it can be answered in ${elsewhere}. Give them the link.`;
    case "not_linked":
      return `Telegram isn't linked, so nothing was sent there: it can be answered in ${elsewhere}. Give them the link.`;
    case "failed":
      return `It did not reach Telegram: it can be answered in ${elsewhere}. Give them the link.`;
  }
}
