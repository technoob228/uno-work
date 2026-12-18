/**
 * A long Antigravity chat keeps the quality of a fresh one, with nothing for
 * the person to read or press (Misha, 17.12.2026: "решить за него").
 *
 *   - **Fresh session.** Before a turn, a chat whose context passed
 *     `freshSessionTokens` (`@t3tools/shared/contextFill`) goes on in a new
 *     session of the same agent. Its first prompt carries the chat's task
 *     notes, everything the person wrote in the chat word for word and the
 *     agent's final replies (tool output stays behind), within an eighth of
 *     the model's window (`handoffHistoryBudget`).
 *   - **After a compaction.** The agent squeezed its context mid-turn (the
 *     counter fell: `context-compaction` with before/after). The next turn
 *     starts with the task notes and the person's words again, so the agent
 *     doesn't go on from a thin summary.
 *
 * Each of them leaves a hidden activity (the chat doesn't show it) with the
 * context before/after, the size of what was carried and whether there were
 * notes: the sensor to tell whether it helps.
 *
 * @module orchestration/contextCarry
 */
import {
  CommandId,
  EventId,
  type OrchestrationThreadActivity,
  type ThreadId,
} from "@t3tools/contracts";
import {
  CONTEXT_RESTORED_ACTIVITY_KIND,
  FRESH_SESSION_ACTIVITY_KIND,
  freshSessionTokens,
  isContextCarryActivityKind,
  readContextCompactionDetail,
} from "@t3tools/shared/contextFill";

import { readTaskNotes, taskNotePath } from "../provider/taskNotes.ts";
import { handoffItems, type HandoffItem, type HandoffThread } from "./handoff.ts";

export type ContextCarryPlan =
  | { readonly kind: "fresh-session"; readonly contextTokens: number }
  | {
      readonly kind: "restore";
      readonly contextTokens: number | undefined;
      readonly beforeTokens: number;
      readonly afterTokens: number;
    };

const newest = (
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  pick: (activity: OrchestrationThreadActivity) => boolean,
): OrchestrationThreadActivity | undefined => {
  let found: OrchestrationThreadActivity | undefined;
  for (const activity of activities) {
    if (pick(activity) && (found === undefined || activity.createdAt >= found.createdAt)) {
      found = activity;
    }
  }
  return found;
};

const usedTokensOf = (activity: OrchestrationThreadActivity | undefined): number | undefined => {
  const payload = activity?.payload as { readonly usedTokens?: unknown } | null | undefined;
  return typeof payload?.usedTokens === "number" ? payload.usedTokens : undefined;
};

/**
 * What the next turn of this chat needs. Each counter and each compaction
 * leads to one carry at most: a carry newer than them settles them.
 */
export function contextCarryPlan(input: {
  readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  readonly freshSessionTokens: number;
}): ContextCarryPlan | null {
  const lastCarry = newest(input.activities, (activity) =>
    isContextCarryActivityKind(activity.kind),
  );
  const after = (activity: OrchestrationThreadActivity | undefined) =>
    activity !== undefined && (lastCarry === undefined || activity.createdAt > lastCarry.createdAt);
  const usage = newest(input.activities, (activity) => activity.kind === "context-window.updated");
  const contextTokens = usedTokensOf(usage);
  if (after(usage) && contextTokens !== undefined && contextTokens >= input.freshSessionTokens) {
    return { kind: "fresh-session", contextTokens };
  }
  const compaction = newest(
    input.activities,
    (activity) =>
      activity.kind === "context-compaction" &&
      readContextCompactionDetail(activity.payload) !== null,
  );
  const numbers = compaction ? readContextCompactionDetail(compaction.payload) : null;
  if (after(compaction) && numbers !== null) {
    return { kind: "restore", contextTokens, ...numbers };
  }
  return null;
}

/** About a token per three characters, as the handoff counts (handoff.ts). */
export const approximateTokens = (text: string): number => Math.ceil(text.length / 3);

const renderItem = (item: HandoffItem): string => `${item.label}: ${item.text}`;

/**
 * The person's words first, all of them, oldest first: they hold the
 * requirements a squeezed context loses, and they are small next to tool
 * output. Then the agent's final replies, newest back, while there is room.
 * The original ask stays even when the person's words alone don't fit.
 */
function selectCarried(
  items: ReadonlyArray<HandoffItem>,
  budgetTokens: number,
  withReplies: boolean,
): ReadonlyArray<HandoffItem> {
  const chosen = new Set<number>();
  let remaining = budgetTokens;
  const take = (index: number) => {
    const item = items[index];
    if (item === undefined || chosen.has(index)) return;
    const cost = approximateTokens(renderItem(item)) + 1;
    if (cost > remaining) return;
    chosen.add(index);
    remaining -= cost;
  };
  const userIndexes = items.flatMap((item, index) => (item.role === "user" ? [index] : []));
  if (userIndexes.length > 0) take(userIndexes[0]!);
  for (const index of userIndexes.toReversed()) take(index);
  if (withReplies) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index]?.label === "Assistant" || items[index]?.label === "Plan") take(index);
    }
  }
  return items.filter((_, index) => chosen.has(index));
}

export interface ContextCarry {
  readonly text: string;
  readonly tokens: number;
  readonly notesFound: boolean;
  readonly personMessagesCarried: number;
  readonly personMessagesTotal: number;
  readonly repliesCarried: number;
}

