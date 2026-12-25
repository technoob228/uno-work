/**
 * "Open this to the bot" in a bot's conversation, for the two things only the app can do for the person:
 * turn on their own computer for bots, and take them to the sign-in of a subscription. (A project or a
 * cloud computer needs no hands of the app: that card is an ordinary choice.)
 *
 * The bot service keeps what was asked and checks the press; the app never takes the card at its word:
 * the question and the buttons are its own, the computer is looked up in the account's own list, and the
 * folders shown are exactly the folders sent.
 *
 * @module components/uno2/accessCard.logic
 */
import { AccountHttpError } from "../../account/unoAccount";
import type { BotChoiceCard, BotProfile } from "../../uno2/types";
import type {
  UpdateWorkComputerPolicyInput,
  WorkComputerPolicyRecord,
} from "../../uno2/workComputersPolicy";
import { type CardLang, type CreateProblem, createProblem } from "./preparedBot.logic";

export const ACCESS_CARD = "access";
export const ALLOW_ACCESS = "allow_access";
export const DENY_ACCESS = "deny_access";
export const WHOLE_HOME = "~";
export const WHOLE_HOME_FOLDERS: readonly string[] = [WHOLE_HOME];

export interface AccessCardAsk {
  readonly need: "own_computer" | "subscription";
  readonly lang: CardLang;
  readonly botId: string;
  readonly computerId: string;
  /** The name on the card, until the account's own is here. */
  readonly computerName: string;
  readonly askedFolders: readonly string[];
  /** The request it is for, in the person's words; empty when unknown. */
  readonly said: string;
}

const oneLine = (value: unknown, max: number): string =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\s]+/gu, " ")
        .trim()
        .slice(0, max)
        .trim()
    : "";

const CLOSED_ABSOLUTE = [
  "/etc",
  "/var",
  "/private",
  "/library",
  "/system",
  "/root",
  "/proc",
  "/dev",
  "/run",
];
const HOME_LIBRARY_OPEN = ["library/mobile documents", "library/cloudstorage"];

const isUnder = (path: string, root: string) => path === root || path.startsWith(`${root}/`);

/** A folder inside the home or by its full path: never the whole home, the whole disk, hidden or always-closed places. */
export function validFolder(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{Cc}\p{Cf}]/u.test(value)) return null;
  const folder = value.trim().replace(/\/+$/, "");
  if (!/^(~\/|\/)[^/]/.test(folder) || folder.length > 400) return null;
  const folded = folder.normalize("NFC").toLowerCase().replaceAll("ſ", "s");
  const parts = folded.split("/").slice(1);
  if (parts.some((part) => part === "" || part === ".." || part === "." || part.startsWith("."))) {
    return null;
  }
  // «/Users/anna/work» is «~/work»; «/Users/anna» and «/Users» are the whole home and more.
  const home = /^\/(?:users|home)(?:\/[^/]+)?(?:\/(.+))?$/.exec(folded);
  const rest = folded.startsWith("~/") ? folded.slice(2) : home?.[1];
  if (home && rest === undefined) return null;
  if (rest !== undefined) {
    const closed =
      isUnder(rest, "library") && !HOME_LIBRARY_OPEN.some((open) => isUnder(rest, open));
    return closed ? null : folder;
  }
  if (parts.length < 2 || CLOSED_ABSOLUTE.some((root) => isUnder(folded, root))) return null;
  return folder;
}

/** Null: not a card the app has to draw itself. */
export function accessCardAsk(card: BotChoiceCard): AccessCardAsk | null {
  const { meta } = card;
  if (meta?.kind !== ACCESS_CARD) return null;
  const need =
    meta.need === "own_computer" || meta.need === "subscription"
      ? (meta.need as AccessCardAsk["need"])
      : null;
  if (!need) return null;
  const computerId = oneLine(meta.computer_id, 40);
  const botId = oneLine(meta.bot_id, 80);
  if (!/^\d+$/.test(computerId) || !botId) return null;
  return {
    need,
    lang: meta.lang === "ru" ? "ru" : "en",
    botId,
    computerId,
    computerName: oneLine(meta.name, 80) || computerId,
    said: oneLine(meta.said, 160),
    askedFolders: [
      ...new Set(
        (Array.isArray(meta.folders) ? meta.folders : []).flatMap((f) => validFolder(f) ?? []),
      ),
    ],
  };
}

