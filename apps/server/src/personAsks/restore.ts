/**
 * A daemon restart and the tool calls that waited for the person's Allow.
 *
 * A call that had already answered "waiting" (its turn is over) goes on
 * waiting: the same card, the same Inbox row, the same request at the
 * console, the time it had left. The late Allow runs the call as it was
 * asked — and only if it would still do what the person read.
 *
 * What can't go on is taken back, and the chat is told. A call whose turn was
 * still holding for the answer is taken back quietly: the turn is gone, and
 * the chat shows that. A call the person had allowed and that was running is
 * never run again; the chat is told to check it.
 *
 * @module personAsks/restore
 */
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import { Effect } from "effect";

import { BrowserBridge } from "../browserBridge.ts";
import {
  askPersonApproval,
  lateApprovalNote,
  type LateApprovalResult,
  type PersonApprovalServices,
} from "../personApproval.ts";
import type { UnoWorkToolDeps } from "../unoWork/tools.ts";
import type { AskNotice } from "./askCourier.ts";
import type { AskRecord, AskReplay, AskToolCall } from "./askStore.ts";
import type { PersonAsksShape } from "./PersonAsks.ts";

/** An answer given while the daemon was down has this long to arrive. */
const LAST_CALL_MS = 60_000;

/** How an allowed call ended. */
export type ReplayResult =
  | { readonly kind: "done"; readonly text: string }
  | { readonly kind: "failed"; readonly message: string }
  /** The same call would do something else than the person allowed. */
  | { readonly kind: "changed" };

export interface RestoreDeps {
  readonly asks: PersonAsksShape;
  readonly services: PersonApprovalServices;
  /** The chat is there and not archived. */
  readonly chatIsOpen: (threadId: string) => Effect.Effect<boolean>;
  readonly tell: (threadId: string, text: string) => Effect.Effect<void>;
  /** Run the call for the chat; asked again, it is allowed exactly what `call` says. */
  readonly replay: (input: {
    readonly threadId: string;
    readonly call: AskToolCall;
    readonly replay: AskReplay;
  }) => Effect.Effect<ReplayResult>;
}

export const interruptedNote = (title: string): string =>
  `${UNO_WORK_NOTE_PREFIX}The person allowed "${title}", but Uno Work restarted while it was running, so it may be done or not. Check before trying again, and tell them in one short line.`;

export const takenBackNote = (title: string): string =>
  `${UNO_WORK_NOTE_PREFIX}"${title}" waited for the person's Allow, but Uno Work restarted and can't run it any more, so the request was taken back and nothing was done. Tell the person in one short line; ask again only if it is still needed.`;

export const changedNote = (title: string): string =>
  `${UNO_WORK_NOTE_PREFIX}The person allowed "${title}", but after a restart of Uno Work the same call would do something else, so it was not done. Tell them in one short line; ask again if it is still needed.`;

/** What a chat hears about its request apart from an answer. */
export const noticeText = (title: string, notice: AskNotice): string =>
  notice === "only_here"
    ? `${UNO_WORK_NOTE_PREFIX}The person allowed "${title}" away from this computer, but that can't be used here, so it was not done yet. It still waits for their Allow on this computer: in this chat or the Inbox. Tell them in one short line; don't retry or work around it.`
    : lateApprovalNote(title, notice, null);

/**
 * The tools' "ask the person" for a call the person already allowed: yes to
 * the very same request, no to any other (`changed` says it happened).
 */
export function allowOnly(call: AskToolCall): {
  readonly requestApproval: UnoWorkToolDeps["requestApproval"];
  readonly changed: () => boolean;
} {
  let changed = false;
  return {
    changed: () => changed,
    requestApproval: (asked) =>
      Effect.sync(() => {
        const same =
          asked.tool === call.tool &&
          asked.title === call.title &&
          (asked.detail ?? null) === call.detail &&
          asked.clientAction === undefined;
        if (same) return "approved" as const;
        changed = true;
        return "denied" as const;
      }),
  };
}

const markRead = (services: PersonApprovalServices, call: AskToolCall) =>
  services.inbox === null || call.inboxItemId === null
    ? Effect.void
    : services.inbox.update({ action: "read", ids: [call.inboxItemId] }).pipe(Effect.ignore);

export const restoreToolAsks = (deps: RestoreDeps): Effect.Effect<void, never, BrowserBridge> =>
  Effect.gen(function* () {
    const { asks, tell } = deps;
    yield* asks.onNotice(({ call, threadId, title }, notice) =>
      Effect.gen(function* () {
        if (!(yield* deps.chatIsOpen(threadId))) return;
        yield* tell(threadId, noticeText(call?.title ?? title, notice));
      }),
    );
    for (const call of yield* asks.interrupted) {
      yield* tell(call.threadId, interruptedNote(call.title));
    }
    const left = (yield* asks.leftovers).filter((ask) => ask.source === "tool");
    yield* Effect.forEach(left, (ask) => restoreOne(deps, ask), {
      discard: true,
      concurrency: 4,
    });
  });

const restoreOne = (deps: RestoreDeps, ask: AskRecord): Effect.Effect<void, never, BrowserBridge> =>
  Effect.gen(function* () {
    const { asks, services, tell } = deps;
    const { call, threadId } = ask;
    const replay = call?.replay ?? null;
    if (call === null || !call.queued || replay === null || !(yield* deps.chatIsOpen(threadId))) {
      yield* asks.close(ask.key, "withdrawn");
      if (call === null) return;
      yield* markRead(services, call);
      if (call.queued) yield* tell(threadId, takenBackNote(call.title));
      return;
    }
    const onLate = (outcome: LateApprovalResult) =>
      Effect.gen(function* () {
        if (outcome !== "approved") {
          return yield* tell(threadId, lateApprovalNote(call.title, outcome, null));
        }
        const result = yield* deps.replay({ threadId, call, replay });
        yield* tell(
          threadId,
          result.kind === "done"
            ? lateApprovalNote(call.title, "approved", result.text)
            : result.kind === "changed"
              ? changedNote(call.title)
              : `${lateApprovalNote(call.title, "approved", null)} But it failed: ${result.message}`,
        );
      });
    yield* askPersonApproval(
      {
        tool: call.tool,
        title: call.title,
        detail: call.detail ?? undefined,
        sensitive: call.sensitive,
        threadId,
        askerName: call.askerName,
        inboxSource: { kind: "agent", id: threadId },
        context: { threadId, ...(replay.cwd !== null ? { cwd: replay.cwd } : {}) },
        onLate,
        restored: {
          requestId: ask.key,
          inboxItemId: call.inboxItemId,
          holdMs: Math.max(ask.tried ? LAST_CALL_MS : 1_000, ask.expiresAtMs - Date.now()),
        },
      },
      services,
    );
    // The card is up: now an answer from elsewhere has somewhere to go.
    yield* asks.adopt(ask.key);
  }).pipe(Effect.ignoreCause({ log: true }));
