/**
 * "Create this bot" in a bot's conversation: another bot has prepared a name, a role and a project; the bot
 * itself is created here, by the person's press, under their own sign-in.
 *
 * The card is text from a bot, so nothing on it is taken at its word: the question and the buttons are the
 * app's own, projects are looked up in the account's own list, and whatever else the card asks for
 * (computers, connections, keys) is neither shown nor sent. The computers are the account's own list, as for any
 * new bot of the owner, and the person can take each off. What the card shows is exactly what goes out.
 *
 * @module components/uno2/preparedBot.logic
 */
import { AccountHttpError, AccountSignInRequiredError } from "../../account/unoAccount";
import {
  isFluidBotsAuthRequiredError,
  isFluidBotsConnectingError,
} from "../../uno2/fluidBotsClient";
import type { CloudProject } from "../../uno2/projectStoreClient";
import type { BotChoiceCard, BotProfile, CreateBotInput } from "../../uno2/types";
import { ownComputersAccess, type WorkComputerPolicyRecord } from "../../uno2/workComputersPolicy";

export const CREATE_BOT_CARD = "create_bot";

/** Uno's own cloud; the person's connected computers go next to it by name. */
const CLOUD_ONLY: readonly string[] = ["ephemeral", "spark"];

export type CardLang = "ru" | "en";

export interface PreparedBot {
  readonly lang: CardLang;
  readonly name: string;
  readonly role: string;
  readonly instruction: string;
  /** What the card asks for, not yet looked up. */
  readonly askedProjects: readonly string[];
}

export interface PreparedProjects {
  /** The account's own projects, with the account's own titles. */
  readonly found: ReadonlyArray<{ readonly ref: string; readonly title: string }>;
  /** Asked for, but not among the account's projects: shown as such, never sent. */
  readonly unknown: readonly string[];
}

/** One visible line: no line breaks, no invisible or direction-changing characters. */
const oneLine = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
        .trim()
        .slice(0, max)
        .trim()
    : "";

const paragraphs = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .split("\n")
        .map((line) => oneLine(line, max))
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, max)
    : "";

export function preparedBot(card: BotChoiceCard): PreparedBot | null {
  if (card.meta?.kind !== CREATE_BOT_CARD || !card.meta.bot) return null;
  const { bot } = card.meta;
  const name = oneLine(bot.name, 40);
  if (!name) return null;
  const lang: CardLang = /[а-яё]/i.test(`${card.question} ${bot.role ?? ""}`) ? "ru" : "en";
  const asked = Array.isArray(bot.projects) ? bot.projects : [];
  return {
    lang,
    name,
    role: oneLine(bot.role, 120) || (lang === "ru" ? "Помощник" : "Assistant"),
    instruction: paragraphs(bot.instruction, 2000),
    // "All projects" is the person's own choice in the bot's settings, never a card's.
    askedProjects: [
      ...new Set(asked.map((ref) => oneLine(ref, 64)).filter((ref) => ref !== "" && ref !== "*")),
    ],
  };
}

/** `account` is null when the list can't be read here: then no project is confirmed. */
export function projectsOf(
  bot: PreparedBot,
  account: ReadonlyArray<Pick<CloudProject, "ref" | "title" | "team">> | null,
): PreparedProjects {
  const own = new Map((account ?? []).filter((p) => p.team === null).map((p) => [p.ref, p.title]));
  return {
    found: bot.askedProjects.flatMap((ref) => {
      const title = own.get(ref);
      return title === undefined ? [] : [{ ref, title }];
    }),
    unknown: bot.askedProjects.filter((ref) => !own.has(ref)),
  };
}

const nameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[^\p{L}\p{N}]+/gu, "");

const isWholeHomeFolder = (folder: string) => {
  const trimmed = folder.trim();
  return trimmed === "~" || trimmed === "~/";
};

/** One of the person's own computers: that the bot reads there, and in which folders. */
export function computerText(
  lang: CardLang,
  computer: Pick<WorkComputerPolicyRecord, "name" | "botExecEnabled" | "botAllowedFolders">,
): { readonly label: string; readonly folders: string } {
  const text = CARD_TEXT[lang];
  const folders = computer.botExecEnabled ? computer.botAllowedFolders : [];
  if (folders.length === 0) {
    return {
      label: text.readsOn(oneLine(computer.name, 60)),
      folders: text.noFolders,
    };
  }
  if (folders.length === 1 && isWholeHomeFolder(folders[0]!)) {
    return {
      label: text.readsOn(oneLine(computer.name, 60)),
      folders: text.wholeHomeOpen,
    };
  }
  const shown = folders.map((folder) =>
    isWholeHomeFolder(folder) ? text.wholeHome : oneLine(folder, 200),
  );
  return {
    label: text.readsOn(oneLine(computer.name, 60)),
    folders: text.openFolders(shown.join(", ")),
  };
}

export function botNamed<T extends Pick<BotProfile, "name">>(
  bots: readonly T[],
  name: string,
): T | undefined {
  const key = nameKey(name);
  return bots.find((bot) => bot.name === name || (key !== "" && nameKey(bot.name) === key));
}