/** What will be open after the press: what already is, what the bot asks for, what the person typed. */
export function foldersAfter(
  record: Pick<WorkComputerPolicyRecord, "botAllowedFolders"> | null,
  asked: readonly string[],
  typed: string,
): readonly string[] {
  const own = validFolder(typed);
  return [...new Set([...(record?.botAllowedFolders ?? []), ...asked, ...(own ? [own] : [])])];
}

/** The switch of a computer and its folders are one for all bots: whoever else has it sees these folders too. */
export function otherBotsThere(
  bots: readonly Pick<BotProfile, "id" | "name" | "allowed_computers">[],
  ask: Pick<AccessCardAsk, "botId" | "computerId">,
): readonly string[] {
  return bots
    .filter(
      (bot) =>
        bot.id !== ask.botId && bot.allowed_computers?.includes(`computer:${ask.computerId}`),
    )
    .map((bot) => bot.name);
}

export type AccessProblem = CreateProblem | "gone" | "folder" | "changed";

export interface ComputerAccessSnapshot {
  readonly botExecEnabled: boolean;
  readonly botAllowedFolders: readonly string[];
}

/**
 * The person's half of the switch. The list is read again at the press: if access
 * was closed or changed in Settings while the card stood open, nothing is sent
 * and the person reviews the updated state first.
 */
export async function openOwnComputer(
  ask: Pick<AccessCardAsk, "computerId">,
  shown: readonly string[],
  api: {
    readonly list: () => Promise<readonly WorkComputerPolicyRecord[]>;
    readonly update: (input: UpdateWorkComputerPolicyInput) => Promise<unknown>;
  },
  /** What was open when the card was drawn. */
  before?: ComputerAccessSnapshot | readonly string[] | null,
): Promise<AccessProblem | null> {
  try {
    const now = (await api.list()).find((record) => record.id === ask.computerId);
    if (!now) return "gone";
    if (shown.length === 0) return "folder";
    const prior: ComputerAccessSnapshot | null =
      before == null
        ? null
        : Array.isArray(before)
          ? { botExecEnabled: false, botAllowedFolders: before }
          : (before as ComputerAccessSnapshot);
    if (prior !== null) {
      if (prior.botExecEnabled && !now.botExecEnabled) return "changed";
      if (prior.botAllowedFolders.some((folder) => !now.botAllowedFolders.includes(folder))) {
        return "changed";
      }
      if (
        now.botAllowedFolders.some(
          (folder) => !prior.botAllowedFolders.includes(folder) && !shown.includes(folder),
        )
      ) {
        return "changed";
      }
    } else if (now.botAllowedFolders.some((folder) => !shown.includes(folder))) {
      return "changed";
    }
    if (now.botExecEnabled && shown.every((folder) => now.botAllowedFolders.includes(folder))) {
      return null;
    }
    await api.update({
      computerId: ask.computerId,
      botExecEnabled: true,
      botAllowedFolders: shown,
    });
    return null;
  } catch (error) {
    return error instanceof AccountHttpError && error.status === 400
      ? "folder"
      : createProblem(error);
  }
}

