/**
 * The Later list of a bot: everything said to it that no task picked up, plus
 * what the person put aside. Kept as one Markdown checklist in the bot's cloud
 * docs, so it is the same on every device, the bot can read and extend it, and
 * a person can edit it by hand. A line the app didn't write is still an item.
 *
 * @module uno2/laterList.logic
 */
import { extractSentFiles } from "./botMessageFiles";
import { parseUserMessageAttachments } from "./botStreamState";
import { repeatsPersonal } from "./personalMessage";
import type { BotMessage } from "./types";

export const LATER_DOC_ID = "later";
export const LATER_DOC_TITLE = "Later";
const LATER_DOC_HEADER = "# Later\n\nThings said in the chat that wait for their turn.\n";

const DAY_MS = 86_400_000;
/** Messages older than this are history, not something just dropped into the chat. */
export const CAPTURE_WINDOW_MS = 3 * DAY_MS;
/** A crossed-out item stays longer than the window, so its message isn't captured again. */
const KEEP_DONE_MS = 14 * DAY_MS;
const NO_REPLY_MS = 10 * 60_000;
const MAX_ITEM_CHARS = 2_000;
/** The bot service takes 256 KB per doc. */
export const MAX_DOC_BYTES = 240 * 1024;

export interface LaterItem {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
  readonly at: string;
  /** What the person added to it afterwards. */
  readonly notes: readonly string[];
  /** Set when the item is a task put aside, not words. */
  readonly taskId?: string;
}

const ITEM_RE = /^\s*[-*]\s+\[([ xX])\]\s+(.*)$/;
const META_RE = /\s*<!--\s*later\s+([^>]*?)\s*-->\s*$/;
const NOTE_RE = /^\s{2,}[-*]\s+(.*)$/;

function hash(text: string): string {
  let value = 5381;
  for (let i = 0; i < text.length; i += 1) value = ((value * 33) ^ text.charCodeAt(i)) >>> 0;
  return value.toString(36);
}

/** One line, and nothing in it can close or fake the item's own marker. */
function oneLine(text: string): string {
  return text
    .replace(/<!--|-->/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ITEM_CHARS);
}

