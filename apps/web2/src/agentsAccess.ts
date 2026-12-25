import type {
  CommandId,
  EnvironmentId,
  ThreadController,
  ThreadHandlerComputer,
  ThreadHandlerKind,
  ThreadId,
} from "@t3tools/contracts";

import { AGENTS_ACCESS_COPY, HANDLER_COPY } from "./agentThreads.logic";
import { readEnvironmentApi } from "./environmentApi";
import { HAND_TO_COPY } from "./handTo.logic";
import { newCommandId } from "./lib/utils";
import { stackedThreadToast, toastManager } from "./components/ui/toast";

/**
 * "Don't let agents write here" / "Let agents write here" for one chat: the
 * person's switch, stored as `agentsClosedAt` in the chat's events (it
 * survives restarts). Shared by the chat menu and the strip above the
 * composer. Resolves true when the daemon took it.
 */
export async function setThreadAgentsClosed(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly closed: boolean;
}): Promise<boolean> {
  const api = readEnvironmentApi(input.environmentId);
  if (!api) return false;
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.meta.update",
      commandId: newCommandId(),
      threadId: input.threadId,
      agentsClosedAt: input.closed ? new Date().toISOString() : null,
    });
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: input.closed ? AGENTS_ACCESS_COPY.closedToast : AGENTS_ACCESS_COPY.openedToast,
      }),
    );
    return true;
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: AGENTS_ACCESS_COPY.failed,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
    return false;
  }
}

/**
 * Join a chat an agent handles, or hand one to its agent (Misha 14.11): who
 * handles it is its `controller` (thread.control.set). Joining puts it in the
 * person's sidebar; handing it off moves it under "Agents' chats". Shared by
 * the Tasks strip, the strip above the composer and the chat menu. Resolves
 * true when the daemon took it.
 */
export async function setThreadHandler(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly controller: ThreadController;
}): Promise<boolean> {
  const api = readEnvironmentApi(input.environmentId);
  if (!api) return false;
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.control.set",
      commandId: newCommandId(),
      threadId: input.threadId,
      controller: input.controller,
      createdAt: new Date().toISOString(),
    });
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: input.controller === "human" ? HANDLER_COPY.joinedToast : HANDLER_COPY.handedToast,
      }),
    );
    return true;
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: HANDLER_COPY.failed,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
    return false;
  }
}

/**
 * "Hand to…" / "Take back" (T63, Misha 24.11): hand the chat to another chat
 * or an assistant (thread.handler.set), or take it back (handler null). The
 * handler gets a brief and then this chat's Ready and questions; approvals
 * stay with the person. Resolves true when the daemon took it.
 */
export async function setThreadHandedTo(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly handler: {
    readonly threadId: ThreadId;
    readonly kind: ThreadHandlerKind;
    readonly title: string;
    readonly note?: string | null;
    /** On another of the person's computers (T63-C). */
    readonly computer?: ThreadHandlerComputer | null;
  } | null;
}): Promise<boolean> {
  const api = readEnvironmentApi(input.environmentId);
  if (!api) return false;
  const { handler } = input;
  try {
    await api.orchestration.dispatchCommand({
      type: "thread.handler.set",
      commandId: newCommandId(),
      threadId: input.threadId,
      handler:
        handler === null
          ? null
          : {
              threadId: handler.threadId,
              kind: handler.kind,
              title: handler.title,
              note: handler.note?.trim() ? handler.note.trim() : null,
              ...(handler.computer ? { computer: handler.computer } : {}),
            },
      ...(handler === null ? { reason: "taken-back" as const } : {}),
      createdAt: new Date().toISOString(),
    });
    toastManager.add(
      stackedThreadToast(
        handler === null
          ? { type: "success", title: HAND_TO_COPY.takenBackToast }
          : {
              type: "success",
              title: HAND_TO_COPY.handedToast(handler.title, handler.computer?.name),
              description: HAND_TO_COPY.handedDescription,
            },
      ),
    );
    return true;
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: HAND_TO_COPY.failed,
        description: error instanceof Error ? error.message : "An error occurred.",
      }),
    );
    return false;
  }
}

/** Prefix used for the synthetic `threadId` stored on `kind: "bot"` handlers (Contract B / X5). */
export const BOT_HANDLER_THREAD_PREFIX = "bot:" as const;

export function botHandlerThreadId(botId: string): ThreadId {
  return `${BOT_HANDLER_THREAD_PREFIX}${botId.trim()}` as ThreadId;
}

/**
 * Uno Work 2.0 bot thread handler (Contract B / X5).
 * Local structural type keeps `apps/web2` compatible both before and after
 * `@t3tools/contracts` extends `ThreadHandlerKind` with `"bot"`.
 */
export interface BotThreadHandler {
  readonly threadId?: ThreadId | undefined;
  readonly kind: "bot";
  readonly botId: string;
  readonly mode: "takeover" | "drain_and_close";
  readonly pausedByHuman?: boolean | undefined;
  readonly pausedAt?: string | null | undefined;
  readonly attachedTaskId?: string | null | undefined;
  readonly label?: string | undefined;
  readonly title?: string | null | undefined;
}

