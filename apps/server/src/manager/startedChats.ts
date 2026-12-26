/**
 * How the chats that one has started are doing, for the bot that leads the
 * first (botEvents.ts): while one really works the first is not done yet, and
 * one that waits for the person or has fallen is said at once.
 *
 * @module manager/startedChats
 */
import {
  type BotStandingChat,
  type OrchestrationThreadShell,
  type ThreadId,
} from "@t3tools/contracts";
import { isPlanLimitText } from "@t3tools/shared/planLimitRules";
import { isRestartCutOffError } from "@t3tools/shared/turnErrorRetry";
import { Effect, Option } from "effect";

import { deriveAgentThreadStatus } from "../agentThreads/logic.ts";
import { isOpenToBot } from "../orchestration/threadHandler.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { standsAtLimit } from "../remoteComputers/botChatMove.ts";
import type { OutgoingRemoteChat } from "../remoteComputers/remoteChatStore.ts";
import type { PushState, PushWatch } from "./assistantPush.ts";
import { CHAT_TROUBLE_HOLD_MS } from "./chatPush.ts";

/** Chats that start chats that start chats: followed this far. */
const MAX_DEPTH = 8;

export interface StartedChats {
  /** One of them runs, or its end is about to wake the chat that started it. */
  readonly works: boolean;
  /** Those that go no further by themselves. */
  readonly stands: ReadonlyArray<BotStandingChat>;
}

/** What a chat of this computer is doing now; null: its step is over, and nobody waits there. */
function stateOfStarted(
  shell: OrchestrationThreadShell,
  nowMs: number,
): "works" | BotStandingChat["state"] | null {
  const status = deriveAgentThreadStatus(shell);
  if (status === "waiting") return "asks";
  if (status === "running") return "works";
  if ((shell.personCalledAt ?? "") > (shell.latestUserMessageAt ?? "")) return "asks";
  // It may be sent on by itself, or by the bot: said when it still stands after that.
  const endedAt = Date.parse(shell.latestTurn?.completedAt ?? shell.session?.updatedAt ?? "");
  const justNow = nowMs - endedAt < CHAT_TROUBLE_HOLD_MS;
  if (status === "error") {
    if (justNow || isRestartCutOffError(shell.session?.lastError)) return "works";
    return isPlanLimitText(shell.session?.lastError) ? "limit" : "failed";
  }
  return (shell.backgroundWork?.count ?? 0) > 0 || justNow ? "works" : null;
}

/** The same of a chat on another computer, by what was read there last. */
function stateOfRemote(
  watch: PushWatch,
  entry: OutgoingRemoteChat | undefined,
): "works" | BotStandingChat["state"] | null {
  if (entry?.state === "waiting-for-you") return "asks";
  if (entry?.state === "failed" || entry?.state === "done") {
    // Claude Code ends such a step as done, with the limit as its last answer.
    if ([entry.error, entry.lastMessage].some(isPlanLimitText)) return "limit";
    if (entry.state === "failed") return "failed";
  }
  if (watch.restAt !== undefined) return null;
  return watch.toldAt === undefined || watch.toldWorking === true ? "works" : null;
}

/**
 * Did the step a chat has just ended end at its limit? Claude Code ends it as
 * done, and only its last answer says so. The same rule as when the bot sends
 * the chat on (`standsAtLimit`). Read once for each step.
 */
export const makeEndedAtLimit = (
  projections: Pick<ProjectionSnapshotQueryShape, "getThreadDetailById">,
) => {
  const known = new Map<string, { readonly step: string; readonly atLimit: boolean }>();
  return (shell: OrchestrationThreadShell): Effect.Effect<boolean> =>
    Effect.gen(function* () {
      const step = `${shell.latestTurn?.turnId}|${shell.latestUserMessageAt}`;
      const before = known.get(shell.id);
      if (before?.step === step) return before.atLimit;
      const detail = yield* projections
        .getThreadDetailById(shell.id)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(detail)) return false;
      const atLimit = standsAtLimit(shell, detail.value.messages);
      known.set(shell.id, { step, atLimit });
      return atLimit;
    });
};

export const readStartedChats = (input: {
  readonly state: PushState;
  readonly threadId: ThreadId;
  readonly nowMs: number;
  readonly shellOf: (threadId: string) => Effect.Effect<OrchestrationThreadShell | null>;
  readonly endedAtLimit: (shell: OrchestrationThreadShell) => Effect.Effect<boolean>;
  readonly outgoing: Effect.Effect<ReadonlyArray<OutgoingRemoteChat>>;
}): Effect.Effect<StartedChats> =>
  Effect.gen(function* () {
    const { state, nowMs } = input;
    const stands: Array<BotStandingChat> = [];
    const seen = new Set<string>([input.threadId]);
    let works = false;
    let ledger: ReadonlyMap<string, OutgoingRemoteChat> | null = null;
    let level: ReadonlyArray<{ readonly id: string; readonly open: boolean }> = [
      { id: input.threadId, open: true },
    ];
    for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth += 1) {
      const next: Array<{ readonly id: string; readonly open: boolean }> = [];
      for (const starter of level) {
        works ||= state.outbox.some(
          (notice) => notice.chat === true && notice.conversationThreadId === starter.id,
        );
        for (const watch of state.watches) {
          if (watch.chat !== true || watch.conversationThreadId !== starter.id) continue;
          if (seen.has(watch.threadId)) continue;
          seen.add(watch.threadId);
          let doing: ReturnType<typeof stateOfStarted>;
          let title: string;
          let open = starter.open;
          if (watch.remote !== undefined) {
            ledger ??= new Map((yield* input.outgoing).map((entry) => [entry.threadId, entry]));
            const entry = ledger.get(watch.threadId);
            doing = stateOfRemote(watch, entry);
            title = entry?.title ?? "";
          } else {
            const shell = yield* input.shellOf(watch.threadId);
            if (shell === null || shell.archivedAt !== null) continue;
            // The person has it, closed it to agents, or gave it to somebody else: not the bot's to know of.
            open &&= isOpenToBot(shell);
            doing = stateOfStarted(shell, nowMs);
            if (doing === null && open && (yield* input.endedAtLimit(shell))) doing = "limit";
            title = shell.title;
            next.push({ id: watch.threadId, open });
          }
          if (doing === "works") works = true;
          else if (doing !== null && open) {
            stands.push({ chat: watch.threadId, chat_title: title, state: doing });
          }
        }
      }
      level = next;
    }
    return { works, stands };
  });