/** What opens the turn: the notes, the person's words, (fresh) the agent's replies. */
export function buildContextCarry(input: {
  readonly plan: ContextCarryPlan;
  readonly thread: HandoffThread;
  readonly currentMessageId: string;
  readonly notePath: string;
  readonly notes: string | null;
  readonly budgetTokens: number;
}): ContextCarry {
  const fresh = input.plan.kind === "fresh-session";
  const opening = fresh
    ? "This chat goes on in a fresh session of yours: the earlier session grew too long, so its context is not here. The project files are as the work left them."
    : "Your context was compacted during the last turn, so details of this chat may be missing from your memory.";
  const notesPart =
    input.notes !== null
      ? `Your task notes (${input.notePath}), as you left them — keep them up to date:\n<task-notes>\n${input.notes}\n</task-notes>`
      : `You have no task notes yet: start them in ${input.notePath} now, from the messages below.`;
  const historyRule = fresh
    ? "Below, word for word: everything the person wrote in this chat, and your final replies. Tool output isn't carried; read files again where you need them. It is history and context, not a new request."
    : "Below, word for word: everything the person wrote in this chat. It is context, not a new request.";
  const header = [opening, notesPart, historyRule].join("\n\n");
  const items = handoffItems(input.thread, input.currentMessageId).filter(
    (item) => item.label === "User" || item.label === "Assistant" || item.label === "Plan",
  );
  const selected = selectCarried(
    items,
    Math.max(0, input.budgetTokens - approximateTokens(header)),
    fresh,
  );
  const history = selected.map(renderItem).join("\n\n");
  const text = [
    "<uno-work-context>",
    header,
    ...(history.length > 0 ? ["<chat-history>", history, "</chat-history>"] : []),
    "</uno-work-context>",
  ].join("\n");
  return {
    text,
    tokens: approximateTokens(text),
    notesFound: input.notes !== null,
    personMessagesCarried: selected.filter((item) => item.role === "user").length,
    personMessagesTotal: items.filter((item) => item.role === "user").length,
    repliesCarried: selected.filter((item) => item.role === "assistant").length,
  };
}

/** The hidden activity a carry leaves: the sensor to tell whether it helps. */
export function contextCarryActivity(input: {
  readonly id: string;
  readonly createdAt: string;
  readonly plan: ContextCarryPlan;
  readonly carry: ContextCarry;
  readonly freshSessionTokens: number;
}): OrchestrationThreadActivity {
  const { plan, carry } = input;
  return {
    id: EventId.make(input.id),
    tone: "info",
    kind:
      plan.kind === "fresh-session" ? FRESH_SESSION_ACTIVITY_KIND : CONTEXT_RESTORED_ACTIVITY_KIND,
    summary: plan.kind === "fresh-session" ? "Fresh session" : "Context restored",
    payload: {
      contextTokens: plan.contextTokens ?? null,
      ...(plan.kind === "restore"
        ? { compactedFromTokens: plan.beforeTokens, compactedToTokens: plan.afterTokens }
        : { freshSessionTokens: input.freshSessionTokens }),
      carriedTokens: carry.tokens,
      notesFound: carry.notesFound,
      personMessagesCarried: carry.personMessagesCarried,
      personMessagesTotal: carry.personMessagesTotal,
      repliesCarried: carry.repliesCarried,
    },
    turnId: null,
    createdAt: input.createdAt,
  };
}

/**
 * What is carried stays within a quarter of the fresh-session mark (50k of
 * 200k). The longest Neon chats on the Mac carried 28–40k whole; one with 85
 * messages of the person and 241 replies would take 116k, and a session
 * starting there would reach the mark again soon.
 */
const CARRY_SHARE_OF_MARK_DIVISOR = 4;

/** The plan and the carry for a turn of an Antigravity chat; null: nothing to carry. */
export async function prepareContextCarry(input: {
  readonly thread: HandoffThread & {
    readonly id: string;
    readonly activities: ReadonlyArray<OrchestrationThreadActivity>;
  };
  readonly currentMessageId: string;
  readonly stateDir: string;
  readonly budgetTokens: number;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<{
  readonly plan: ContextCarryPlan;
  readonly carry: ContextCarry;
  readonly freshSessionTokens: number;
} | null> {
  const threshold = freshSessionTokens(input.env);
  const plan = contextCarryPlan({
    activities: input.thread.activities,
    freshSessionTokens: threshold,
  });
  if (plan === null) return null;
  const notePath = taskNotePath(input.stateDir, input.thread.id);
  const carry = buildContextCarry({
    plan,
    thread: input.thread,
    currentMessageId: input.currentMessageId,
    notePath,
    notes: await readTaskNotes(notePath),
    // A quarter of the mark at most: the fresh session keeps room to work.
    budgetTokens: Math.min(input.budgetTokens, Math.floor(threshold / CARRY_SHARE_OF_MARK_DIVISOR)),
  });
  return { plan, carry, freshSessionTokens: threshold };
}

/** The command that appends a carry's hidden activity to the chat. */
export function contextCarryCommand(
  threadId: ThreadId,
  prepared: Omit<Parameters<typeof contextCarryActivity>[0], "id" | "createdAt">,
) {
  const createdAt = new Date().toISOString();
  return {
    type: "thread.activity.append" as const,
    commandId: CommandId.make(`server:context-carry:${crypto.randomUUID()}`),
    threadId,
    activity: contextCarryActivity({ id: crypto.randomUUID(), createdAt, ...prepared }),
    createdAt,
  };
}
