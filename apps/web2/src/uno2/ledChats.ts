/**
 * Chats a bot leads (`attached_thread` of a task), as this window answers them.
 *
 * When such a chat asks for permission, the bot service can only say so: the
 * button on its card opens the chat. Here the card gets the chat's own two
 * buttons, and a press goes from this window straight to the chat's computer,
 * the way the buttons in the chat do (`answerChatRequest.ts`). Nothing else
 * allows anything: no words, typed or spoken, not the bot and what it
 * remembers, and no button that some other card brings under the same value.
 *
 * What the person writes on the work of a chat goes into that chat.
 *
 * @module uno2/ledChats
 */
import { bareAnswer, isAnswer, questionOfOptions } from "./questionNumber";
import type { BotChoiceOption, BotTask, BotTaskAttachedThread } from "./types";

/** `meta.kind` of the service's card for such a request, and the value of its first button. */
const REQUEST_CARD = "attached_thread_approval";
export const OPENS_THE_CHAT = "open_thread_for_approval";

const PRESS = { accept: "allow_chat_request", decline: "deny_chat_request" } as const;
export type ChatDecision = keyof typeof PRESS;

/** The one request a press is for: only its own computer knows it by this number. */
export interface ChatRequest {
  readonly requestId: string;
  readonly threadId: string;
  readonly computerId: string;
  readonly boxId: number | null;
}

type LedChat = BotTaskAttachedThread & {
  readonly released_at?: string | undefined;
  readonly pending_approval_request_id?: string | undefined;
  readonly approval?: { readonly request_id?: string | undefined } | undefined;
};
/** A task as the service sends it when it is a chat. */
export type LedChatTask = BotTask & { readonly attached_thread?: LedChat | undefined };

type Fields = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** What the person has pressed under a request of a chat; null for any other answer. */
export function chatDecision(answer: string): ChatDecision | null {
  const said = bareAnswer(answer);
  if (said === PRESS.accept) return "accept";
  return said === PRESS.decline ? "decline" : null;
}

/** The question an answer names itself (`allow_chat_request@card_12`). */
export function questionOfPress(answer: string): string | undefined {
  return questionOfOptions([{ label: "", value: answer }]);
}

/**
 * The request a task waits with, when it still is the one that was pressed:
 * a chat may have gone on and asked for something else by then.
 */
export function chatRequestOf(task: LedChatTask, question: string | undefined): ChatRequest | null {
  const chat = task.attached_thread;
  const requestId = chat?.approval?.request_id ?? chat?.pending_approval_request_id;
  if (!chat || chat.released_at || !requestId || task.status !== "waiting_user") return null;
  if (!question || task.question_id !== question) return null;
  return {
    requestId,
    threadId: chat.thread_id,
    computerId: chat.computer_id,
    boxId: chat.box_id ?? null,
  };
}

/** The labels come with the request, in the person's language. */
function labelsOf(owner: Fields, options: readonly BotChoiceOption[]) {
  const attached = isRecord(owner.attached_thread) ? owner.attached_thread.approval : undefined;
  const said = isRecord(owner.meta) ? owner.meta : isRecord(attached) ? attached : {};
  const russian = /[а-яё]/i.test(options.map((option) => option.label).join(" "));
  return {
    accept: text(said.allow) || (russian ? "Разрешить" : "Allow"),
    decline: text(said.deny) || (russian ? "Не разрешать" : "Don’t allow"),
  };
}

function isOption(value: unknown): value is BotChoiceOption {
  return isRecord(value) && typeof value.label === "string";
}

/** The chat's own computer marks a cut with three dots, and only in a long line: `go test ./...` is whole. */
const CUT_BY_COMPUTER_FROM = 180;
const isCut = (words: string) =>
  words.endsWith("…") || (words.length >= CUT_BY_COMPUTER_FROM && words.endsWith("..."));

/** What the request itself says of it, on its card and in its task. */
function requestIn(owner: Fields): Fields {
  if (isRecord(owner.meta) && owner.meta.kind === REQUEST_CARD) return owner.meta;
  const chat = isRecord(owner.attached_thread) ? owner.attached_thread.approval : undefined;
  return isRecord(chat) ? chat : {};
}

/** A command cut short: nobody can allow what they don't see the end of. Of a file its name is said. */
function isCutShort(owner: Fields): boolean {
  if (text(requestIn(owner).tool).startsWith("file-")) return false;
  return isCut(text(owner.question) || text(owner.waiting_question) || text(owner.summary));
}