export function parseLater(content: string): readonly LaterItem[] {
  const items: { -readonly [K in keyof LaterItem]: LaterItem[K] }[] = [];
  const seen = new Set<string>();
  for (const line of content.split("\n")) {
    const item = ITEM_RE.exec(line);
    if (item && !/^\s{2,}/.test(line)) {
      const body = item[2]!;
      const meta = Object.fromEntries(
        (META_RE.exec(body)?.[1] ?? "").split(/\s+/).flatMap((pair) => {
          const at = pair.indexOf("=");
          return at > 0 ? [[pair.slice(0, at), pair.slice(at + 1)]] : [];
        }),
      ) as Record<string, string>;
      const text = body.replace(META_RE, "").trim();
      if (!text) continue;
      const id = meta["id"] || `h${hash(text)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        text,
        done: item[1] !== " ",
        at: meta["at"] ?? "",
        notes: [],
        ...(meta["task"] ? { taskId: meta["task"] } : {}),
      });
      continue;
    }
    const note = NOTE_RE.exec(line);
    const last = items.at(-1);
    if (note?.[1]?.trim() && last) last.notes = [...last.notes, note[1].trim()];
  }
  return items;
}

/** Everything in the doc that isn't the list itself (someone's own text) is kept above it. */
function freeText(content: string): string {
  const kept: string[] = [];
  let inItem = false;
  for (const line of content.split("\n")) {
    if (ITEM_RE.test(line) && !/^\s{2,}/.test(line)) {
      inItem = true;
      continue;
    }
    if (inItem && NOTE_RE.test(line)) continue;
    if (line.trim()) inItem = false;
    kept.push(line);
  }
  return kept
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function serializeLater(
  items: readonly LaterItem[],
  options: { readonly previous?: string; readonly now: number },
): string {
  const kept = items.filter((item) => {
    if (!item.done) return true;
    const at = Date.parse(item.at);
    return Number.isFinite(at) && options.now - at < KEEP_DONE_MS;
  });
  const lines = kept.map((item) => {
    const meta = [
      `id=${item.id}`,
      item.at ? `at=${item.at}` : null,
      item.taskId ? `task=${item.taskId}` : null,
    ].filter(Boolean);
    return [
      `- [${item.done ? "x" : " "}] ${oneLine(item.text)} <!-- later ${meta.join(" ")} -->`,
      ...item.notes.map((note) => `  - ${oneLine(note)}`),
    ].join("\n");
  });
  const head = freeText(options.previous ?? "") || LATER_DOC_HEADER.trim();
  return `${head}\n\n${lines.join("\n")}\n`;
}

/** Adds what isn't there yet (by id); an item already crossed out stays crossed out. */
export function addLater(
  items: readonly LaterItem[],
  added: readonly LaterItem[],
): readonly LaterItem[] {
  const known = new Set(items.map((item) => item.id));
  const fresh = added.filter((item) => !known.has(item.id));
  return fresh.length > 0 ? [...fresh, ...items] : items;
}

const SMALL_TALK_RE =
  /^(?:ok(?:ay)?|yes|no|thanks?|thank you|hi|hello|hey|great|cool|continue|go on|да|нет|ок(?:ей)?|ага|угу|спасибо|привет|хорошо|отлично|супер|класс|продолжай|давай|понял[а]?|понятно|ясно)(?=$|[\s,.!…])/i;

/** Is this message something to do, not small talk or a question answered on the spot? */
export function isWish(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length < 20) return false;
  if (SMALL_TALK_RE.test(clean) && clean.length < 60) return false;
  return !/\?[\s)"»]*$/.test(clean) || clean.length > 400;
}

const FILLER = "(?:(?:а|и|ну|так|слушай|пожалуйста|and|so|please)[\\s,]+)*";
/** Asks for words, not for work: "расскажи…", "tell me…", "посмотри … и скажи…". */
const TELL_RE = new RegExp(
  `^${FILLER}(?:(?:расскажи|скажи|подскажи|объясни|назови|перечисли|ответь|tell|explain|answer)(?=[\\s,:]|$)|(?:посмотри|глянь|look|check)(?=\\s).*\\s(?:скажи|расскажи|ответь|tell|say)(?=[\\s,:]|$))`,
  "i",
);
/** A question typed or dictated without its question mark. */
const ASKS_RE = new RegExp(
  `^${FILLER}(?:что|кто|где|почему|зачем|сколько|как(?:ой|ая|ое|ие)|what|who|where|why|which)\\s[^,]*$`,
  "i",
);

/** How to answer, not what to do: "ничего не меняй", "коротко", "just the answer". */
const LIMIT_RE =
  /^(?:пока\s|только\s|please\s|just\s)*(?:(?:ничего|код|файлы)\s+не\s+(?:меняй|трогай|правь|делай)|не\s+(?:меняй|трогай)\s+ничего|(?:do not|don't)\s+(?:change|touch|edit)\s+anything|коротко|кратко|одной фразой|in one (?:line|sentence)|the answer)[\s.!…]*$/i;

/** It asks and nothing in it is work; one sentence with work makes it a wish. */
export function isAsk(text: string): boolean {
  const sentences = (text.replace(/\s+/g, " ").match(/[^.!?…]+[.!?…]*/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter((sentence) => /[\p{L}\p{N}]/u.test(sentence));
  const asks = (sentence: string) =>
    sentence.endsWith("?") ||
    TELL_RE.test(sentence) ||
    ASKS_RE.test(sentence.replace(/[.!…]+$/, ""));
  return (
    sentences.some(asks) &&
    sentences.every((sentence) => asks(sentence) || LIMIT_RE.test(sentence))
  );
}

/**
 * Messages of the person that no task picked up: neither the message nor the
 * replies to it carry a task, and the bot has answered (or never did). Words
 * from the Quick Bar are left out: it does things itself and only then writes
 * them here, so "Start now" would do them twice. `since`: when the list began
 * on this device; what was said before it has long been dealt with.
 */
export function wishesWithoutTask(
  messages: readonly BotMessage[],
  options: { readonly now: number; readonly since: number },
): readonly LaterItem[] {
  const found: LaterItem[] = [];
  const ordered = messages.toSorted((a, b) => a.seq - b.seq);
  for (const [index, message] of ordered.entries()) {
    if (message.sender !== "user" || !Number.isFinite(message.seq) || message.seq <= 0) continue;
    // The list is kept in the cloud: what was read on the person's computer stays out of it.
    if (message.private || repeatsPersonal(message.text, messages)) continue;
    const at = Date.parse(message.created_at);
    if (!Number.isFinite(at) || at < options.since) continue;
    if (options.now - at > CAPTURE_WINDOW_MS || message.surface === "quick") continue;
    // The words say what it is; files and pictures that went with them don't turn a question into work.
    const words = extractSentFiles(parseUserMessageAttachments(message.text).text).text;
    if ((message.task_ids?.length ?? 0) > 0 || !isWish(words)) continue;
    // A reply to the bot's own question belongs to that question.
    if (ordered[index - 1]?.cards?.some((card) => card.kind === "choice")) continue;
    let answered = false;
    let handled = false;
    for (const next of ordered.slice(index + 1)) {
      if (next.sender === "user") break;
      if (next.sender !== "bot") continue;
      if ((next.task_ids?.length ?? 0) > 0 || (next.blocks?.length ?? 0) > 0) handled = true;
      if (next.cards?.length) handled = true;
      if (!next.interim) answered = true;
    }
    if (handled || (!answered && options.now - at < NO_REPLY_MS)) continue;
    // A question the bot has answered is over, wherever its question mark stands.
    if (answered && isAsk(words)) continue;
    found.push({
      id: `m${message.seq}`,
      text: oneLine(message.text),
      done: false,
      at: message.created_at,
      notes: [],
    });
  }
  return found.toReversed();
}

/** What the bot is told when the person starts an item: the words and every note. */
export function laterMessage(item: LaterItem): string {
  return [item.text, ...item.notes].join("\n\n");
}
