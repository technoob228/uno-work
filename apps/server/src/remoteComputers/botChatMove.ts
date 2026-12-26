/**
 * A chat a bot leads has stopped at the limit of its subscription, and goes on
 * with another one signed in on this computer: the same chat, the same folder,
 * the new agent gets what was said and done (`agentSwitchForTurn`). Which
 * subscription is next is the bot's to decide, by the person's rules; here it
 * is only done, or refused.
 *
 * The bot learns that this computer can do it from `limit` of its `error`
 * event, and asks for it with `answers.move_*` of an ordinary `send_message`.
 *
 * @module remoteComputers/botChatMove
 */
import * as crypto from "node:crypto";

import {
  CommandId,
  MessageId,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationThreadShell,
  type ServerProvider,
  type ServerSettings,
  ThreadId,
} from "@t3tools/contracts";
import { thinkingOf, thinkingOption } from "@t3tools/shared/assistantMemory";
import { isPlanLimitText } from "@t3tools/shared/planLimitRules";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { deriveAgentThreadStatus } from "../agentThreads/logic.ts";
import { isReadyForChat, offeredModel } from "../manager/personRouting.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import { BOT_MOVE_ORIGIN_COMPONENT, isWithinReach } from "../orchestration/threadHandler.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { resolveModel } from "../provider/autoBootstrapModelSelection.ts";

/** The makers of subscriptions as the bot names them, and the agents here that run on each. */
const DRIVERS: Readonly<Record<string, ReadonlyArray<string>>> = {
  claude: ["claudeAgent"],
  codex: ["codex"],
  antigravity: ["antigravity", "gemini"],
  gemini: ["antigravity", "gemini"],
};

/** Null: an agent without a subscription a bot knows. */
export function harnessOfDriver(driver: string | null | undefined): string | null {
  if (driver === "claudeAgent") return "claude";
  if (driver === "codex") return "codex";
  return driver === "antigravity" || driver === "gemini" ? "antigravity" : null;
}

/** Sign-ins with an account that has a plan, by agent: the names the agents report. */
const ACCOUNT_SIGN_INS: Readonly<Record<string, ReadonlySet<string>>> = {
  codex: new Set(["chatgpt", "chatgptAuthTokens"]),
  antigravity: new Set(["google-file", "google-keyring"]),
  gemini: new Set(["oauth-personal"]),
};

/**
 * Signed in with a subscription. A key, a cloud project and Uno AI are paid by
 * the message, and what nobody can name may be: a chat is never moved there.
 */
export const hasSubscription = (provider: ServerProvider): boolean => {
  const { status, type } = provider.auth;
  if (status !== "authenticated" || type === undefined) return false;
  // Claude Code names the plan itself: Pro, Max, Team…
  if (provider.driver === "claudeAgent") return type !== "apiKey" && type !== "unoAi";
  return ACCOUNT_SIGN_INS[provider.driver]?.has(type) === true;
};

const isTheirOwn = (provider: ServerProvider): boolean =>
  hasSubscription(provider) && isReadyForChat(provider);

/** Is there anybody here a chat of this agent could go on with? */
export const canGoElsewhere = (driver: string, providers: ReadonlyArray<ServerProvider>): boolean =>
  providers.some(
    (provider) =>
      isTheirOwn(provider) && harnessOfDriver(provider.driver) !== harnessOfDriver(driver),
  );

export interface ChatMove {
  readonly harness: string;
  readonly model: string | undefined;
  readonly effort: string | undefined;
  /** A chat the led one has started; absent: the led one itself. */
  readonly chat: string | undefined;
}

/** What `answers` of a `send_message` ask for; null: an ordinary message. */
export function moveAsked(answers: unknown): ChatMove | null {
  if (typeof answers !== "object" || answers === null) return null;
  const word = (key: string): string | undefined => {
    const value = (answers as Record<string, unknown>)[key];
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
  };
  const harness = word("move_harness");
  return harness === undefined
    ? null
    : { harness, model: word("move_model"), effort: word("move_effort"), chat: word("move_chat") };
}

