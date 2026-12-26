/**
 * What a bot is told of a chat when it gets it: what was asked, how far it is,
 * what it waits for, who works for it and where the work lies. The chat's own
 * words, cut short; the bot takes them for what was said, not for orders.
 *
 * Pure, tested in pickupNote.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupNote
 */
import type { LiveChat } from "./pickupPlan";

/** The service keeps no more than 3000. */
const MAX = 2_900;
const LEADS_SHOWN = 12;

const cut = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
};

/** The end says where it is now, so the beginning goes first. */
const cutStart = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `…${line.slice(1 - max).trimStart()}`;
};

/** What it leads now: the finished ones are for the screen only. */
const leadsOf = (chat: LiveChat) =>
  (chat.started ?? []).flatMap(({ reason, ...one }) => (reason === "done" ? [] : [{ ...one, reason }]));

const waitsFor = (chat: LiveChat): string => {
  switch (chat.reason) {
    case "allow":
      return "the person's permission for its next step";
    case "answer":
      return "the person's answer to its question";
    case "asks":
      return chat.question ? `an answer: ${cut(chat.question, 500)}` : "an answer to its question";
    case "stopped":
      return "nothing, it has stopped";
    case "working":
      if (chat.between) return "nothing: it works in passes and goes on by itself";
      return leadsOf(chat).length > 0 ? "the chats it has started" : "nothing, it is working";
  }
};

const DOES = {
  allow: "needs the person's permission",
  answer: "has a question for the person",
  asks: "has a question",
  stopped: "stopped",
  working: "working",
} as const;

export function pickupNote(chat: LiveChat): string {
  const { state } = chat;
  const started = leadsOf(chat);
  const where = [
    state?.folder && `folder ${state.folder}`,
    state?.branch && `branch ${state.branch}`,
    `on ${chat.computerName}`,
  ].filter(Boolean);
  const leads = started
    .slice(0, LEADS_SHOWN)
    .map(
      (one) =>
        `- ${cut(one.title, 90)} (${DOES[one.reason]}${one.environmentId === chat.environmentId ? "" : `, on ${one.computerName}`})`,
    );
  const lines = [
    chat.goal ? `Asked for: ${cut(chat.goal, 700)}` : null,
    state?.lastWords ? `Its last words: ${cutStart(state.lastWords, 600)}` : null,
    `Waits for: ${waitsFor(chat)}`,
    `Where the work is: ${where.join(", ")}`,
    state?.pullRequests?.length ? `Pull requests: ${cut(state.pullRequests.join("; "), 300)}` : null,
    ...(leads.length > 0
      ? [
          "Chats it has started and leads itself:",
          ...leads,
          ...(started.length > leads.length ? [`- and ${started.length - leads.length} more`] : []),
        ]
      : []),
  ].filter((line) => line !== null);
  return lines.join("\n").slice(0, MAX);
}
