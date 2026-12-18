/**
 * Exact phrases → app commands, in Russian and English, with no model.
 *
 * A phrase is a command only when the WHOLE phrase is one (spec §4.9 rule а):
 * "сохрани" is a command, "и тогда мы сохраним отчёт" is text. Anything that
 * is not an exact command is not guessed at: in dictation it is text, outside
 * dictation it goes to the bot's brain.
 *
 * @module appCommands/commandGrammar
 */
import type { AppCommandId } from "@t3tools/shared/appCommands";

export interface MatchedCommand {
  readonly id: AppCommandId;
  readonly args: Readonly<Record<string, unknown>>;
}

export interface GrammarContext {
  /** Names of the person's bots (Cooper, Uno…), for "к Куперу" and rule (б). */
  readonly botNames?: readonly { readonly id: string; readonly name: string }[];
  /** Titles of recent documents, for "открой <имя>" (only an exact single match). */
  readonly recentDocs?: readonly { readonly id: string; readonly title: string }[];
  /**
   * Dictation into a document: a pause marks where a heading ends. Elsewhere (the
   * pill, a bot's chat) "Заголовок придумай для статьи" is a request, so a heading
   * needs a colon, a full stop or a dash right after the keyword.
   */
  readonly dictating?: boolean;
}

/** Lower case, ё → е, no quotes or end punctuation, single spaces. */
export function normalizePhrase(raw: string): string {
  return (
    raw
      .toLowerCase()
      // Speech-to-text writes a drawn-out or broken-off word with a hyphen: "отмени-и", "с- сохрани".
      .replace(/(\p{L})-\1+(?=$|[\s.,!?…])/gu, "$1")
      .replace(/(^|\s)\p{L}{1,3}-(?=\s)/gu, "$1")
      // …and glues a short command to the next word: "стоп-диктовка".
      .replace(/(^|\s)(стоп|stop)-(?=\p{L})/gu, "$1$2 ")
      .replace(/ё/g, "е")
      .replace(/[«»"“”„'`]/g, "")
      .replace(/[\s ]+/g, " ")
      .trim()
      .replace(/^[.,!?…:;—–-]+\s*/, "")
      .replace(/\s*[.,!?…;—–-]+$/, "")
      .trim()
  );
}

/** The phrase's own words for an argument (title, heading): keeps case, drops end punctuation. */
function cleanArgument(raw: string): string {
  return raw
    .replace(/[«»"“”„]/g, "")
    .replace(/[\s ]+/g, " ")
    .trim()
    .replace(/^[:,—–-]+\s*/, "")
    .replace(/\s*[.!?…;,]+$/, "")
    .trim();
}

function capitalize(text: string): string {
  return text.length === 0 ? text : text[0]!.toLocaleUpperCase() + text.slice(1);
}

// ---------------------------------------------------------------------------
// Names: "Купер" / "Куперу" / "Cooper" are the same bot.
// ---------------------------------------------------------------------------

const RU_TO_LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "i",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "i",
  ь: "",
  э: "e",
  ю: "u",
  я: "ia",
};

/** A rough sound key: "Cooper" and "Купер" both read `kuper`. */
export function soundKey(word: string): string {
  let latin = "";
  for (const char of word.toLowerCase().replace(/ё/g, "е")) {
    latin += RU_TO_LATIN[char] ?? char;
  }
  return latin
    .replace(/[^a-z0-9]/g, "")
    .replace(/ph/g, "f")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/q/g, "k")
    .replace(/w/g, "v")
    .replace(/x/g, "ks")
    .replace(/y/g, "i")
    .replace(/oo/g, "u")
    .replace(/ou/g, "u")
    .replace(/ee/g, "i")
    .replace(/(.)\1+/g, "$1");
}

/** Russian case endings a name takes ("к Куперу", "с Купером"). */
const RU_NAME_ENDINGS = ["om", "oi", "u", "a", "e", "i", "iu", "ia"];

function nameKeyMatches(spokenKey: string, nameKey: string): boolean {
  if (spokenKey.length === 0 || nameKey.length === 0) return false;
  if (spokenKey === nameKey) return true;
  // A final vowel of the name may be replaced by a case ending (Уно → Уну? rare) — keep it simple:
  for (const ending of RU_NAME_ENDINGS) {
    if (spokenKey === nameKey + ending) return true;
  }
  // "Neo" vs "neon": no — only exact keys and endings.
  return false;
}

export function findBotByName(
  spoken: string,
  bots: GrammarContext["botNames"],
): { readonly id: string; readonly name: string } | null {
  if (!bots || bots.length === 0) return null;
  const words = normalizePhrase(spoken).split(" ");
  if (words.length === 0 || words.length > 3) return null;
  const spokenKey = soundKey(words.join(""));
  const found = bots.filter((bot) => nameKeyMatches(spokenKey, soundKey(bot.name)));
  return found.length === 1 ? found[0]! : null;
}

// ---------------------------------------------------------------------------
// Fixed phrases.
// ---------------------------------------------------------------------------

function anyOf(phrases: readonly string[]): RegExp {
  return new RegExp(`^(?:${phrases.join("|")})$`, "u");
}

const DICTATE_ON = anyOf([
  "диктую",
  "диктовка",
  "начинаю диктовать",
  "начни диктовку",
  "включи диктовку",
  "буду диктовать",
  "dictate",
  "dictation",
  "start dictation",
  "start dictating",
  "i'm dictating",
  "im dictating",
]);
const DICTATE_OFF = anyOf([
  "стоп диктовка",
  "стоп диктовку",
  "конец диктовки",
  "хватит диктовать",
  "закончил диктовать",
  "закончила диктовать",
  "выключи диктовку",
  "stop dictation",
  "stop dictating",
  "end dictation",
  "dictation off",
]);
const NEW_PARAGRAPH = anyOf([
  "новый абзац",
  "следующий абзац",
  "с нового абзаца",
  "new paragraph",
  "next paragraph",
]);
const SAVE = anyOf([
  "сохрани",
  "сохранить",
  "сохрани документ",
  "сохрани версию",
  "сохрани ее",
  "сохрани это",
  "сохраняй",
  "save",
  "save it",
  "save the document",
  "save the doc",
  "save document",
  "save version",
]);
const UNDO = anyOf(["отмени", "отменить", "отмена", "отмени это", "undo", "undo that", "undo it"]);
const REDO = anyOf(["верни", "вернуть", "верни обратно", "повтори", "redo", "redo that"]);
const AS_TEXT = anyOf([
  "это текст",
  "это был текст",
  "напиши текстом",
  "that's text",
  "thats text",
  "as text",
]);
const STOP = anyOf(["стоп", "остановись", "хватит", "стой", "stop", "stop it", "stop that"]);
const CLOSE_PANEL = anyOf([
  "закрой панель",
  "закрыть панель",
  "спрячь панель",
  "убери панель",
  "close panel",
  "close the panel",
  "hide panel",
  "hide the panel",
]);
const OPEN_PANEL = anyOf([
  "открой панель",
  "покажи панель",
  "open panel",
  "open the panel",
  "show panel",
  "show the panel",
]);

const PLACES: ReadonlyArray<{ readonly place: string; readonly re: RegExp }> = [
  {
    place: "board",
    re: anyOf([
      "открой доску",
      "покажи доску",
      "доска",
      "к доске",
      "open board",
      "open the board",
      "show the board",
      "show board",
      "board",
    ]),
  },
  {
    place: "home",
    re: anyOf(["домой", "на главную", "открой главную", "главная", "go home", "open home", "home"]),
  },
  {
    place: "files",
    re: anyOf(["открой файлы", "покажи файлы", "файлы", "open files", "show files", "files"]),
  },
  {
    place: "apps",
    re: anyOf([
      "открой приложения",
      "покажи приложения",
      "приложения",
      "open apps",
      "show apps",
      "apps",
    ]),
  },
  {
    place: "settings",
    re: anyOf(["открой настройки", "настройки", "open settings", "settings"]),
  },
];

const NEW_DOC_RE =
  /^(?:новый документ|создай документ|создай новый документ|сделай документ|сделай новый документ|открой новый документ|new document|new doc|create a document|create a new document|create document|make a document|make a doc|make a new document|start a document|start a new document)(?:\s+(?:про|о|об|по|на тему|под названием|с названием|для|about|on|for|called|titled|named)\s+(.+)|\s*[:—–-]\s*(.+))?$/iu;

const HEADING_RE =
  /^(главный заголовок|заголовок первого уровня|заголовок второго уровня|заголовок третьего уровня|подзаголовок|заголовок|main heading|title|heading one|heading 1|heading two|heading 2|heading three|heading 3|subheading|sub heading|heading|header)(\s*[:,.—–-]\s*|\s+)(.+)$/iu;

/**
 * "Заголовок у статьи длинный" is a sentence about a heading, not a heading:
 * the word right after the keyword tells.
 */
const SENTENCE_GOES_ON = new Set([
  "у",
  "в",
  "во",
  "на",
  "это",
  "был",
  "была",
  "было",
  "были",
  "будет",
  "слишком",
  "не",
  "уже",
  "тоже",
  "мы",
  "is",
  "was",
  "of",
  "in",
  "on",
  "for",
  "should",
  "looks",
  "too",
  "needs",
  "has",
  "will",
]);

const DELETE_LAST_RE =
  /^(?:удали|удалить|сотри|стереть|убери)\s+(?:последнее|последнюю|последний)\s+(слово|предложение|абзац|фразу)$|^(?:delete|remove|erase|scratch)\s+(?:the\s+)?last\s+(word|sentence|paragraph)$/u;

const NAV_BOT_RE =
  /^(?:к|ко|открой|перейди к|переключись на|позови|go to|open|switch to|talk to)\s+(.+)$/u;

const OPEN_RE = /^(?:открой|открыть|open|go to)\s+(.+)$/u;

function headingLevel(word: string): number {
  const w = word.toLowerCase();
  if (w.includes("главный") || w.includes("первого") || w === "title" || /(one|1)$/.test(w))
    return 1;
  if (
    w.includes("подзаголовок") ||
    w.includes("третьего") ||
    w.startsWith("sub") ||
    /(three|3)$/.test(w)
  )
    return 3;
  return 2;
}

/**
 * Zones a spoken host may end with when the person did not say "точка"/"dot"
 * or "http": "открой README.md" is a file, never https://readme.md/. No zone that
 * is also a file or app extension (.app, .ai, .me, .md, .sh…).
 */
const KNOWN_ZONES = new Set([
  "com",
  "org",
  "net",
  "ru",
  "io",
  "dev",
  "co",
  "place",
  "xyz",
  "info",
  "tech",
  "site",
  "online",
  "store",
  "de",
  "fr",
  "uk",
  "us",
  "eu",
  "by",
  "kz",
  "ua",
]);

/**
 * "gmail точка com", "uno dot place", "gmail.com" → a host; null when it does not look
 * like one, or when it reads as a file name ("index.html", "package.json", "plan.md").
 */
export function spokenUrl(raw: string): string | null {
  const explicit = /\s(?:точка|dot)\s|^https?:\/\//i.test(raw.trim());
  const text = raw
    .toLowerCase()
    .replace(/\s+(?:точка|dot)\s+/g, ".")
    .replace(/\s+(?:слэш|слеш|slash)\s+/g, "/")
    .trim();
  if (/\s/.test(text)) return null;
  const withScheme = /^https?:\/\//.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(url.hostname)) return null;
    if (!explicit && !KNOWN_ZONES.has(url.hostname.split(".").at(-1)!)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The exact command this whole phrase is, or null. `context` resolves names
 * (bots, recent docs); without it those commands do not match.
 */
export function matchExactCommand(
  rawPhrase: string,
  context: GrammarContext = {},
): MatchedCommand | null {
  const phrase = normalizePhrase(rawPhrase);
  if (phrase.length === 0 || phrase.length > 160) return null;

  if (DICTATE_OFF.test(phrase)) return { id: "doc.dictate", args: { on: false } };
  if (DICTATE_ON.test(phrase)) return { id: "doc.dictate", args: { on: true } };
  if (NEW_PARAGRAPH.test(phrase)) return { id: "doc.new_paragraph", args: {} };
  if (SAVE.test(phrase)) return { id: "doc.mark_version", args: {} };
  if (UNDO.test(phrase)) return { id: "app.undo", args: {} };
  if (REDO.test(phrase)) return { id: "app.redo", args: {} };
  if (AS_TEXT.test(phrase)) return { id: "app.undo", args: { asText: true } };
  if (STOP.test(phrase)) return { id: "app.stop", args: {} };
  if (CLOSE_PANEL.test(phrase)) return { id: "panel.close", args: {} };
  if (OPEN_PANEL.test(phrase)) return { id: "panel.open", args: {} };
  for (const { place, re } of PLACES) {
    if (re.test(phrase)) return { id: "nav.open", args: { place } };
  }

  const deleteLast = DELETE_LAST_RE.exec(phrase);
  if (deleteLast) {
    const word = deleteLast[1] ?? deleteLast[2] ?? "";
    const unit =
      word === "слово" || word === "word"
        ? "word"
        : word === "абзац" || word === "paragraph"
          ? "paragraph"
          : "sentence";
    return { id: "doc.delete_last", args: { unit } };
  }

  // Arguments keep the person's own spelling: match on the raw phrase.
  const raw = rawPhrase
    .replace(/[\s ]+/g, " ")
    .trim()
    .replace(/^[«"“]+|[»"”]+$/g, "");
  const newDoc = NEW_DOC_RE.exec(raw);
  if (newDoc) {
    // "…по продажам и пришли мне": the request after the topic is the bot's (it gets the
    // whole phrase), not part of the title.
    const title = cleanArgument(
      (newDoc[1] ?? newDoc[2] ?? "").replace(
        /\s*,?\s+(?:и|а потом|потом|затем|and|then|and then)\s+(?:пришли|отправь|скинь|покажи|пошли|перешли|send|show|share|email|mail)(?=\s|$).*$/iu,
        "",
      ),
    );
    return { id: "doc.new", args: title ? { title: capitalize(title) } : {} };
  }
  const heading = HEADING_RE.exec(raw);
  if (heading && (context.dictating === true || /[:.—–-]/.test(heading[2] ?? ""))) {
    const text = cleanArgument(heading[3] ?? "");
    const words = text.split(" ");
    const reads =
      text.length > 0 && words.length <= 10 && !SENTENCE_GOES_ON.has(normalizePhrase(words[0]!));
    if (reads) {
      return {
        id: "doc.heading",
        args: { text: capitalize(text), level: headingLevel(heading[1]!) },
      };
    }
  }

  const navBot = NAV_BOT_RE.exec(phrase);
  if (navBot) {
    const bot = findBotByName(navBot[1]!, context.botNames);
    if (bot) return { id: "nav.bot", args: { bot: bot.id } };
  }

  const open = OPEN_RE.exec(phrase);
  if (open) {
    const target = open[1]!;
    // A document first: "открой plan.md" is the file, whatever its name looks like.
    const bare = (name: string) => normalizePhrase(name.replace(/\.(?:md|markdown|txt)$/i, ""));
    const docs = (context.recentDocs ?? []).filter((doc) => bare(doc.title) === bare(target));
    if (docs.length === 1) return { id: "doc.open", args: { doc: docs[0]!.id } };
    const url = spokenUrl(target);
    if (url) return { id: "browser.open", args: { url } };
  }

  return null;
}

/** Rule (б): "Уно, сократи этот абзац" — the phrase is for the bot. */
export function addressedBot(
  rawPhrase: string,
  bots: GrammarContext["botNames"],
): { readonly id: string; readonly rest: string } | null {
  if (!bots || bots.length === 0) return null;
  const match = /^\s*([\p{L}-]+)\s*[,:!]?\s+(.+)$/u.exec(rawPhrase);
  if (!match) return null;
  // A comma after the name is how speech-to-text writes an address; without it
  // ("Купер сказал…") it is just a sentence that starts with a name.
  if (!/^\s*[\p{L}-]+\s*[,:!]/u.test(rawPhrase)) return null;
  const key = soundKey(match[1]!);
  const bot = bots.find((candidate) => soundKey(candidate.name) === key);
  return bot ? { id: bot.id, rest: match[2]!.trim() } : null;
}

export type DictationPhraseKind =
  | { readonly kind: "command"; readonly command: MatchedCommand }
  | { readonly kind: "brain"; readonly botId: string | null; readonly text: string }
  | { readonly kind: "text" };

/**
 * What a finished phrase is during dictation (spec §4.9):
 * (а) the whole phrase, after a pause, is a command → command;
 * (б) it starts with a bot's name → the bot's brain;
 * (в) the quick-bar key was pressed once → the bot's brain;
 * everything else is text.
 */
export function classifyDictationPhrase(
  rawPhrase: string,
  options: {
    readonly context?: GrammarContext;
    /** Silence before the phrase ended, ms; a command needs ≥ 400. */
    readonly pauseAfterMs: number;
    readonly nextPhraseToBrain?: boolean;
  },
): DictationPhraseKind {
  if (options.nextPhraseToBrain) {
    return { kind: "brain", botId: null, text: rawPhrase.trim() };
  }
  const addressed = addressedBot(rawPhrase, options.context?.botNames);
  if (addressed) return { kind: "brain", botId: addressed.id, text: addressed.rest };
  if (options.pauseAfterMs >= COMMAND_PAUSE_MS) {
    const command = matchExactCommand(rawPhrase, { ...options.context, dictating: true });
    // In dictation, "open <bot>" or an address would end the dictation mid-text: only editing
    // commands, the dictation switch, undo, save, stop and the panel run without the brain.
    if (command && DICTATION_COMMANDS.has(command.id)) return { kind: "command", command };
  }
  return { kind: "text" };
}

export const COMMAND_PAUSE_MS = 400;

const DICTATION_COMMANDS = new Set<AppCommandId>([
  "doc.dictate",
  "doc.new_paragraph",
  "doc.heading",
  "doc.delete_last",
  "doc.mark_version",
  "app.undo",
  "app.redo",
  "app.stop",
  "panel.close",
]);