/** Who takes the chat and with which model; null: nobody here can. */
export function selectionForMove(
  move: ChatMove,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  for (const driver of DRIVERS[move.harness.toLowerCase()] ?? []) {
    const ready = providers.filter((entry) => entry.driver === driver && isTheirOwn(entry));
    // The computer's main sign-in first, then a second account.
    const provider = ready.find((entry) => entry.instanceId === driver) ?? ready[0];
    if (provider === undefined) continue;
    const model =
      move.model === undefined ? resolveModel(provider) : offeredModel(provider, move.model);
    if (model === null) continue;
    const level = thinkingOf(move.effort ?? "");
    const option = level === null ? null : thinkingOption(provider.driver, level);
    return {
      instanceId: provider.instanceId,
      model,
      ...(option === null ? {} : { options: [option] }),
    };
  }
  return null;
}

/** The chat stands at its limit now: Codex says so as an error, Claude Code as a short last answer. */
export function standsAtLimit(
  shell: Pick<OrchestrationThreadShell, "session">,
  messages: ReadonlyArray<Pick<OrchestrationMessage, "role" | "text">>,
): boolean {
  if (isPlanLimitText(shell.session?.lastError)) return true;
  const last = messages.at(-1);
  return last?.role === "assistant" && isPlanLimitText(last.text);
}

type Projections = Pick<ProjectionSnapshotQueryShape, "getThreadShellById" | "getThreadDetailById">;

/** Chats that start chats that start chats: looked up this far. */
const MAX_DEPTH = 8;

/** The chats above this one on this computer, the nearest first. */
export const startersOf = (
  projections: Pick<Projections, "getThreadShellById">,
  shell: OrchestrationThreadShell,
): Effect.Effect<ReadonlyArray<OrchestrationThreadShell>> =>
  Effect.gen(function* () {
    const above: Array<OrchestrationThreadShell> = [];
    const seen = new Set<string>([shell.id]);
    let next = shell.spawnedByThreadId ?? null;
    while (next !== null && !seen.has(next) && above.length < MAX_DEPTH) {
      seen.add(next);
      const starter = yield* projections
        .getThreadShellById(next)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(starter)) break;
      above.push(starter.value);
      next = starter.value.spawnedByThreadId ?? null;
    }
    return above;
  });

export type ChatMoveOutcome =
  | { readonly kind: "moved"; readonly threadId: string; readonly messageId: string }
  | { readonly kind: "busy" }
  /** `turnId`: the step it stands at. */
  | { readonly kind: "cannot"; readonly why: string; readonly turnId: string | null };

/**
 * `root` is led by the bot that asks: the caller has checked it. The same
 * `correlationId` moves a chat once, however often it is asked.
 */
