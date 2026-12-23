import * as Crypto from "node:crypto";

import { CommandId, isAssistantProjectId } from "@t3tools/contracts";
import { Duration, Effect, Layer, Option, Schedule } from "effect";

import {
  SESSION_REAPER_ORIGIN_COMPONENT,
  systemCommandOrigin,
} from "../../orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { PERSON_HOLD_MS } from "../../personAsks/holdTime.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderSessionDirectory } from "../Services/ProviderSessionDirectory.ts";
import {
  ProviderSessionReaper,
  type ProviderSessionReaperShape,
} from "../Services/ProviderSessionReaper.ts";
import { ProviderService } from "../Services/ProviderService.ts";
import { currentHarnessBudget } from "../harnessBudget.ts";
import { getSessionActivity, lastActivityMs } from "../sessionActivity.ts";

const DEFAULT_INACTIVITY_THRESHOLD_MS = 30 * 60 * 1000;
const DEFAULT_ACTIVE_TURN_THRESHOLD_MS = 2 * 60 * 60 * 1000;
const DEFAULT_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/** One of an assistant's conversations, not a work chat it started. */
const isAssistantConversationShell = (thread: {
  readonly projectId: string;
  readonly assistantRole?: string | null | undefined;
  readonly spawnedByThreadId?: string | null | undefined;
}) =>
  isAssistantProjectId(thread.projectId) &&
  thread.assistantRole !== "spawned" &&
  (thread.spawnedByThreadId ?? null) === null;

const serverCommandId = (tag: string): CommandId =>
  CommandId.make(`server:${tag}:${Crypto.randomUUID()}`);

export interface ProviderSessionReaperLiveOptions {
  readonly inactivityThresholdMs?: number;
  /** For the assistant's conversations; never below `inactivityThresholdMs`. */
  readonly assistantInactivityThresholdMs?: number;
  readonly activeTurnThresholdMs?: number;
  /** For a turn that waits for the person's answer; never below `activeTurnThresholdMs`. */
  readonly personWaitThresholdMs?: number;
  readonly sweepIntervalMs?: number;
}