/** What goes to the account. Two presses make one bot: the card's id is the key. */
export function createInputOf(
  card: Pick<BotChoiceCard, "id">,
  bot: PreparedBot,
  projects: PreparedProjects,
  defaults: Pick<CreateBotInput, "emoji" | "routing_rules">,
  computers: readonly Pick<WorkComputerPolicyRecord, "id">[] = [],
): CreateBotInput {
  const own = ownComputersAccess(computers);
  return {
    ...defaults,
    name: bot.name,
    role: bot.role,
    ...(bot.instruction ? { instruction: bot.instruction } : {}),
    projects: projects.found.map((project) => project.ref),
    allowed_computers: [...CLOUD_ONLY, ...own.allowed_computers],
    ...(own.personal_mac_ids.length > 0 ? { personal_mac_ids: own.personal_mac_ids } : {}),
    connectors: [],
    worker_tier: "coder",
    start_onboarding: true,
    lang: bot.lang,
    idempotency_key: `card-${card.id}`,
  };
}

export type CreateProblem = "offline" | "busy" | "signIn" | "refused" | "failed";

/** Why the bot wasn't created, as one of the few things the person can act on. */
export function createProblem(error: unknown): CreateProblem {
  if (error instanceof AccountSignInRequiredError || isFluidBotsAuthRequiredError(error)) {
    return "signIn";
  }
  if (isFluidBotsConnectingError(error)) return error.status === 401 ? "signIn" : "offline";
  const message = error instanceof Error ? error.message : String(error);
  const status =
    error instanceof AccountHttpError
      ? error.status
      : Number(/^HTTP (\d{3})\b/.exec(message)?.[1] ?? 0);
  if (status === 409 && /IDEMPOTENCY_IN_PROGRESS/.test(message)) return "busy";
  if (status === 401) return "signIn";
  if (status === 403) return "refused";
  if (status >= 400) return "failed";
  return "offline";
}

/** The card speaks the language of the conversation it is in. */
export const CARD_TEXT = {
  ru: {
    question: (name: string) => `Создать бота «${name}»?`,
    projects: "Проекты",
    noProjects: "Без проектов",
    unknownProject: (refs: string) => `Нет среди твоих проектов: ${refs}`,
    uncheckedProject: (refs: string) =>
      `Список проектов не открылся, поэтому без «${refs}». Проект можно дать в настройках бота.`,
    checking: "Проверяю…",
    computers: "Компьютеры",
    cloud: "Облако Uno",
    readsOn: (name: string) => `Читает на ${name}`,
    wholeHome: "вся домашняя папка",
    wholeHomeOpen: "Открыта вся домашняя папка",
    openFolders: (folders: string) => `Открыты папки: ${folders}`,
    noFolders: "Открытых папок нет. К каждой бот попросит доступ.",
    connections: "Подключения",
    noConnections: "Нет",
    create: "Создать",
    creating: "Создаю…",
    decline: "Не надо",
    created: (name: string) => `Бот «${name}» создан`,
    exists: (name: string) => `Бот «${name}» уже есть, второй не нужен`,
    notCreated: (name: string) => `Бот «${name}» не создан`,
    open: "Открыть",
    show: "Показать",
    problem: {
      offline: "Нет связи с Uno. Нажми «Создать» ещё раз: второй бот не появится.",
      busy: "Бот уже создаётся. Подожди минуту и нажми ещё раз, если он не появится слева.",
      signIn: "Вход в Uno закончился. Войди снова и нажми «Создать».",
      refused: "Uno не разрешил создать бота с этого входа. Войди в Uno снова и повтори.",
      failed: "Uno не смог создать бота. Попробуй ещё раз: второй бот не появится.",
    } satisfies Record<CreateProblem, string>,
  },
  en: {
    question: (name: string) => `Create the bot “${name}”?`,
    projects: "Projects",
    noProjects: "No projects",
    unknownProject: (refs: string) => `Not among your projects: ${refs}`,
    uncheckedProject: (refs: string) =>
      `The project list didn't open, so “${refs}” is left out. Add it in the bot's settings.`,
    checking: "Checking…",
    computers: "Computers",
    cloud: "Uno cloud",
    readsOn: (name: string) => `Reads on ${name}`,
    wholeHome: "whole home folder",
    wholeHomeOpen: "Whole home folder is open",
    openFolders: (folders: string) => `Open folders: ${folders}`,
    noFolders: "No open folders yet. The bot asks for each one.",
    connections: "Connections",
    noConnections: "None",
    create: "Create",
    creating: "Creating…",
    decline: "Not now",
    created: (name: string) => `The bot “${name}” is created`,
    exists: (name: string) => `The bot “${name}” is already there, no need for another`,
    notCreated: (name: string) => `The bot “${name}” is not created`,
    open: "Open",
    show: "Show",
    problem: {
      offline: "Can't reach Uno. Press Create again: it won't make a second bot.",
      busy: "The bot is being created. Wait a minute and press again if it isn't on the left.",
      signIn: "Your Uno sign-in has ended. Sign in again and press Create.",
      refused: "Uno didn't allow this sign-in to create a bot. Sign in to Uno again and retry.",
      failed: "Uno couldn't create the bot. Try again: it won't make a second one.",
    } satisfies Record<CreateProblem, string>,
  },
} as const;
