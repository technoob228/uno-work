/**
 * How a turn and a session of an ACP agent end when the agent doesn't say so.
 * Shared by every adapter that drives an agent over ACP (AcpAgentAdapter,
 * Hermes, Cursor).
 *
 * @module acpTurnEnds
 */
import type { ThreadId } from "@t3tools/contracts";
import { Cause, Deferred, Effect, Option, Schema } from "effect";

import { ProviderAdapterRequestError, ProviderAdapterSessionClosedError } from "../Errors.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";

/** Done when the session is over: with the reason when the agent ended by itself. */
export type SessionEnded = Deferred.Deferred<string | undefined>;

/**
 * The words of an agent's JSON-RPC error. The ACP client turns an error
 * answer to `session/prompt` into a defect carrying only its message, and
 * some agents put an API's whole JSON body there — Gemini CLI 0.70 answers a
 * refused key with `{"error":{"message":"{\n \"error\": {\"message\":
 * \"API key not valid…\"…`. Unwraps such JSON down to the innermost message.
 */
export function agentErrorText(defect: unknown): string {
  // Grok CLI answers a refused key with a bare "Internal error" and the
  // words in `data.message` ("API error (status 400 Bad Request): …
  // Incorrect API key provided…", seen live 23.11.2026).
  const data =
    typeof defect === "object" && defect !== null && "data" in defect
      ? (defect as { data: unknown }).data
      : undefined;
  const dataMessage =
    typeof data === "string"
      ? data
      : typeof data === "object" && data !== null && "message" in data
        ? (data as { message: unknown }).message
        : undefined;
  let text =
    typeof dataMessage === "string" && dataMessage.trim()
      ? dataMessage
      : defect instanceof Error
        ? defect.message
        : typeof defect === "object" && defect !== null && "message" in defect
          ? String((defect as { message: unknown }).message)
          : String(defect);
  for (let depth = 0; depth < 4; depth += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      break;
    }
    if (typeof parsed !== "object" || parsed === null) break;
    const record = parsed as { error?: unknown; message?: unknown };
    const inner =
      typeof record.error === "object" && record.error !== null
        ? (record.error as { message?: unknown }).message
        : record.message;
    if (typeof inner !== "string") break;
    text = inner;
  }
  return text.trim() || "The agent failed without a message.";
}

export function withStderr(detail: string, stderr: string): string {
  const tail = stderr.trim().split("\n").slice(-12).join("\n").trim();
  return tail.length > 0 ? `${detail}\n\nAgent stderr (last lines):\n${tail}` : detail;
}

const isSessionClosed = Schema.is(ProviderAdapterSessionClosedError);
const isRequestError = Schema.is(ProviderAdapterRequestError);

/** Why a turn failed, in the agent's own words. */
export function turnFailureText(cause: Cause.Cause<unknown>): string {
  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) {
      const { error } = reason;
      if (isRequestError(error)) return error.detail.trim() || error.message;
      return agentErrorText(isSessionClosed(error) ? (error.cause ?? error) : error);
    }
    if (Cause.isDieReason(reason)) return agentErrorText(reason.defect);
  }
  return "The agent stopped in the middle of the turn.";
}

/**
 * Runs a turn that has said `turn.started` to its end. From then on a failure
 * is the turn's own, told as its `turn.completed`: a failed `sendTurn` means
 * "no agent has taken this message", and the chat would keep the started turn
 * "working" for ever.
 *
 * A session that ends takes the turn with it (ProviderService closes the turn,
 * openTurns.ts): waiting for the answer of an agent that is gone would hold
 * every later message of the chat.
 */
export const runStartedTurn = <A, E>(input: {
  readonly run: Effect.Effect<A, E>;
  readonly sessionEnded: SessionEnded;
  readonly result: () => A;
  readonly fail: (errorMessage: string) => Effect.Effect<void>;
}): Effect.Effect<A> =>
  Effect.raceFirst(
    input.run.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          // The agent died: its session is about to say why, with what it
          // printed last, and that ends the turn.
          const died = cause.reasons.some(
            (reason) => Cause.isFailReason(reason) && isSessionClosed(reason.error),
          );
          const told =
            died &&
            Option.isSome(
              yield* Deferred.await(input.sessionEnded).pipe(Effect.timeoutOption("2 seconds")),
            );
          if (!told) yield* input.fail(turnFailureText(cause));
          return input.result();
        }),
      ),
    ),
    Deferred.await(input.sessionEnded).pipe(Effect.map(input.result)),
  );

/**
 * The agent died, in a turn or at rest: its session ends with it, and the next
 * message starts a new one (resumed). A dead session used to stay "ready", and
 * every later message waited for it or failed. Run it outside the session's
 * scope: ending the session closes that.
 */
export const endSessionWithAgent = (input: {
  readonly acp: Pick<AcpSessionRuntimeShape, "awaitTermination">;
  readonly sessionEnded: SessionEnded;
  readonly agent: string;
  readonly threadId: ThreadId;
  readonly stderr?: () => string;
  readonly end: (reason: string) => Effect.Effect<void>;
}): Effect.Effect<void> =>
  input.acp.awaitTermination.pipe(
    Effect.raceFirst(Effect.as(Deferred.await(input.sessionEnded), undefined)),
    Effect.flatMap((error) => {
      if (error === undefined) return Effect.void;
      const reason = withStderr(
        `${input.agent} stopped: ${error.message}`,
        input.stderr?.() ?? "",
      );
      return Effect.logWarning("acp agent ended by itself").pipe(
        Effect.annotateLogs({ agent: input.agent, threadId: input.threadId, reason }),
        Effect.andThen(input.end(reason)),
      );
    }),
  );
