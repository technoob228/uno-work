/**
 * The parts of the daemon a request to the person goes through — the real
 * bridge, Inbox and personAsks — over a state folder and a fake console. Stop
 * one and start another on the same folder: that is a restart.
 */
import {
  ThreadId,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationEvent,
} from "@t3tools/contracts";
import { Effect, Exit, Layer, Option, PubSub, Scope, Stream } from "effect";

import { BrowserBridge, makeBrowserBridge } from "../browserBridge.ts";
import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { InboxService, makeInboxService } from "../inbox/InboxService.ts";
import {
  ConnectorNotifyService,
  type ConnectorNotifyServiceShape,
  type PersonMessageInput,
} from "../manager/Services/ConnectorNotify.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  askPersonApproval,
  type LateApprovalResult,
  type PersonApprovalInput,
} from "../personApproval.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { AskReplay } from "./askStore.ts";
import type { ApprovalPlace } from "./askWords.ts";
import type { FakeConsole } from "./fakeConsole.testkit.ts";
import { makeHarnessAsks } from "./harnessAsks.ts";
import { makePersonAsks, PersonAsks } from "./PersonAsks.ts";
import { restoreToolAsks, type ReplayResult } from "./restore.ts";

export interface TestThread {
  readonly title: string;
  readonly spawnedByThreadId?: string;
  readonly archivedAt?: string | null;
  readonly handler?: unknown;
  readonly hasPendingUserInput?: boolean;
}

export interface TestDaemonInput {
  readonly stateDir: string;
  readonly console: FakeConsole;
  readonly threads: Record<string, TestThread>;
  /** A Uno Work window looks at this computer. */
  readonly windowOpen?: boolean;
  /** The messenger of this computer: the person's own bot, Uno's shared bot, or none. */
  readonly messenger?: "own-bot" | "shared-bot" | "none";
  readonly uno?: Record<string, unknown>;
  /** How long a window here has the request to itself (5 ms). */
  readonly answerHereFirstMs?: number;
  readonly replay?: (replay: AskReplay) => ReplayResult;
}

type AskOverrides = {
  readonly [Key in keyof PersonApprovalInput]?: PersonApprovalInput[Key] | undefined;
};

