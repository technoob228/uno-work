/**
 * Microthread Voice architecture for Bots (formerly Assistants, 0.0.208).
 *
 * Instead of running a single endlessly growing session that degrades through
 * compactions-of-compactions, each new bot turn runs as a fresh focused
 * microthread with a cache-friendly 3-layer prompt:
 *
 *   - Layer 0 (static, cacheable): Bot Voice dispatcher protocol.
 *   - Layer 1 (semi-static, cacheable, no volatile timestamps): persona/SOUL
 *     and distilled durable memory (`botMemoryStore.ts` + `MEMORY.md`).
 *   - Layer 2 (dynamic tail — strictly at the end): live active tasks board
 *     (focused child threads spawned by this bot), the last ~15 messages of
 *     the continuous conversation stream, and the new incoming message.
 *
 * The user still sees one seamless conversation stream in Uno Work and in
 * Telegram/Slack; all existing schedules, connectors, permissions and
 * harnesses (Claude, Antigravity, Codex, OpenCode, Uno AI, Hermes) keep
 * working without change.
 *
 * Kill switch: `UNO_WORK_BOT_MICROTHREAD=0`.
 *
 * @module assistants/botMicrothread
 */
import type { OrchestrationThreadShell } from "@t3tools/contracts";

import { chatStatus, isAssistantStartedChat } from "./assistantChats.ts";
import {
  distillBotMemoryTurn,
  formatBotMemoryLayer,
  readBotMemory,
  readLegacyMemoryMd,
  readLegacySoulMd,
  type BotMemoryFact,
} from "./botMemoryStore.ts";
import { readTeam } from "./teamStore.ts";

/** Recent conversation turns carried into Layer 2 of the microthread prompt. */
export const BOT_MICROTHREAD_RECENT_MESSAGES = 15;
/** Max characters per historical message in the microthread tail. */
export const BOT_MICROTHREAD_MSG_MAX_CHARS = 1_600;
/** Max child tasks shown on the live task board in Layer 2. */
export const BOT_MICROTHREAD_MAX_TASKS = 8;

export function botMicrothreadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.UNO_WORK_BOT_MICROTHREAD?.trim() !== "0";
}

export interface BotActiveTaskEntry {
  readonly id: string;
  readonly title: string;
  readonly status: "working" | "waiting" | "done" | "failed";
  readonly projectId: string;
  readonly updatedAt: string;
}

export interface BotStreamMessage {
  readonly id?: string;
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

/**
 * Whether this bot turn should reset the underlying harness session to a fresh
 * microthread instead of reusing the prior turn's accumulated context.
 *
 * A freshly prewarmed session with zero prior assistant replies is reused once
 * so first-message latency stays fast. Every subsequent turn starts a clean
 * microthread so the bot never accumulates stale context or compactions.
 */
export function shouldStartFreshBotMicrothread(input: {
  readonly isBotConversation: boolean;
  readonly hasActiveSession: boolean;
  readonly hasTurnInFlight?: boolean;
  readonly priorAssistantReplyCount: number;
  readonly env?: NodeJS.ProcessEnv;
}): boolean {
  if (!input.isBotConversation) return false;
  if (!botMicrothreadEnabled(input.env)) return false;
  if (!input.hasActiveSession) return false;
  if (input.hasTurnInFlight === true) return false;
  return input.priorAssistantReplyCount > 0;
}

/** Collects active and recent focused child tasks spawned by `botProjectId`. */
export function summarizeBotActiveTasks(
  threads: ReadonlyArray<OrchestrationThreadShell>,
  botProjectId: string,
  maxTasks = BOT_MICROTHREAD_MAX_TASKS,
): ReadonlyArray<BotActiveTaskEntry> {
  const projectByThread = new Map<string, string>();
  for (const thread of threads) {
    projectByThread.set(thread.id, thread.projectId);
  }
  const projectOf = (threadId: string) => projectByThread.get(threadId) ?? null;

  const matching: BotActiveTaskEntry[] = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    if (thread.projectId === botProjectId) continue;
    const spawnedHere =
      (thread.spawnedByThreadId !== null &&
        thread.spawnedByThreadId !== undefined &&
        projectOf(thread.spawnedByThreadId) === botProjectId) ||
      isAssistantStartedChat(thread, projectOf);
    if (!spawnedHere) continue;
    // Prefer tasks clearly linked to this bot when parent thread is known.
    if (
      thread.spawnedByThreadId !== null &&
      thread.spawnedByThreadId !== undefined &&
      projectOf(thread.spawnedByThreadId) !== null &&
      projectOf(thread.spawnedByThreadId) !== botProjectId
    ) {
      continue;
    }
    matching.push({
      id: thread.id,
      title: thread.title,
      status: chatStatus(thread),
      projectId: thread.projectId,
      updatedAt: thread.updatedAt,
    });
  }

  const rank = { working: 0, waiting: 1, failed: 2, done: 3 } as const;
  return matching
    .toSorted((a, b) => {
      if (rank[a.status] !== rank[b.status]) return rank[a.status] - rank[b.status];
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    })
    .slice(0, maxTasks);
}