/** The whole of what a request is about, when it came beside words that were cut short. */
function wholeWords(owner: Fields): Fields {
  const key = text(owner.question) ? "question" : "waiting_question";
  const words = text(owner[key]);
  if (!isCut(words)) return owner;
  const detail = text(requestIn(owner).detail);
  const [title = ""] = words.split("\n", 1);
  const known = words.slice(title.length, -1).trim();
  if (!detail || isCut(detail) || !known || !detail.startsWith(known)) return owner;
  return { ...owner, [key]: `${title}\n${detail}` };
}

/** The buttons under one question: a request of a chat gets its two, the rest stay as they came. */
function buttonsOf(owner: Fields, list: readonly unknown[]): readonly unknown[] {
  if (!list.every(isOption)) return list;
  const options: readonly BotChoiceOption[] = list;
  const kind = isRecord(owner.meta) ? owner.meta.kind : undefined;
  const number = questionOfOptions(options);
  const isRequest =
    (kind === undefined || kind === REQUEST_CARD) &&
    options.some((option) => bareAnswer(option.value ?? "") === OPENS_THE_CHAT);
  if (isRequest && number && !isCutShort(owner)) {
    // Answered with one of the service's own buttons (Telegram, an older app): it reads as it was.
    const selected = text(owner.selected);
    if (selected && options.some((option) => isAnswer(option, selected))) return list;
    const labels = labelsOf(owner, options);
    return [
      { label: labels.accept, value: `${PRESS.accept}@${number}`, recommended: true },
      { label: labels.decline, value: `${PRESS.decline}@${number}` },
    ] satisfies readonly BotChoiceOption[];
  }
  // Only a request of a chat brings these values, whatever a card says: any other is its label.
  return options.some((option) => chatDecision(option.value ?? "") !== null)
    ? options.map(({ value, ...option }) =>
        chatDecision(value ?? "") === null && value !== undefined ? { ...option, value } : option,
      )
    : list;
}

/**
 * The answers a chat's question has in its own words come with the question
 * alone (`needs_you.action`): for the bot it stays an open one, that any words
 * answer. As buttons they stand wherever the question does.
 */
function buttonsOfQuestion(task: Fields): readonly unknown[] | undefined {
  if (task.waiting_options !== undefined || task.status !== "waiting_user") return undefined;
  const action = isRecord(task.needs_you) ? task.needs_you.action : undefined;
  const options = isRecord(action) ? action.options : undefined;
  return isRecord(task.attached_thread) && Array.isArray(options) && options.length > 0
    ? buttonsOf(task, options)
    : undefined;
}

/** What one window knows of the chats its bots lead, from what has passed through it. */
export class LedChats {
  /** Task → true while its chat asks for permission. */
  readonly #asks = new Map<string, boolean>();
  readonly #taskOfCard = new Map<string, string>();

  /** The task is a chat: words for it go there. */
  leads(taskId: string): boolean {
    return this.#asks.has(taskId);
  }

  asksPermission(taskId: string): boolean {
    return this.#asks.get(taskId) === true;
  }

  /** The task behind the card of a request, for a press that names only the card. */
  taskOfCard(cardId: string): string | undefined {
    return this.#taskOfCard.get(cardId);
  }

  /** What the service sent, with the buttons a request can be answered by. */
  withButtons<T>(data: T): T {
    return this.#walk(data) as T;
  }

  #walk(node: unknown): unknown {
    if (Array.isArray(node)) {
      const next = node.map((item) => this.#walk(item));
      return next.some((item, index) => item !== node[index]) ? next : node;
    }
    if (!isRecord(node)) return node;
    this.#remember(node);
    const whole = wholeWords(node);
    let next: Record<string, unknown> | null = whole === node ? null : { ...whole };
    for (const [key, value] of Object.entries(node)) {
      const said =
        (key === "options" || key === "waiting_options") && Array.isArray(value)
          ? buttonsOf(whole, value)
          : this.#walk(value);
      if (said !== value) (next ??= { ...node })[key] = said;
    }
    const buttons = buttonsOfQuestion(node);
    return buttons ? { ...(next ?? node), waiting_options: buttons } : (next ?? node);
  }

  #remember(node: Fields): void {
    const { id, attached_thread: chat, meta } = node;
    if (typeof id !== "string") return;
    if (isRecord(chat) && typeof chat.thread_id === "string") {
      if (chat.released_at) this.#asks.delete(id);
      else this.#asks.set(id, node.status === "waiting_user" && isRecord(chat.approval));
    } else if (isRecord(meta) && meta.kind === REQUEST_CARD && typeof node.task_id === "string") {
      this.#taskOfCard.set(id, node.task_id);
    }
  }
}