export interface BotThreadHandlerSetPayload {
  readonly threadId: ThreadId;
  readonly kind: "bot";
  readonly title: string;
  readonly botId: string;
  readonly mode: "takeover" | "drain_and_close";
  readonly pausedByHuman: boolean;
  readonly pausedAt?: string | null | undefined;
  readonly attachedTaskId?: string | null | undefined;
  readonly label?: string | undefined;
}

export interface ThreadBotHandlerSetCommand {
  readonly type: "thread.handler.set";
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly handler: BotThreadHandlerSetPayload | null;
  readonly reason?: "taken-back" | undefined;
  readonly createdAt: string;
}

export function isBotThreadHandler(handler: unknown): handler is BotThreadHandler {
  if (!handler || typeof handler !== "object") return false;
  const rec = handler as Record<string, unknown>;
  return (
    rec["kind"] === "bot" && typeof rec["botId"] === "string" && rec["botId"].trim().length > 0
  );
}

/**
 * Builds the `thread.handler.set` WS RPC command matching Contract B / X5
 * (`planBotHandlerSet`), including the mandatory synthetic `handler.threadId`
 * (`bot:<botId>`) and `handler.title`.
 */
export function buildSetThreadBotHandlerCommand(input: {
  readonly threadId: ThreadId;
  readonly handler: BotThreadHandler | null;
  readonly commandId?: CommandId | undefined;
  readonly createdAt?: string | undefined;
}): ThreadBotHandlerSetCommand {
  const commandId = input.commandId ?? newCommandId();
  const createdAt = input.createdAt ?? new Date().toISOString();
  const { handler } = input;
  if (handler === null) {
    return {
      type: "thread.handler.set",
      commandId,
      threadId: input.threadId,
      handler: null,
      reason: "taken-back",
      createdAt,
    };
  }
  const botId = handler.botId.trim();
  if (botId.length === 0) {
    throw new Error("A bot handler requires a non-empty botId.");
  }
  const label = handler.label?.trim() || undefined;
  const title = label ?? (handler.title?.trim() || botId);
  const attachedTaskId =
    handler.attachedTaskId === null
      ? null
      : typeof handler.attachedTaskId === "string" && handler.attachedTaskId.trim().length > 0
        ? handler.attachedTaskId.trim()
        : undefined;
  return {
    type: "thread.handler.set",
    commandId,
    threadId: input.threadId,
    handler: {
      threadId: botHandlerThreadId(botId),
      kind: "bot",
      title,
      botId,
      mode: handler.mode,
      pausedByHuman: handler.pausedByHuman === true,
      ...(handler.pausedAt !== undefined ? { pausedAt: handler.pausedAt } : {}),
      ...(attachedTaskId !== undefined ? { attachedTaskId } : {}),
      ...(label !== undefined ? { label } : {}),
    },
    createdAt,
  };
}

type EnvironmentDispatchCommand = Parameters<
  NonNullable<ReturnType<typeof readEnvironmentApi>>["orchestration"]["dispatchCommand"]
>[0];

function toEnvironmentDispatchCommand(
  command: ThreadBotHandlerSetCommand,
): EnvironmentDispatchCommand {
  if (command.handler === null) {
    return {
      type: command.type,
      commandId: command.commandId,
      threadId: command.threadId,
      handler: null,
      ...(command.reason ? { reason: command.reason } : {}),
      createdAt: command.createdAt,
    };
  }
  const botHandler = {
    ...command.handler,
    kind: command.handler.kind as ThreadHandlerKind,
  };
  return {
    type: command.type,
    commandId: command.commandId,
    threadId: command.threadId,
    handler: botHandler,
    createdAt: command.createdAt,
  };
}

/**
 * Assigns a 2.0 Fluid Bot as a chat's handler (`thread.handler.set` with
 * `kind: "bot"` and synthetic `threadId: "bot:<botId>"`), resumes a paused bot
 * (`pausedByHuman: false`), or takes the chat back (`handler: null`). Only
 * valid from an authenticated owner session.
 */
export async function setThreadBotHandler(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly handler: BotThreadHandler | null;
  readonly silent?: boolean | undefined;
}): Promise<boolean> {
  const api = readEnvironmentApi(input.environmentId);
  if (!api) return false;
  const { handler, silent = false } = input;
  try {
    const command = buildSetThreadBotHandlerCommand({
      threadId: input.threadId,
      handler,
    });
    await api.orchestration.dispatchCommand(toEnvironmentDispatchCommand(command));
    if (!silent) {
      const displayLabel = handler?.label?.trim() || handler?.title?.trim();
      toastManager.add(
        stackedThreadToast(
          handler === null
            ? { type: "success", title: HAND_TO_COPY.takenBackToast }
            : {
                type: "success",
                title: displayLabel
                  ? `${displayLabel} takes this chat from here`
                  : "The bot takes this chat from here",
              },
        ),
      );
    }
    return true;
  } catch (error) {
    if (!silent) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: HAND_TO_COPY.failed,
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
    }
    return false;
  }
}
