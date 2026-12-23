/**
 * Which question an answer is for. The bot service numbers every question of a
 * task; a button names its question in its value (`yes@card_12`), typed words
 * go with the number the person saw. The number is for the service only:
 * people see the button's label, never the value.
 *
 * An older service has no numbers: nothing is sent and nothing is cut then.
 *
 * @module uno2/questionNumber
 */
import type { BotChoiceCard, BotChoiceOption, BotInboxItem, BotTask } from "./types";

const NUMBERED = /@(card_[\w-]+)$/;
/** What goes back to the service or finds a card: never put into words. */
const NOT_SHOWN: ReadonlySet<string> = new Set([
  "id",
  "card_id",
  "question_id",
  "selected",
  "value",
]);

/**
 * No question was on screen: words begun then answer none, and the service
 * refuses them when the task asks something before they are sent.
 */
export const NO_QUESTION = "";

/** An answer without the number of its question. */
export function bareAnswer(answer: string): string {
  return answer.trim().replace(NUMBERED, "");
}

/** The question a card asks; one shown again keeps the number it had. */
export function questionOfCard(card: Pick<BotChoiceCard, "id" | "question_id">): string {
  return card.question_id ?? card.id;
}

/** The question these buttons answer, when the service named it. */
export function questionOfOptions(
  options: readonly BotChoiceOption[] | undefined,
): string | undefined {
  for (const option of options ?? []) {
    const number = NUMBERED.exec(option.value?.trim() ?? "")?.[1];
    if (number) return number;
  }
  return undefined;
}

/**
 * The question an Inbox row asks. A row without buttons comes without a number:
 * its task has one, as long as it still asks these very words.
 */
export function questionOfInboxItem(
  item: Pick<BotInboxItem, "question_id" | "options" | "summary">,
  task: BotTask | undefined,
): string | undefined {
  const named = item.question_id ?? questionOfOptions(item.options);
  if (named || task?.status !== "waiting_user") return named;
  return (task.waiting_question || task.summary) === item.summary ? task.question_id : undefined;
}

/** An answer as the person knows it: the label of its button, else the words. */
export function answerLabel(options: readonly BotChoiceOption[], answer: string): string {
  return options.find((option) => isAnswer(option, answer))?.label ?? bareAnswer(answer);
}

/** True when this answer is that button, whichever time its question was shown. */
export function isAnswer(option: BotChoiceOption, answer: string): boolean {
  const said = bareAnswer(answer);
  return said === option.label || said === bareAnswer(option.value?.trim() || option.label);
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

/**
 * What the service sent, with every numbered answer in it put into words: the
 * chat, a task's summary, its history. Button values stay as they came.
 */
export function answersInWords<T>(data: T): T {
  const labels = new Map<string, string>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!isRecord(node)) return;
    const { label, value } = node;
    if (typeof label === "string" && typeof value === "string" && NUMBERED.test(value.trim())) {
      labels.set(value.trim(), label);
    }
    Object.values(node).forEach(collect);
  };
  collect(data);
  // The longest first: `yes@card_1` is also the end of `not yes@card_1`.
  const answers = [...labels].toSorted((a, b) => b[0].length - a[0].length);

  const inWords = (text: string): string => {
    if (!text.includes("@card_")) return text;
    let words = text;
    for (const [answer, label] of answers) {
      // Not the start of a longer number: `card_1` in `card_12`.
      words = words
        .split(answer)
        .reduce((said, rest) => said + (/^[\w-]/.test(rest) ? answer : label) + rest);
    }
    return words.replace(NUMBERED, "");
  };
  const clean = (node: unknown): unknown => {
    if (typeof node === "string") return inWords(node);
    if (Array.isArray(node)) {
      const next = node.map(clean);
      return next.some((item, index) => item !== node[index]) ? next : node;
    }
    if (!isRecord(node)) return node;
    let next: Record<string, unknown> | null = null;
    for (const [key, value] of Object.entries(node)) {
      const said = NOT_SHOWN.has(key) ? value : clean(value);
      if (said !== value) (next ??= { ...node })[key] = said;
    }
    return next ?? node;
  };
  return clean(data) as T;
}

const REFUSED: Readonly<Record<string, string>> = {
  QUESTION_CLOSED: "This question is already closed.",
  QUESTION_CHANGED: "The task has a new question by now.",
  TASK_ALREADY_CLOSED: "This task is already finished.",
};

/**
 * The service took nothing: the question these words were for is over. Its own
 * words for the person, or null when the error is about something else.
 */
export function questionOver(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const http = /^(?:HTTP )?409(?::\s*([\s\S]*))?$/.exec(error.message);
  if (!http) return null;
  // The account's client keeps the whole answer beside a message it cuts short.
  let body: unknown = "body" in error ? error.body : undefined;
  if (!isRecord(body)) {
    try {
      body = JSON.parse(http[1] ?? "");
    } catch {
      return null;
    }
  }
  if (!isRecord(body) || typeof body["error"] !== "string") return null;
  const words = REFUSED[body["error"]];
  if (!words) return null;
  const { message } = body;
  // That one is worded for a log: it names the task by its id.
  const said = body["error"] !== "TASK_ALREADY_CLOSED" && typeof message === "string";
  return (said && message.trim()) || words;
}
