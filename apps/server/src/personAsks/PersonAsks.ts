/**
 * The person's open requests as an account-wide thing: what waits for an
 * Allow (or an answer) on this computer is also in their Telegram, in the
 * Uno console and in Uno Work on their other devices, and one answer closes
 * it everywhere.
 *
 * This is the Effect face of {@link makeAskCourier}: it knows who this
 * computer is, which chat asks and where that chat came from. Callers take it
 * as an optional service — without it (or without the feature on the
 * account) a request lives on this computer alone, as it always did.
 *
 * @module personAsks/PersonAsks
 */
import { ThreadId } from "@t3tools/contracts";
import { Context, Effect, Layer, Option } from "effect";

import { BrowserBridge } from "../browserBridge.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { detectReplyLanguage } from "../manager/connectorReplyText.ts";
import { readWorkMachineIdentity, type FetchLike } from "../manager/workConsole.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  readIncomingRemoteChats,
  type IncomingRemoteChat,
} from "../remoteComputers/remoteChatStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { UNO_GATEWAY_KEY_PREFIX } from "../unoGatewayKey.ts";
import {
  makeAskCourier,
  type AllowInVain,
  type AskNotice,
  type AskReach,
  type AsksAvailability,
} from "./askCourier.ts";
import { makeFileAskRuns, type AskRun } from "./askRuns.ts";
import { makeFileAskStore, type AskRecord, type AskToolCall } from "./askStore.ts";
import {
  makePersonAsksClient,
  type AskCaller,
  type AskFinalStatus,
  type AskKind,
  type AskParent,
} from "./consoleClient.ts";

/** A request the way its owner on this computer knows it. */
export interface PersonAskInput {
  /** The request's id here: the bridge's or the harness's. */
  readonly key: string;
  readonly source: AskRecord["source"];
  readonly kind: AskKind;
  readonly threadId: string;
  readonly title: string;
  readonly detail?: string | null | undefined;
  readonly holdMs: number;
  readonly call?: AskToolCall | null;
}

export interface PersonAsksShape {
  readonly availability: Effect.Effect<AsksAvailability>;
  /** Remember a request (survives a restart). Nothing leaves the computer yet. */
  readonly remember: (input: PersonAskInput) => Effect.Effect<void>;
  /** File a remembered request with the console, now or when it can be reached. */
  readonly send: (key: string, options: { readonly sentByOwnBot: boolean }) => Effect.Effect<void>;
  /** Where the person can see it besides this computer; null — only here. */
  readonly reach: (key: string) => Effect.Effect<AskReach | null>;
  /** It is over here. Returns the answer that counts (the console's, if it was first). */
  readonly close: (key: string, status: AskFinalStatus) => Effect.Effect<AskFinalStatus>;
  readonly updateCall: (key: string, patch: Partial<AskToolCall>) => Effect.Effect<void>;
  /** An allowed call is about to run. False: that can't be written down, so it must not. */
  readonly started: (key: string) => Effect.Effect<boolean>;
  readonly finished: (key: string) => Effect.Effect<void>;
  readonly interrupted: Effect.Effect<ReadonlyArray<AskRun>>;
  /** The person allowed it, but that Allow must not run anything any more: why. */
  readonly inVain: (key: string) => AllowInVain | null;
  /** Who tells the chats what they have to hear apart from a decision. */
  readonly onNotice: (
    handler: (ask: AskRecord, notice: AskNotice) => Effect.Effect<void>,
  ) => Effect.Effect<void>;
  readonly get: (key: string) => AskRecord | null;
  readonly list: () => ReadonlyArray<AskRecord>;
  readonly leftovers: Effect.Effect<ReadonlyArray<AskRecord>>;
  readonly adopt: (key: string) => Effect.Effect<void>;
  /** Answers for the chats' harnesses (a tool's card is answered by the bridge). */
  readonly onHarnessDecision: (
    handler: (ask: AskRecord, status: "allowed" | "declined" | "expired") => Effect.Effect<void>,
  ) => Effect.Effect<void>;
  /** The computer a chat was started from, when it is another one. */
  readonly startedFrom: (threadId: string) => Effect.Effect<string | null>;
}

export class PersonAsks extends Context.Service<PersonAsks, PersonAsksShape>()(
  "t3/personAsks/PersonAsks",
) {}

/** Telegram's part of filing takes the console up to 8 s. */
const REACH_WAIT_MS = 12_000;
const MAX_ANCESTORS = 6;

/** Which token speaks for this computer: the cloud computer's own, else a laptop's key. */
export function askCallerOf(uno: {
  readonly boxToken?: string | undefined;
  readonly boxId?: number | null | undefined;
  readonly apiKey?: string | undefined;
}): AskCaller | null {
  const machine = readWorkMachineIdentity(uno);
  if (machine !== null) return { token: machine.boxToken, computerId: machine.boxId };
  const key = uno.apiKey?.trim() ?? "";
  return key.length > 0 && !key.startsWith(UNO_GATEWAY_KEY_PREFIX)
    ? { token: key, computerId: null }
    : null;
}

interface AncestorChat {
  readonly id: string;
  readonly title: string;
}

/**
 * The chat the person talks to when another one asks: the chat of the other
 * computer that started this one, else the topmost chat here.
 */