export async function startDaemon(input: TestDaemonInput) {
  const sent: PersonMessageInput[] = [];
  const retired: string[] = [];
  const told: Array<{ readonly threadId: string; readonly text: string }> = [];
  const commands: Array<{
    readonly command: OrchestrationCommand;
    readonly origin: OrchestrationCommandOrigin | undefined;
  }> = [];
  const replayed: AskReplay[] = [];
  const messenger = input.messenger ?? "none";
  const events = await Effect.runPromise(PubSub.unbounded<OrchestrationEvent>());
  const scope = await Effect.runPromise(Scope.make());

  const notify = {
    sendToPerson: (message: PersonMessageInput) =>
      Effect.sync(() => {
        sent.push(message);
        const goes =
          messenger === "own-bot" || (messenger === "shared-bot" && message.ownBotOnly !== true);
        return goes
          ? { delivered: 1, via: "telegram" as const, note: null }
          : { delivered: 0, via: "none" as const, note: null };
      }),
    retireButtons: (requestId: string) => Effect.sync(() => void retired.push(requestId)),
    resolveChats: () => Effect.succeed([]),
  } as unknown as ConnectorNotifyServiceShape;

  const base = Layer.mergeAll(
    Layer.succeed(ServerConfig, { stateDir: input.stateDir } as ServerConfigShape),
    ServerSettingsService.layerTest({
      uno: input.uno ?? { boxToken: "machine-token", boxId: 7 },
    } as never),
    Layer.succeed(ServerEnvironment, {
      getEnvironmentId: Effect.succeed("env-1"),
    } as never),
    Layer.effect(BrowserBridge, makeBrowserBridge({ token: "t", baseUrl: undefined })),
    Layer.succeed(ConnectorNotifyService, notify),
    Layer.mock(OrchestrationEngineService)({
      streamDomainEvents: Stream.fromPubSub(events),
      dispatch: (command, options) =>
        Effect.sync(() => {
          commands.push({ command, origin: options?.origin });
          return { sequence: 1 };
        }),
    }),
    Layer.mock(ProjectionSnapshotQuery)({
      getThreadShellById: (id) => {
        const thread = input.threads[id];
        return Effect.succeed(
          thread === undefined
            ? Option.none()
            : Option.some({
                id,
                archivedAt: null,
                handler: null,
                projectId: "project-1",
                hasPendingUserInput: false,
                ...thread,
              } as never),
        );
      },
      getThreadDetailById: () => Effect.succeed(Option.none()),
    }),
  );
  const layer = Layer.effectDiscard(
    makeHarnessAsks({ settlesItselfMs: 5, answerHereFirstMs: 5 }),
  ).pipe(
    Layer.provideMerge(Layer.effect(InboxService, makeInboxService())),
    Layer.provideMerge(
      Layer.effect(
        PersonAsks,
        makePersonAsks({
          fetchImpl: input.console.fetch,
          baseUrl: () => "https://console.example",
        }),
      ),
    ),
    Layer.provideMerge(base),
  );
  const context = await Effect.runPromise(Layer.buildWithScope(layer, scope));
  const run = <A, E>(
    effect: Effect.Effect<A, E, BrowserBridge | InboxService | PersonAsks>,
    signal?: AbortSignal,
  ): Promise<A> =>
    Effect.runPromise(
      effect.pipe(Effect.provideContext(context)),
      signal === undefined ? undefined : { signal },
    );

  const bridge = await run(BrowserBridge.asEffect());
  const inbox = await run(InboxService.asEffect());
  const asks = await run(PersonAsks.asEffect());
  const services = { inbox, notify, asks, answerHereFirstMs: input.answerHereFirstMs ?? 5 };
  if (input.windowOpen === true) {
    Effect.runFork(Stream.runDrain(bridge.stream).pipe(Scope.provide(scope)));
  }
  // The forked listeners subscribe before anything is published.
  await new Promise((resolve) => setTimeout(resolve, 20));

  return {
    bridge,
    inbox,
    asks,
    sent,
    retired,
    told,
    commands,
    replayed,
    /** A tool call that needs the person's Allow, the way http.ts asks; `signal` cuts it off. */
    ask: async (over: AskOverrides = {}, signal?: AbortSignal) => {
      const late: LateApprovalResult[] = [];
      let place: ApprovalPlace | null = null;
      const outcome = await run(
        askPersonApproval(
          {
            tool: "site_publish",
            title: "Publish the site",
            detail: "landing.example",
            sensitive: false,
            threadId: "thread-1",
            askerName: "Landing page",
            inboxSource: { kind: "agent", id: "thread-1" },
            replay: { tool: "site_publish", args: { path: "/site" }, cwd: "/work" },
            onQueued: (where) => {
              place = where;
            },
            onLate: (result) => Effect.sync(() => void late.push(result)),
            ...over,
          } as PersonApprovalInput,
          services,
        ),
        signal,
      );
      return { outcome, late, place: place as ApprovalPlace | null };
    },
    /** What the daemon does with the requests of its previous run. */
    restore: () =>
      run(
        restoreToolAsks({
          asks,
          services,
          chatIsOpen: (threadId) =>
            Effect.succeed((input.threads[threadId]?.archivedAt ?? null) === null),
          tell: (threadId, text) => Effect.sync(() => void told.push({ threadId, text })),
          replay: ({ replay }) =>
            Effect.sync(() => {
              replayed.push(replay);
              return input.replay?.(replay) ?? { kind: "done", text: "published" };
            }),
        }),
      ),
    publish: async (type: string, payload: unknown) => {
      await Effect.runPromise(
        PubSub.publish(events, { type, payload, metadata: {} } as unknown as OrchestrationEvent),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    },
    /** The person presses Allow on this computer. */
    allow: (requestId: string) =>
      Effect.runPromise(bridge.completeToolApprovalById({ requestId, approved: true })),
    decline: (requestId: string) =>
      Effect.runPromise(bridge.completeToolApprovalById({ requestId, approved: false })),
    openRequestId: () => asks.list()[0]?.key ?? "",
    unread: async () =>
      (await Effect.runPromise(inbox.snapshot)).items.filter((item) => item.readAt === null),
    /** Kill: nothing gets a chance to say goodbye. */
    stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

export const threadId = (id: string) => ThreadId.make(id);
