/**
 * The person's press on a request of a chat a bot leads (`ledChats.ts`): from
 * this window straight to the computer the chat runs on, the same command the
 * chat's own Approve and Decline send. The bot service has no part in it.
 *
 * @module uno2/answerChatRequest
 */
import { scopeThreadRef } from "@t3tools/client-runtime";
import { ApprovalRequestId, type EnvironmentId, ThreadId } from "@t3tools/contracts";

import { readEnvironmentApi } from "../environmentApi";
import { readPrimaryEnvironmentDescriptor } from "../environments/primary";
import {
  getSavedEnvironmentRuntimeState,
  listSavedEnvironmentRecords,
} from "../environments/runtime";
import { retainThreadDetailSubscription } from "../environments/runtime/service";
import { newCommandId } from "../lib/utils";
import { getWsConnectionStatus } from "../rpc/wsConnectionState";
import { useStore } from "../store";
import { createThreadSelectorByRef } from "../storeSelectors";
import type { Thread } from "../types";
import { PlainWordsError } from "./botErrorText";
import type { ChatDecision, ChatRequest } from "./ledChats";

/** A computer that is there takes the press at once. */
const TAKES_MS = 10_000;
/** How long the chat is watched for an answer that did not reach its agent. */
const FAILS_WITHIN_MS = 4_000;

const NOT_HERE = "Its computer isn’t connected here. Open the chat on that computer to answer.";
const SILENT = "Its computer isn’t answering right now. Nothing was sent, try again in a minute.";
const LATE = "Its computer didn’t confirm it. Open the chat to see if it went through.";
const GONE = "The agent isn’t waiting for this any more. Write to the bot to go on.";

/** The connected computer behind the name the bot service has for it. */
export function computerOfChat(
  request: Pick<ChatRequest, "computerId" | "boxId">,
  known: readonly { readonly environmentId: EnvironmentId; readonly boxId: number | null }[],
): EnvironmentId | null {
  const boxId = request.boxId ?? (Number(/^computer:(\d+)$/.exec(request.computerId)?.[1]) || null);
  const found =
    known.find((one) => one.environmentId === request.computerId) ??
    (boxId === null ? undefined : known.find((one) => one.boxId === boxId));
  return found?.environmentId ?? null;
}

function connectedComputers() {
  const own = readPrimaryEnvironmentDescriptor();
  return [
    ...(own ? [{ environmentId: own.environmentId, boxId: own.unoBoxId ?? null }] : []),
    ...listSavedEnvironmentRecords().map((record) => ({
      environmentId: record.environmentId,
      boxId:
        record.unoBoxId ??
        getSavedEnvironmentRuntimeState(record.environmentId)?.descriptor?.unoBoxId ??
        null,
    })),
  ];
}

function isConnected(environmentId: EnvironmentId): boolean {
  return readPrimaryEnvironmentDescriptor()?.environmentId === environmentId
    ? getWsConnectionStatus().phase === "connected"
    : getSavedEnvironmentRuntimeState(environmentId)?.connectionState === "connected";
}

/** How the press ended in the chat itself; null while nothing is known. */
export function outcomeOf(
  activities: Thread["activities"],
  requestId: string,
  /** The time the press was sent with: a failure of this very press carries it. */
  pressedAt: string,
): "taken" | "gone" | null {
  for (const activity of activities) {
    const { payload } = activity;
    if (typeof payload !== "object" || payload === null) continue;
    if ((payload as { readonly requestId?: unknown }).requestId !== requestId) continue;
    if (activity.kind === "approval.resolved") return "taken";
    if (activity.kind === "provider.approval.respond.failed" && activity.createdAt === pressedAt) {
      return "gone";
    }
  }
  return null;
}

function outcomeIn(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  requestId: string,
  pressedAt: string,
): Promise<"taken" | "gone" | null> {
  const select = createThreadSelectorByRef(scopeThreadRef(environmentId, threadId));
  const look = () => outcomeOf(select(useStore.getState())?.activities ?? [], requestId, pressedAt);
  return new Promise((resolve) => {
    const finish = (outcome: "taken" | "gone" | null) => {
      window.clearTimeout(timer);
      stop();
      resolve(outcome);
    };
    const timer = window.setTimeout(() => finish(null), FAILS_WITHIN_MS);
    const stop = useStore.subscribe(() => {
      const outcome = look();
      if (outcome) finish(outcome);
    });
    const already = look();
    if (already) finish(already);
  });
}

/** Rejects with words for the person when the press did not get there. */
export async function answerChatRequest(
  request: ChatRequest,
  decision: ChatDecision,
): Promise<void> {
  const environmentId = computerOfChat(request, connectedComputers());
  const api = environmentId ? readEnvironmentApi(environmentId) : undefined;
  if (!environmentId || !api) throw new PlainWordsError(NOT_HERE);
  // A command to a computer that is away would wait, and allow it some time later.
  if (!isConnected(environmentId)) throw new PlainWordsError(SILENT);

  const threadId = ThreadId.make(request.threadId);
  const createdAt = new Date().toISOString();
  const release = retainThreadDetailSubscription(environmentId, threadId);
  try {
    let timer: number | undefined;
    await Promise.race([
      api.orchestration.dispatchCommand({
        type: "thread.approval.respond",
        commandId: newCommandId(),
        threadId,
        requestId: ApprovalRequestId.make(request.requestId),
        decision,
        createdAt,
      }),
      new Promise<never>((_resolve, reject) => {
        timer = window.setTimeout(() => reject(new PlainWordsError(LATE)), TAKES_MS);
      }),
    ]).finally(() => window.clearTimeout(timer));
    const outcome = await outcomeIn(environmentId, threadId, request.requestId, createdAt);
    if (outcome === "gone") throw new PlainWordsError(GONE);
  } finally {
    release();
  }
}