const makeProviderSessionReaper = (options?: ProviderSessionReaperLiveOptions) =>
  Effect.gen(function* () {
    const providerService = yield* ProviderService;
    const directory = yield* ProviderSessionDirectory;
    const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
    const orchestrationEngine = yield* OrchestrationEngineService;

    const inactivityThresholdMs = Math.max(
      1,
      options?.inactivityThresholdMs ?? DEFAULT_INACTIVITY_THRESHOLD_MS,
    );
    const assistantInactivityThresholdMs = Math.max(
      inactivityThresholdMs,
      options?.assistantInactivityThresholdMs ?? inactivityThresholdMs,
    );
    const activeTurnThresholdMs = Math.max(
      1,
      options?.activeTurnThresholdMs ?? DEFAULT_ACTIVE_TURN_THRESHOLD_MS,
    );
    const personWaitThresholdMs = options?.personWaitThresholdMs ?? PERSON_HOLD_MS;
    const sweepIntervalMs = Math.max(1, options?.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);

    const sweep = Effect.gen(function* () {
      const bindings = yield* directory.listBindings();
      const now = Date.now();
      let reapedCount = 0;

      for (const binding of bindings) {
        if (binding.status === "stopped") {
          continue;
        }

        const lastSeenMs = Date.parse(binding.lastSeenAt);
        if (Number.isNaN(lastSeenMs)) {
          yield* Effect.logWarning("provider.session.reaper.invalid-last-seen", {
            threadId: binding.threadId,
            provider: binding.provider,
            lastSeenAt: binding.lastSeenAt,
          });
          continue;
        }

        // Idle time counts from the later of the person's last message and
        // the agent's last event: a turn that ran for an hour is not idle the
        // moment it ends, and the 2-hour limit below is for silence, not for
        // a long piece of work.
        const activity = getSessionActivity(binding.threadId, now);
        const idleDurationMs = now - lastActivityMs(lastSeenMs, activity);
        if (idleDurationMs < inactivityThresholdMs) {
          continue;
        }

        // Stopping the harness kills its background tasks (`run_in_background`,
        // `Monitor`) and nothing would wake the agent when they finish.
        if (activity.backgroundTaskCount > 0) {
          yield* Effect.logDebug("provider.session.reaper.skipped-background-tasks", {
            threadId: binding.threadId,
            backgroundTaskCount: activity.backgroundTaskCount,
            idleDurationMs,
          });
          continue;
        }

        const thread = yield* projectionSnapshotQuery
          .getThreadShellById(binding.threadId)
          .pipe(Effect.map(Option.getOrUndefined));
        if (thread?.session?.activeTurnId != null) {
          // Silent because it waits for the person: they have a day for it.
          const waitsForPerson = thread.hasPendingApprovals || thread.hasPendingUserInput;
          const silenceLimitMs = waitsForPerson
            ? Math.max(activeTurnThresholdMs, personWaitThresholdMs)
            : activeTurnThresholdMs;
          if (idleDurationMs < silenceLimitMs) {
            yield* Effect.logDebug("provider.session.reaper.skipped-active-turn", {
              threadId: binding.threadId,
              activeTurnId: thread.session.activeTurnId,
              idleDurationMs,
            });
            continue;
          }

          const activeTurnId = thread.session.activeTurnId;
          const createdAt = new Date(now).toISOString();
          const detail = `Provider turn timed out after ${Math.round(
            idleDurationMs / 60_000,
          )} minutes without activity.`;
          yield* providerService.stopSession({ threadId: binding.threadId }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("provider.session.reaper.active-turn-stop-failed", {
                threadId: binding.threadId,
                provider: binding.provider,
                activeTurnId,
                idleDurationMs,
                cause,
              }),
            ),
          );
          yield* orchestrationEngine
            .dispatch(
              {
                type: "thread.turn.interrupt",
                commandId: serverCommandId("provider-active-turn-timeout-interrupt"),
                threadId: binding.threadId,
                turnId: activeTurnId,
                createdAt,
              },
              // Without it this reads as the person pressing Stop.
              { origin: systemCommandOrigin(SESSION_REAPER_ORIGIN_COMPONENT, "turn timed out") },
            )
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("provider.session.reaper.active-turn-interrupt-dispatch-failed", {
                  threadId: binding.threadId,
                  activeTurnId,
                  error,
                }),
              ),
            );
          yield* orchestrationEngine
            .dispatch({
              type: "thread.session.set",
              commandId: serverCommandId("provider-active-turn-timeout-session"),
              threadId: binding.threadId,
              session: {
                ...thread.session,
                status: "error",
                activeTurnId: null,
                lastError: detail,
                lastErrorClass: "transport_error",
                updatedAt: createdAt,
              },
              createdAt,
            })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("provider.session.reaper.active-turn-session-dispatch-failed", {
                  threadId: binding.threadId,
                  activeTurnId,
                  error,
                }),
              ),
            );
          yield* Effect.logInfo("provider.session.reaper.active-turn-timed-out", {
            threadId: binding.threadId,
            provider: binding.provider,
            activeTurnId,
            idleDurationMs,
            activeTurnThresholdMs: silenceLimitMs,
          });
          reapedCount += 1;
          continue;
        }

        // The assistant's other conversations (a Telegram/Slack chat, a
        // desktop one) are answered from a warm harness for longer: the next
        // message would otherwise pay the cold start. The live-harness cap
        // still evicts them first when the machine needs the slot.
        if (
          thread !== undefined &&
          isAssistantConversationShell(thread) &&
          idleDurationMs < assistantInactivityThresholdMs
        ) {
          continue;
        }

        // The pinned Uno chat keeps its harness up (it is started ahead of
        // the first message, manager/assistantPrewarm.ts): reaping it would
        // put the ~4 s cold start back on the next message. On a clone of a
        // memory snapshot the clock also jumps forward by hours, so every
        // idle binding looks stale right after restore.
        if (thread?.assistantRole === "chat") {
          continue;
        }

        const reaped = yield* providerService.stopSession({ threadId: binding.threadId }).pipe(
          Effect.tap(() =>
            Effect.logInfo("provider.session.reaped", {
              threadId: binding.threadId,
              provider: binding.provider,
              idleDurationMs,
              reason: "inactivity_threshold",
            }),
          ),
          Effect.as(true),
          Effect.catchCause((cause) =>
            Effect.logWarning("provider.session.reaper.stop-failed", {
              threadId: binding.threadId,
              provider: binding.provider,
              idleDurationMs,
              cause,
            }).pipe(Effect.as(false)),
          ),
        );

        if (reaped) {
          reapedCount += 1;
        }
      }

      if (reapedCount > 0) {
        yield* Effect.logInfo("provider.session.reaper.sweep-complete", {
          reapedCount,
          totalBindings: bindings.length,
        });
      }
    });

    const start: ProviderSessionReaperShape["start"] = () =>
      Effect.gen(function* () {
        yield* Effect.forkScoped(
          sweep.pipe(
            Effect.catch((error: unknown) =>
              Effect.logWarning("provider.session.reaper.sweep-failed", {
                error,
              }),
            ),
            Effect.catchDefect((defect: unknown) =>
              Effect.logWarning("provider.session.reaper.sweep-defect", {
                defect,
              }),
            ),
            Effect.repeat(Schedule.spaced(Duration.millis(sweepIntervalMs))),
          ),
        );

        yield* Effect.logInfo("provider.session.reaper.started", {
          inactivityThresholdMs,
          activeTurnThresholdMs,
          sweepIntervalMs,
        });
      });

    return {
      start,
    } satisfies ProviderSessionReaperShape;
  });

export const makeProviderSessionReaperLive = (options?: ProviderSessionReaperLiveOptions) =>
  Layer.effect(ProviderSessionReaper, makeProviderSessionReaper(options));

/**
 * The live reaper: idle threshold and sweep interval follow the machine's
 * harness budget (5 min on ≤4 GB machines, 15 min otherwise; the assistant's
 * conversations 15 / 60 min; see
 * `harnessBudget.ts`). A stopped session resumes on the thread's next message.
 */
export const ProviderSessionReaperLive = Layer.unwrap(
  Effect.sync(() => {
    const budget = currentHarnessBudget();
    return makeProviderSessionReaperLive({
      inactivityThresholdMs: budget.inactivityThresholdMs,
      assistantInactivityThresholdMs: budget.assistantInactivityThresholdMs,
      sweepIntervalMs: budget.sweepIntervalMs,
    });
  }),
);