export function askParentOf(input: {
  /** The asking chat first, then who started it, and so on. */
  readonly chain: ReadonlyArray<AncestorChat>;
  readonly incoming: ReadonlyArray<IncomingRemoteChat>;
  readonly computerId: number | null;
}): { readonly parent: AskParent | null; readonly startedFrom: string | null } {
  for (const chat of input.chain) {
    const from = input.incoming.find((entry) => entry.threadId === chat.id);
    if (from !== undefined) {
      return {
        parent: { computer_id: from.fromBoxId, thread_id: from.fromThreadId },
        startedFrom: from.fromComputerName,
      };
    }
  }
  const top = input.chain.length > 1 ? input.chain.at(-1)! : null;
  return {
    parent: top === null ? null : { computer_id: input.computerId, thread_id: top.id },
    startedFrom: null,
  };
}

export const makePersonAsks = (options?: {
  readonly fetchImpl?: FetchLike;
  readonly baseUrl?: () => string;
}) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const settings = yield* ServerSettingsService;
    const environment = yield* ServerEnvironment;
    const projections = yield* ProjectionSnapshotQuery;
    const bridge = yield* BrowserBridge;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    const fork = Effect.runForkWith(yield* Effect.context<never>());

    const caller = settings.getSettings.pipe(
      Effect.map((current) => askCallerOf(current.uno)),
      Effect.orElseSucceed(() => null),
    );
    const courier = makeAskCourier({
      client: makePersonAsksClient({
        ...(options?.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options?.baseUrl ? { baseUrl: options.baseUrl } : {}),
      }),
      store: makeFileAskStore(config.stateDir),
      runs: makeFileAskRuns(config.stateDir),
      caller: () => run(caller),
      log: (message, fields) => {
        fork(Effect.logDebug(message).pipe(Effect.annotateLogs(fields)));
      },
    });
    yield* Effect.addFinalizer(() => Effect.sync(courier.stop));

    // A tool's card: the answer from elsewhere is an answer on the card.
    courier.onDecision("tool", (ask, status) => {
      fork(
        status === "expired"
          ? bridge.expireToolApproval({ requestId: ask.key })
          : bridge.completeToolApprovalById({
              requestId: ask.key,
              approved: status === "allowed",
            }),
      );
    });

    const chainOf = (threadId: string) =>
      Effect.gen(function* () {
        const chain: AncestorChat[] = [];
        let current: string | null = threadId;
        while (current !== null && chain.length < MAX_ANCESTORS) {
          const id: string = current;
          if (chain.some((chat) => chat.id === id)) break;
          const shell = Option.getOrNull(
            yield* projections
              .getThreadShellById(ThreadId.make(id))
              .pipe(Effect.orElseSucceed(() => Option.none())),
          );
          if (shell === null) {
            // The asking chat itself always counts, seen or not.
            if (chain.length === 0) chain.push({ id, title: "" });
            break;
          }
          chain.push({ id, title: shell.title });
          current = shell.spawnedByThreadId ?? null;
        }
        return chain;
      });

    const placeOf = (threadId: string) =>
      Effect.gen(function* () {
        const chain = yield* chainOf(threadId);
        const incoming = yield* Effect.promise(() =>
          readIncomingRemoteChats(config.stateDir).catch(() => []),
        );
        const who = yield* caller;
        return {
          chatTitle: chain[0]?.title ?? "",
          ...askParentOf({ chain, incoming, computerId: who?.computerId ?? null }),
        };
      });

    return {
      availability: Effect.promise(() => courier.availability()),
      remember: (input) =>
        Effect.gen(function* () {
          const place = yield* placeOf(input.threadId);
          const environmentId = yield* environment.getEnvironmentId;
          const detail = input.detail ?? "";
          yield* Effect.promise(() =>
            courier.remember({
              key: input.key,
              source: input.source,
              kind: input.kind,
              threadId: input.threadId,
              threadTitle: place.chatTitle,
              title: input.title,
              detail,
              openPath: `/${encodeURIComponent(environmentId)}/${encodeURIComponent(input.threadId)}`,
              parent: place.parent,
              sentByOwnBot: false,
              lang: detectReplyLanguage(`${place.chatTitle}\n${input.title}\n${detail}`, null),
              expiresAtMs: Date.now() + input.holdMs,
              call: input.call ?? null,
            }),
          );
        }),
      send: (key, { sentByOwnBot }) => Effect.promise(() => courier.send(key, { sentByOwnBot })),
      reach: (key) => Effect.promise(() => courier.reach(key, REACH_WAIT_MS)),
      close: (key, status) => Effect.promise(() => courier.close(key, status)),
      updateCall: (key, patch) => Effect.promise(() => courier.updateCall(key, patch)),
      started: (key) => Effect.promise(() => courier.started(key)),
      finished: (key) => Effect.promise(() => courier.finished(key)),
      interrupted: Effect.promise(() => courier.interrupted()),
      inVain: courier.inVain,
      onNotice: (handler) =>
        Effect.sync(() =>
          courier.onNotice((ask, notice) => {
            fork(handler(ask, notice));
          }),
        ),
      get: courier.get,
      list: courier.list,
      leftovers: Effect.promise(() => courier.leftovers()),
      adopt: (key) => Effect.promise(() => courier.adopt(key)),
      onHarnessDecision: (handler) =>
        Effect.sync(() =>
          courier.onDecision("harness", (ask, status) => {
            fork(handler(ask, status));
          }),
        ),
      startedFrom: (threadId) => placeOf(threadId).pipe(Effect.map((place) => place.startedFrom)),
    } satisfies PersonAsksShape;
  });

export const PersonAsksLive = Layer.effect(PersonAsks, makePersonAsks());