function clipMessageText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= BOT_MICROTHREAD_MSG_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, BOT_MICROTHREAD_MSG_MAX_CHARS - 16)}\n[truncated]`;
}

/**
 * Builds the 3-layer cache-aligned prompt for a Bot Microthread Voice turn.
 * Static Layer 0 and semi-static Layer 1 come first (no volatile timestamps);
 * dynamic Layer 2 (task board, recent stream tail, new message) is strictly last.
 */
export function buildBotMicrothreadPrompt(input: {
  readonly botName: string;
  readonly soulMd?: string;
  readonly duties?: ReadonlyArray<string>;
  readonly memoryFacts: ReadonlyArray<BotMemoryFact>;
  readonly legacyMemoryMd?: string;
  readonly activeTasks: ReadonlyArray<BotActiveTaskEntry>;
  readonly recentMessages: ReadonlyArray<BotStreamMessage>;
  readonly currentMessageId?: string;
  readonly currentMessageText: string;
}): string {
  // Layer 0 — Static Voice Protocol (cache prefix)
  const layer0 = [
    `<bot_microthread_voice>`,
    `You are ${input.botName}, a Uno Work Bot operating in Microthread Voice mode.`,
    `Core rules:`,
    `- Reply concisely and directly for quick questions, planning, or status checks.`,
    `- For multi-step execution, coding, file editing, or research, dispatch a focused child task (chat_create / create_thread) with clear scope instead of doing heavy work inside Voice, then confirm in 1-2 lines. Finished tasks push their result back to you automatically.`,
    `- To refine, steer, or cancel a running child task, use chat_message on its thread id from the task board below.`,
    `- Never claim you started a task unless you actually called a task creation tool in this turn.`,
    `</bot_microthread_voice>`,
  ].join("\n");

  // Layer 1 — Semi-static Persona & Distilled Memory (cacheable, no timestamps)
  const layer1Parts: string[] = [];
  if (input.soulMd && input.soulMd.trim().length > 0) {
    layer1Parts.push(`Bot profile:\n${input.soulMd.trim()}`);
  }
  if (input.duties && input.duties.length > 0) {
    layer1Parts.push(`Duties:\n${input.duties.map((duty) => `- ${duty}`).join("\n")}`);
  }
  const memoryBlock = formatBotMemoryLayer(input.memoryFacts, input.legacyMemoryMd ?? "");
  if (memoryBlock.length > 0) {
    layer1Parts.push(memoryBlock);
  }
  const layer1 =
    layer1Parts.length > 0 ? `<bot_memory>\n${layer1Parts.join("\n\n")}\n</bot_memory>` : "";

  // Layer 2 — Dynamic Tail (strictly at the end)
  const layer2Parts: string[] = [];
  if (input.activeTasks.length > 0) {
    const taskLines = input.activeTasks.map(
      (task) => `- [${task.status}] ${task.title} (thread: ${task.id})`,
    );
    layer2Parts.push(`Active & recent tasks:\n${taskLines.join("\n")}`);
  }

  const priorMessages = input.recentMessages
    .filter((message) =>
      input.currentMessageId !== undefined ? message.id !== input.currentMessageId : true,
    )
    .slice(-BOT_MICROTHREAD_RECENT_MESSAGES);
  if (priorMessages.length > 0) {
    const historyLines = priorMessages.map((message) => {
      const speaker =
        message.role === "user" ? "User" : message.role === "assistant" ? input.botName : "System";
      return `${speaker}: ${clipMessageText(message.text)}`;
    });
    layer2Parts.push(`Recent conversation stream:\n${historyLines.join("\n")}`);
  }

  const layer2 =
    layer2Parts.length > 0 ? `<bot_context>\n${layer2Parts.join("\n\n")}\n</bot_context>` : "";

  return [layer0, layer1, layer2, input.currentMessageText.trim()]
    .filter((part) => part.length > 0)
    .join("\n\n");
}

/**
 * Loads bot persona/memory, distills the previous user message into durable
 * memory (idempotently per messageId), and builds the 3-layer microthread
 * Voice prompt for the incoming turn.
 */
export async function prepareBotMicrothreadTurn(input: {
  readonly stateDir: string;
  readonly botProjectId: string;
  readonly botTitle?: string;
  readonly workspaceRoot?: string | null;
  readonly shellThreads: ReadonlyArray<OrchestrationThreadShell>;
  readonly streamMessages: ReadonlyArray<BotStreamMessage>;
  readonly currentMessageId?: string;
  readonly currentMessageText: string;
  /**
   * People other than the owner write here: nothing they say is remembered —
   * the memory goes into the owner's own chats too.
   */
  readonly outsideText?: boolean;
}): Promise<string> {
  // Distill the most recent prior user message before this turn (idempotent by id).
  const priorUsers =
    input.outsideText === true
      ? []
      : input.streamMessages.filter(
          (msg) => msg.role === "user" && msg.id !== undefined && msg.id !== input.currentMessageId,
        );
  const lastPriorUser = priorUsers.at(-1);
  if (lastPriorUser?.id) {
    await distillBotMemoryTurn({
      stateDir: input.stateDir,
      projectId: input.botProjectId,
      messageId: lastPriorUser.id,
      userText: lastPriorUser.text,
    }).catch(() => undefined);
  }

  const [memory, legacyMemoryMd, soulMd, team] = await Promise.all([
    readBotMemory(input.stateDir, input.botProjectId).catch(() => ({
      version: 1 as const,
      lastDistilledMessageId: null,
      facts: [] as ReadonlyArray<BotMemoryFact>,
    })),
    readLegacyMemoryMd(input.workspaceRoot),
    readLegacySoulMd(input.workspaceRoot),
    readTeam(input.stateDir, input.botProjectId).catch(() => null),
  ]);

  const botName = team?.name?.trim() || input.botTitle?.trim() || "Uno";
  const duties = team?.duties ?? [];
  const activeTasks = summarizeBotActiveTasks(input.shellThreads, input.botProjectId);

  return buildBotMicrothreadPrompt({
    botName,
    soulMd,
    duties,
    memoryFacts: memory.facts,
    legacyMemoryMd,
    activeTasks,
    recentMessages: input.streamMessages,
    ...(input.currentMessageId !== undefined ? { currentMessageId: input.currentMessageId } : {}),
    currentMessageText: input.currentMessageText,
  });
}
