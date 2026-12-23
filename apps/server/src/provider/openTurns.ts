/**
 * Which turns the agents have open right now, and the promise the rest of the
 * daemon relies on: a turn that started also ends, and it ends once.
 *
 * Adapters break it in their own ways: a process that dies in a turn says only
 * "session exited", OpenCode says "aborted", a prompt that lost its session
 * reports a second end later. Each of those left a chat "working" for ever, or
 * dropped the text the agent had already written. So the missing end is added
 * here, in the one place every event passes through (ProviderService), and
 * readers (chat, checkpoints, goals) need to know only `turn.completed`.
 *
 * In memory: no agent outlives the daemon.
 *
 * @module openTurns
 */
import { EventId, type ProviderRuntimeEvent, type TurnId } from "@t3tools/contracts";

type TurnCompleted = Extract<ProviderRuntimeEvent, { type: "turn.completed" }>;
type TurnEnd = TurnCompleted["payload"];

interface OpenTurn {
  readonly turnId: TurnId;
  readonly instanceId: string | undefined;
}

export interface OpenTurns {
  /** What to pass on for one event of an agent: usually the event itself. */
  readonly pass: (event: ProviderRuntimeEvent) => ReadonlyArray<ProviderRuntimeEvent>;
  readonly of: (threadId: string) => ReadonlyArray<TurnId>;
  readonly isOpen: (threadId: string, turnId: TurnId) => boolean;
}

/** Ends already told for a chat; a late second one is not news. */
const REMEMBERED_ENDS = 16;

export function makeOpenTurns(): OpenTurns {
  const open = new Map<string, OpenTurn[]>();
  const ended = new Map<string, TurnId[]>();

  const close = (threadId: string, turnId: TurnId): boolean => {
    const turns = open.get(threadId);
    const left = turns?.filter((turn) => turn.turnId !== turnId) ?? [];
    if (left.length > 0) open.set(threadId, left);
    else open.delete(threadId);
    return left.length !== (turns?.length ?? 0);
  };

  /** The end the agent didn't tell, in the words of the event that shows it. */
  const endOf = (
    event: ProviderRuntimeEvent,
    turnId: TurnId,
    payload: TurnEnd,
  ): ProviderRuntimeEvent => {
    close(event.threadId, turnId);
    ended.set(event.threadId, [
      ...(ended.get(event.threadId) ?? []).slice(1 - REMEMBERED_ENDS),
      turnId,
    ]);
    return {
      eventId: EventId.make(`${event.eventId}:end:${turnId}`),
      provider: event.provider,
      ...(event.providerInstanceId !== undefined
        ? { providerInstanceId: event.providerInstanceId }
        : {}),
      threadId: event.threadId,
      createdAt: event.createdAt,
      turnId,
      type: "turn.completed",
      payload,
    };
  };

  const pass: OpenTurns["pass"] = (event) => {
    const { threadId } = event;
    switch (event.type) {
      case "turn.started": {
        if (event.turnId === undefined) return [event];
        close(threadId, event.turnId);
        open.set(threadId, [
          ...(open.get(threadId) ?? []),
          { turnId: event.turnId, instanceId: event.providerInstanceId },
        ]);
        return [event];
      }
      case "turn.completed": {
        if (event.turnId === undefined) {
          open.delete(threadId);
          return [event];
        }
        if (!close(threadId, event.turnId) && ended.get(threadId)?.includes(event.turnId)) {
          return [];
        }
        return [event];
      }
      case "turn.aborted": {
        const { turnId } = event;
        if (turnId === undefined || !isOpen(threadId, turnId)) return [event];
        return [
          event,
          endOf(event, turnId, { state: "interrupted", stopReason: event.payload.reason }),
        ];
      }
      case "session.exited": {
        // A chat that moved to another agent: the old one takes only its own turns.
        const cut = (open.get(threadId) ?? []).filter(
          (turn) =>
            turn.instanceId === undefined ||
            event.providerInstanceId === undefined ||
            turn.instanceId === event.providerInstanceId,
        );
        const end: TurnEnd =
          event.payload.exitKind === "error"
            ? {
                state: "failed",
                errorMessage: event.payload.reason ?? "The agent stopped unexpectedly.",
              }
            : { state: "interrupted", stopReason: event.payload.reason ?? null };
        return [...cut.map((turn) => endOf(event, turn.turnId, end)), event];
      }
      default:
        return [event];
    }
  };

  const isOpen: OpenTurns["isOpen"] = (threadId, turnId) =>
    open.get(threadId)?.some((turn) => turn.turnId === turnId) === true;

  return {
    pass,
    of: (threadId) => (open.get(threadId) ?? []).map((turn) => turn.turnId),
    isOpen,
  };
}