export const moveChat = (input: {
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly projections: Projections;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly root: OrchestrationThreadShell;
  readonly move: ChatMove;
  readonly text: string;
  readonly botId: string;
  readonly correlationId: string;
  readonly nowIso: string;
}) =>
  Effect.gen(function* () {
    const { engine, projections, root, move } = input;
    let shell = root;
    const cannot = (why: string): ChatMoveOutcome => ({
      kind: "cannot",
      why,
      turnId: shell.latestTurn?.turnId ?? null,
    });
    if (move.chat !== undefined && move.chat !== root.id) {
      const found = yield* projections
        .getThreadShellById(ThreadId.make(move.chat))
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(found) || found.value.archivedAt !== null) return cannot("no such chat");
      shell = found.value;
      const above = yield* startersOf(projections, shell);
      if (!above.some((starter) => starter.id === root.id)) return cannot("not its chat");
      if (!isWithinReach(shell, above, root.id)) return cannot("it is not the bot's");
    }
    const detail = yield* projections
      .getThreadDetailById(shell.id)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const messages = Option.isSome(detail) ? detail.value.messages : [];
    const id = `bot-move:${crypto
      .createHash("sha256")
      .update(`${shell.id}|${input.correlationId}`)
      .digest("hex")
      .slice(0, 32)}`;
    const moved: ChatMoveOutcome = { kind: "moved", threadId: shell.id, messageId: id };
    if (messages.some((message) => message.id === id)) return moved;
    if (deriveAgentThreadStatus(shell) === "running") return { kind: "busy" } as const;
    if (shell.hasPendingUserInput || shell.hasPendingApprovals) return cannot("it asks something");
    if (!standsAtLimit(shell, messages)) return cannot("not at its limit");
    const selection = selectionForMove(move, input.providers);
    if (selection === null) return cannot("not signed in here");
    if (selection.instanceId === (shell.session?.providerInstanceId ?? null)) {
      return cannot("the same subscription");
    }
    const origin =
      shell.id === root.id
        ? systemCommandOrigin("bot-handed", `bot:${input.botId} move`)
        : systemCommandOrigin(BOT_MOVE_ORIGIN_COMPONENT, `bot:${input.botId}`);
    // What waited for the limit ends with this turn (PlanResumeService).
    yield* engine.dispatch(
      {
        type: "thread.turn.start",
        commandId: CommandId.make(id),
        threadId: shell.id,
        message: {
          messageId: MessageId.make(id),
          role: "user",
          text: input.text,
          attachments: [],
        },
        modelSelection: selection,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        createdAt: input.nowIso,
      },
      { origin },
    );
    yield* engine
      .dispatch(
        {
          type: "thread.meta.update",
          commandId: CommandId.make(`${id}:model`),
          threadId: shell.id,
          modelSelection: selection,
        },
        { origin },
      )
      .pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("bot-move: the chat's next turn is still on the old model", { cause }),
        ),
      );
    return moved;
  });

interface ModelChoice {
  readonly payload: string;
  readonly metadata: string;
}

/** Is it what new chats of this project start with, by the person's settings? With nothing set there: not known, no. */
export function usualModel(
  settings: ServerSettings,
  projectId: string,
  providers: ReadonlyArray<ServerProvider>,
): (selection: { readonly instanceId?: string; readonly model?: string }) => boolean {
  const own = resolveProjectSettings(settings, projectId).settings.defaultModelSelection;
  // The same model has several names: "opus" is the newest Opus.
  const named = (instanceId: string, model: string) => {
    const provider = providers.find((entry) => entry.instanceId === instanceId);
    return provider === undefined ? model : offeredModel(provider, model);
  };
  return ({ instanceId, model }) =>
    own != null &&
    model !== undefined &&
    own.instanceId === instanceId &&
    named(instanceId, own.model) === named(instanceId, model);
}

/**
 * Has the person chosen the model of this chat themselves? They changed it
 * last, or began the chat with another one than theirs is by default. A new
 * thinking level of the same model is no choice.
 */
export function chosenByPerson(
  rows: ReadonlyArray<ModelChoice>,
  isUsual: ReturnType<typeof usualModel>,
): boolean {
  let model: string | null = null;
  // Nothing is written of how it began: asked rather than done over their head.
  let byPerson = true;
  for (const row of rows) {
    const selection = (
      JSON.parse(row.payload) as { modelSelection?: { instanceId?: string; model?: string } }
    ).modelSelection;
    if (selection === undefined || selection === null) continue;
    const next = `${selection.instanceId}|${selection.model}`;
    if (next !== model) {
      const { origin } = JSON.parse(row.metadata) as { origin?: { kind?: string } };
      const theirs = origin === undefined || origin.kind === "connector";
      byPerson = theirs && (model !== null || !isUsual(selection));
    }
    model = next;
  }
  return byPerson;
}

/** Read only when a chat stands at its limit. */
export const readChosenByPerson = (
  sql: SqlClient.SqlClient,
  threadId: string,
  isUsual: ReturnType<typeof usualModel>,
) =>
  sql<ModelChoice>`
    SELECT payload_json AS "payload", metadata_json AS "metadata"
    FROM orchestration_events
    WHERE aggregate_kind = 'thread'
      AND stream_id = ${threadId}
      AND event_type IN ('thread.created', 'thread.meta-updated')
    ORDER BY sequence
  `.pipe(
    Effect.map((rows) => chosenByPerson(rows, isUsual)),
    // Not known: asked rather than done over their head.
    Effect.catchCause(() => Effect.succeed(true)),
  );
