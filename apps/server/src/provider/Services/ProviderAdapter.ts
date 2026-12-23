/**
 * ProviderAdapter - Provider-specific runtime adapter contract.
 *
 * Defines the provider-native session/protocol operations that `ProviderService`
 * routes to after resolving the target provider. Implementations should focus
 * on provider behavior only and avoid cross-provider orchestration concerns.
 *
 * @module ProviderAdapter
 */
import type {
  ApprovalRequestId,
  ProviderApprovalDecision,
  ProviderDriverKind,
  ProviderUserInputAnswers,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ThreadId,
  ProviderTurnStartResult,
  TurnId,
} from "@t3tools/contracts";
import type { Effect } from "effect";
import type { Stream } from "effect";

import type { ProviderAdapterRequestError } from "../Errors.ts";
import type { HarnessSandboxPlan } from "../../sandbox/harnessSandbox.ts";
import type { CommandGuardPlan } from "./CommandGuardPolicy.ts";
import type { ComputerWorkspacePlan } from "./ComputerWorkspacePolicy.ts";

export type ProviderSessionModelSwitchMode = "in-session" | "unsupported";

export interface ProviderAdapterCapabilities {
  /**
   * Declares whether changing the model on an existing session is supported.
   */
  readonly sessionModelSwitch: ProviderSessionModelSwitchMode;
  /**
   * Sessions of this adapter share one harness process (OpenCode shared
   * server), so stopping one of them frees no memory. Default: a process per
   * session. Read by the live-harness cap (`harnessBudget.ts`).
   */
  readonly sharesProcessAcrossSessions?: boolean;
  /**
   * The adapter spawns its harness inside the assistant sandbox when
   * `startSession` gets a `harnessSandbox` plan (sandbox/harnessSandbox.ts).
   * Absent: a restricted assistant's chat on this harness is refused, never
   * run open (`ProviderService`).
   */
  readonly harnessSandbox?: boolean;
  /**
   * The adapter can run a chat whose project is on the person's own computer
   * (`computerWorkspace` in `startSession`): it switches its own shell and file
   * tools off and points the agent at the `workspace_*` tools. Absent: such a
   * chat is refused on this harness (`ProviderService`).
   */
  readonly computerWorkspace?: boolean;
  /**
   * The adapter holds a chat to the rules of the person's computer by code
   * (`commandGuard` in `startSession`: ssh, deploys, push, sudo, installs and
   * secrets refused before they run, in every mode). Absent: such a chat —
   * started at a cloud chat's request — is refused on this harness.
   */
  readonly commandGuard?: boolean;
  /**
   * `sendTurn` keeps a message until the turn before it is over, and says by
   * `handOver` when the agent gets it. Absent: the agent gets it at once.
   */
  readonly holdsMessages?: boolean;
}

/**
 * What `ProviderService` hands an adapter's `startSession`: the validated
 * input, plus — for a restricted assistant's chat — the sandbox the harness
 * must run in. Server-internal; clients never send it.
 */
export type ProviderAdapterStartSessionInput = ProviderSessionStartInput & {
  readonly harnessSandbox?: HarnessSandboxPlan;
  /** The chat's project is this folder on the person's computer (ComputerWorkspacePolicy). */
  readonly computerWorkspace?: ComputerWorkspacePlan;
  /** The chat is held to the rules of this computer (CommandGuardPolicy). */
  readonly commandGuard?: CommandGuardPlan;
};

export interface ProviderThreadTurnSnapshot {
  readonly id: TurnId;
  readonly items: ReadonlyArray<unknown>;
}

export interface ProviderThreadSnapshot {
  readonly threadId: ThreadId;
  readonly turns: ReadonlyArray<ProviderThreadTurnSnapshot>;
}

export interface ProviderAdapterShape<TError> {
  /**
   * Provider kind implemented by this adapter.
   */
  readonly provider: ProviderDriverKind;
  readonly capabilities: ProviderAdapterCapabilities;

  /**
   * Start a provider-backed session.
   */
  readonly startSession: (
    input: ProviderAdapterStartSessionInput,
  ) => Effect.Effect<ProviderSession, TError>;

  /**
   * Send a turn to an active provider session.
   *
   * `startNextSession` is for an adapter that keeps a message waiting for the
   * turn before it: when the agent dies in that turn, the message goes to the
   * next session. False: the person pressed Stop or closed the chat meanwhile.
   * `handOver` (`holdsMessages`) runs right before the agent gets the message;
   * it fails when the message must not go any more.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
    startNextSession?: Effect.Effect<boolean, ProviderAdapterRequestError>,
    handOver?: Effect.Effect<void, ProviderAdapterRequestError>,
  ) => Effect.Effect<ProviderTurnStartResult, TError>;

  /**
   * Interrupt an active turn.
   */
  readonly interruptTurn: (threadId: ThreadId, turnId?: TurnId) => Effect.Effect<void, TError>;

  /**
   * Respond to an interactive approval request.
   */
  readonly respondToRequest: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Effect.Effect<void, TError>;

  /**
   * Respond to a structured user-input request.
   */
  readonly respondToUserInput: (
    threadId: ThreadId,
    requestId: ApprovalRequestId,
    answers: ProviderUserInputAnswers,
  ) => Effect.Effect<void, TError>;

  /**
   * Stop one provider session. `replaced`: the chat goes on in a new one, so
   * the turn that runs says it was cut off, and the messages that wait here
   * (`holdsMessages`) go there.
   */
  readonly stopSession: (threadId: ThreadId, replaced?: boolean) => Effect.Effect<void, TError>;

  /**
   * List currently active provider sessions for this adapter.
   */
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /**
   * Check whether this adapter owns an active session id.
   */
  readonly hasSession: (threadId: ThreadId) => Effect.Effect<boolean>;

  /**
   * Read a provider thread snapshot.
   */
  readonly readThread: (threadId: ThreadId) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Roll back a provider thread by N turns.
   */
  readonly rollbackThread: (
    threadId: ThreadId,
    numTurns: number,
  ) => Effect.Effect<ProviderThreadSnapshot, TError>;

  /**
   * Stop all sessions owned by this adapter.
   */
  readonly stopAll: () => Effect.Effect<void, TError>;

  /**
   * Canonical runtime event stream emitted by this adapter.
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;
}
