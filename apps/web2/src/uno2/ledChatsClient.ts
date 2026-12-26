/**
 * The bots' client where a task is a chat the bot leads (`ledChats.ts`): the
 * press on its request goes to the chat's own computer, and words go into the
 * chat. The service's own way for them would start a second worker beside it.
 *
 * @module uno2/ledChatsClient
 */
import { PlainWordsError } from "./botErrorText";
import type { FluidBotsClient } from "./fluidBotsApi";
import {
  type ChatDecision,
  chatDecision,
  type ChatRequest,
  chatRequestOf,
  type LedChats,
  OPENS_THE_CHAT,
  questionOfPress,
} from "./ledChats";
import { bareAnswer } from "./questionNumber";
import type { BotTask, SendBotMessageInput, SendBotMessageResponse } from "./types";

export type AnswerChatRequest = (request: ChatRequest, decision: ChatDecision) => Promise<void>;

/** Loaded with the first press: it needs the computers this window is connected to. */
const onItsComputer: AnswerChatRequest = async (request, decision) =>
  (await import("./answerChatRequest")).answerChatRequest(request, decision);

/** The service hears of an answer from the chat's computer, a moment after the person has given it. */
const HEARD_EVERY_MS = 400;
const HEARD_TRIES = 8;
const sleep = (ms: number) => new Promise<void>((done) => void setTimeout(done, ms));

/** Buttons that are about the chat and answer nothing in it: the service has a way for them. */
const ABOUT_THE_CHAT = /^(?:open_thread_for|release_attached_thread|other_model:)/;

/** A request too long for its card has no Allow there, only the button of the service. */
const TOO_LONG = "It’s too long to show here. Open this chat under Chats to read it all and answer.";

const AGAIN = /^\/v1\/bots\/([^/]+)\/tasks\/([^/]+)\/(?:retry|reject)$/;

interface Told {
  readonly tell?: {
    readonly told?: boolean;
    readonly waits?: string;
    readonly over?: boolean;
  };
}

/** As the service refuses words to a question that is over (`questionOver`). */
function refused(code: "QUESTION_CLOSED" | "QUESTION_CHANGED"): Error {
  return new Error(`HTTP 409: ${JSON.stringify({ error: code })}`);
}

function commentIn(body: unknown): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const { comment } = JSON.parse(body) as { readonly comment?: unknown };
    return typeof comment === "string" ? comment.trim() || undefined : undefined;
  } catch {
    return undefined;
  }
}

export function withLedChats(
  client: FluidBotsClient,
  chats: LedChats,
  answer: AnswerChatRequest = onItsComputer,
  pause: (ms: number) => Promise<void> = sleep,
): FluidBotsClient {
  /** One request can be on the screen twice: in the chat and in the list of tasks. */
  const answered = new Set<string>();

  const press = async (
    botId: string,
    taskId: string,
    decision: ChatDecision,
    question: string | undefined,
  ): Promise<BotTask> => {
    const { task } = await client.getTask(botId, taskId);
    const request = chatRequestOf(task, question);
    if (!request || answered.has(request.requestId)) throw refused("QUESTION_CLOSED");
    answered.add(request.requestId);
    try {
      await answer(request, decision);
    } catch (error) {
      answered.delete(request.requestId);
      throw error;
    }
    // The screens read everything anew after a press: by then it is so for the service too.
    for (let tries = 0; tries < HEARD_TRIES; tries += 1) {
      await pause(HEARD_EVERY_MS);
      const now = await client.getTask(botId, taskId).catch(() => null);
      if (now && chatRequestOf(now.task, question)?.requestId !== request.requestId) {
        return now.task;
      }
    }
    return { ...task, status: "running" };
  };

  /** The quick bar sends a press as a message; null for any other message. */
  const pressed = async (
    botId: string,
    input: SendBotMessageInput,
  ): Promise<SendBotMessageResponse | null> => {
    if (input.card_id && bareAnswer(input.text) === OPENS_THE_CHAT) {
      throw new PlainWordsError(TOO_LONG);
    }
    const decision = input.card_id ? chatDecision(input.text) : null;
    if (!decision) return null;
    const taskId = chats.taskOfCard(input.card_id!);
    if (!taskId) throw refused("QUESTION_CLOSED");
    await press(botId, taskId, decision, questionOfPress(input.text));
    return { reply: null, spawned_tasks: [], steered_tasks: [taskId], memory_updates: [] };
  };

  /** False: the service can't pass them on, or the bot no longer leads that chat. */
  const tell = async (
    botId: string,
    taskId: string,
    words: { readonly text?: string | undefined; readonly question_id?: string | undefined },
  ): Promise<boolean> => {
    const { tell: result } =
      (await client.requestEndpoint?.<Told>(
        `/v1/bots/${encodeURIComponent(botId)}/handover-import`,
        { method: "POST", body: JSON.stringify({ tell: { task_id: taskId, ...words } }) },
      )) ?? {};
    if (result?.waits === "approval") {
      throw new PlainWordsError("This chat is waiting for your permission. Answer its card first.");
    }
    if (result?.over) throw refused("QUESTION_CHANGED");
    return result?.told === true;
  };

  return {
    ...client,
    async steerTask(botId, taskId, input) {
      const decision = input.cancel ? null : chatDecision(input.text);
      if (decision) return press(botId, taskId, decision, questionOfPress(input.text));
      const text = bareAnswer(input.text);
      if (!input.cancel && text === OPENS_THE_CHAT) throw new PlainWordsError(TOO_LONG);
      if (input.cancel || !text || !chats.leads(taskId) || ABOUT_THE_CHAT.test(text)) {
        return client.steerTask(botId, taskId, input);
      }
      const button = questionOfPress(input.text);
      const told = await tell(botId, taskId, { text, question_id: button ?? input.question_id });
      if (!told) {
        if (button) return client.steerTask(botId, taskId, input);
        await client.sendMessage(botId, { text });
      }
      return (await client.getTask(botId, taskId)).task;
    },
    async sendMessage(botId, input, options) {
      return (await pressed(botId, input)) ?? client.sendMessage(botId, input, options);
    },
    async sendMessageStream(botId, input, callbacks) {
      return (await pressed(botId, input)) ?? client.sendMessageStream(botId, input, callbacks);
    },
    ...(client.requestEndpoint
      ? {
          async requestEndpoint<T>(path: string, init?: RequestInit): Promise<T> {
            const [, bot, task] = AGAIN.exec(path) ?? [];
            const taskId = decodeURIComponent(task ?? "");
            if (bot && init?.method === "POST" && chats.leads(taskId)) {
              const text = commentIn(init.body);
              if (await tell(decodeURIComponent(bot), taskId, { text })) {
                return { mode: "steered" } as T;
              }
            }
            return client.requestEndpoint!<T>(path, init);
          },
        }
      : {}),
  };
}
