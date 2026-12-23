/**
 * {@link restoreToolAsks} with the daemon's real tools: once the daemon takes
 * commands again, the requests from before the restart come back.
 *
 * @module personAsks/restoreLive
 */
import { ThreadId } from "@t3tools/contracts";
import { Effect, Layer, Option } from "effect";

import { BrowserBridge } from "../browserBridge.ts";
import { ConnectorsService } from "../setupTools/ConnectorsService.ts";
import { InboxService } from "../inbox/InboxService.ts";
import { ConnectorNotifyService } from "../manager/Services/ConnectorNotify.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { tellChat } from "../personApproval.ts";
import { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
import { makeUnoWorkToolDeps } from "../unoWork/http.ts";
import { buildUnoWorkMcpServer, lateResultText, UnoWorkToolError } from "../unoWork/tools.ts";
import type { AskToolCall } from "./askStore.ts";
import { PersonAsks } from "./PersonAsks.ts";
import { allowOnly, restoreToolAsks, type ReplayResult } from "./restore.ts";

const errorText = (cause: unknown): string =>
  cause instanceof UnoWorkToolError ? cause.message : "the step could not be done.";

const makeRestore = Effect.gen(function* () {
  const asks = Option.getOrNull(yield* Effect.serviceOption(PersonAsks));
  if (asks === null) return;
  const startup = yield* ServerRuntimeStartup;
  const bridge = yield* BrowserBridge;
  const inbox = yield* InboxService;
  const notify = yield* ConnectorNotifyService;
  const projections = yield* ProjectionSnapshotQuery;
  const connectors = Option.getOrNull(yield* Effect.serviceOption(ConnectorsService));
  type ToolServices = Effect.Services<ReturnType<typeof makeUnoWorkToolDeps>>;
  const context = yield* Effect.context<ToolServices>();

  const replay = (input: {
    readonly threadId: string;
    readonly call: AskToolCall;
    readonly replay: NonNullable<AskToolCall["replay"]>;
  }): Effect.Effect<ReplayResult> =>
    Effect.gen(function* () {
      const { threadId } = input;
      const cwd = input.replay.cwd ?? undefined;
      const token = bridge.issueThreadToken({ threadId, ...(cwd ? { cwd } : {}) });
      const connected = connectors === null ? [] : yield* connectors.tools;
      const tool = buildUnoWorkMcpServer(connected, new Set()).tools.find(
        (one) => one.name === input.replay.tool,
      );
      if (token === null || tool === undefined) {
        return { kind: "failed", message: "this tool isn't available any more." } as const;
      }
      const deps = yield* makeUnoWorkToolDeps({ token, threadId, cwd });
      const allowed = allowOnly(input.call);
      return yield* tool
        .run({ ...deps, requestApproval: allowed.requestApproval }, input.replay.args)
        .pipe(
          Effect.map((result): ReplayResult => ({ kind: "done", text: lateResultText(result) })),
          Effect.catch((error) =>
            Effect.succeed<ReplayResult>(
              allowed.changed()
                ? { kind: "changed" }
                : { kind: "failed", message: errorText(error) },
            ),
          ),
        );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("person asks: an allowed call failed after a restart", { cause }).pipe(
          Effect.as<ReplayResult>({ kind: "failed", message: errorText(null) }),
        ),
      ),
      Effect.provideContext(context),
    );

  yield* startup.awaitCommandReady.pipe(
    Effect.andThen(
      restoreToolAsks({
        asks,
        services: { inbox, notify, asks },
        chatIsOpen: (threadId) =>
          projections.getThreadShellById(ThreadId.make(threadId)).pipe(
            Effect.map((shell) => Option.isSome(shell) && shell.value.archivedAt === null),
            // Can't tell: better to keep the request than to drop it.
            Effect.orElseSucceed(() => true),
          ),
        tell: (threadId, text) => tellChat(threadId, text).pipe(Effect.provideContext(context)),
        replay,
      }),
    ),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
});

export const PersonAsksRestoreLive = Layer.effectDiscard(makeRestore);