export const ACCESS_TEXT = {
  ru: {
    openQuestion: (bot: string, name: string) => `Открыть боту «${bot}» компьютер «${name}»?`,
    unverifiedOpenQuestion: (bot: string) => `Открыть боту «${bot}» этот компьютер?`,
    openSummary:
      "Бот сможет выполнять там команды без вопросов. Доступ можно закрыть в любой момент в Настройках.",
    privacyNote:
      "Бот сможет прочитать и личное, например паспорт или договоры. Прочитанное уходит в ИИ-модель, на которой он работает.",
    wrongBot: "Эта просьба не от этого бота.",
    cantVerify: "Не удалось загрузить список компьютеров. Открой доступ позже или в Настройках.",
    said: "Для просьбы",
    folders: "Папки",
    wholeHomeFolders: "Вся домашняя папка: Загрузки, Документы, проекты",
    closed: "Останется закрытым",
    alwaysClosed: "Пароли, связка ключей, SSH-ключи, файлы .env, Docker и SSH на другие серверы",
    others: "Увидят и",
    checking: "Проверяю…",
    allow: "Разрешить",
    allowing: "Открываю…",
    decline: "Не сейчас",
    opened: (name: string) => `Компьютер «${name}» открыт`,
    notOpened: (name: string) => `Компьютер «${name}» остался закрытым`,
    signInQuestion: (name: string) => `Войди в подписку на «${name}»`,
    signInWhy: (bot: string) => `Бот «${bot}» работает там по твоей подписке, а входа нет.`,
    signInWhere: "Вход: приложение Uno Work, Настройки, раздел AI.",
    signIn: "Войти",
    signedIn: "Я вошёл, продолжай",
    signedInDone: (name: string) => `Вход на «${name}» есть`,
    notSignedIn: (name: string) => `На «${name}» пока без входа`,
    problem: {
      offline: "Нет связи с Uno. Нажми ещё раз.",
      busy: "Uno занят. Нажми ещё раз через минуту.",
      signIn: "Вход в Uno закончился. Войди снова и нажми ещё раз.",
      refused: "Uno не разрешил открыть компьютер с этого входа. Войди в Uno снова и повтори.",
      failed: "Uno не смог открыть доступ. Попробуй ещё раз.",
      gone: "Этого компьютера в аккаунте уже нет.",
      folder: "Эту папку открыть нельзя. Укажи папку внутри домашней, например ~/projects.",
      changed: "Настройки доступа изменились, пока карточка была открыта. Проверь их и нажми ещё раз.",
    } satisfies Record<AccessProblem, string>,
  },
  en: {
    openQuestion: (bot: string, name: string) => `Open the computer “${name}” to “${bot}”?`,
    unverifiedOpenQuestion: (bot: string) => `Open your computer to “${bot}”?`,
    openSummary:
      "The bot can run commands there without asking. You can close access anytime in Settings.",
    privacyNote:
      "The bot can also read personal files, such as a passport or contracts. What it reads is sent to the AI model it runs on.",
    wrongBot: "This request is not from this bot.",
    cantVerify: "Couldn't load your computers. Try again later or open it in Settings.",
    said: "For",
    folders: "Folders",
    wholeHomeFolders: "Your whole home folder: Downloads, Documents, projects",
    closed: "Stays closed",
    alwaysClosed: "Passwords, Keychain, SSH keys, .env files, Docker and SSH to other servers",
    others: "Also seen by",
    checking: "Checking…",
    allow: "Allow",
    allowing: "Opening…",
    decline: "Not now",
    opened: (name: string) => `The computer “${name}” is open`,
    notOpened: (name: string) => `The computer “${name}” stays closed`,
    signInQuestion: (name: string) => `Sign in to your subscription on “${name}”`,
    signInWhy: (bot: string) =>
      `“${bot}” works there with your subscription, and nobody is signed in.`,
    signInWhere: "Sign in from the Uno Work app: Settings, AI.",
    signIn: "Sign in",
    signedIn: "I've signed in, go on",
    signedInDone: (name: string) => `Signed in on “${name}”`,
    notSignedIn: (name: string) => `No sign-in on “${name}” yet`,
    problem: {
      offline: "Can't reach Uno. Press again.",
      busy: "Uno is busy. Press again in a minute.",
      signIn: "Your Uno sign-in has ended. Sign in again and press once more.",
      refused:
        "Uno didn't allow this sign-in to open the computer. Sign in to Uno again and retry.",
      failed: "Uno couldn't open it. Try again.",
      gone: "It is no longer among your computers.",
      folder: "This folder can't be opened. Name one inside your home, like ~/projects.",
      changed: "Access settings changed while the card was open. Review them and press again.",
    } satisfies Record<AccessProblem, string>,
  },
} as const;
