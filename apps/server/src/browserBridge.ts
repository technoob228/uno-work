import { randomBytes, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";

import type {
  BridgeSecretRequestEvent,
  BridgeToolApprovalRequestEvent,
  BrowserAutomationCommandInput,
  BrowserAutomationCommandResult,
  BrowserBridgeRequestContext,
  BrowserBridgeStreamEvent,
  PreviewTabScope,
} from "@t3tools/contracts";
import {
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Ref,
  Stream,
} from "effect";

import { withUnoCliOnPath } from "./appSdk/unoCliPath.ts";
import { isDirectLocalRequest } from "./auth/loopbackPeer.ts";
import { ServerConfig } from "./config.ts";
import { registerKnownSecret } from "./secretRedaction.ts";

/**
 * Мост «харнесс → встроенный браузер».
 *
 * Сервер раздаёт подпроцессам харнессов пару env-переменных
 * (`UNO_WORK_BRIDGE_URL` + `UNO_WORK_BRIDGE_TOKEN`). Модель открывает страницу
 * пользователю обычным curl-запросом на `POST /api/browser/open`; сервер
 * пушит событие подписчикам (web-клиентам) через `subscribeBrowserBridge`.
 *
 * **Токен — всегда на тред.** Раньше в окружении каждого харнесса лежал общий
 * токен машины, и любой процесс, запущенный агентом, мог действовать от имени
 * «любого чата»: открыть вкладку, попросить секрет, написать в чужой тред,
 * дёрнуть connector-нотификацию. Теперь токен выдаётся на пару «тред + cwd»
 * при старте хода, а ручки моста требуют, чтобы тред был назван токеном.
 * Базовый токен машины остаётся только как метка старых сессий: он не
 * попадает в окружение и получает внятный 403 вместо тишины.
 */

export const BROWSER_BRIDGE_URL_ENV = "UNO_WORK_BRIDGE_URL";
export const BROWSER_BRIDGE_TOKEN_ENV = "UNO_WORK_BRIDGE_TOKEN";
export const BROWSER_BRIDGE_OPEN_PATH = "/api/browser/open";
export const BROWSER_BRIDGE_COMMAND_PATH = "/api/browser/command";
export const BROWSER_BRIDGE_COMMAND_RESULT_PATH = "/api/browser/command/result";
/** `browser_command {login}`: the daemon signs in from the vault (assistants/browserLogin.ts). */
export const BROWSER_BRIDGE_LOGIN_PATH = "/api/browser/login";

const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_COMMAND_TIMEOUT_MS = 120_000;

// «Позови человека» ждёт человека, а не страницу: минуты, как у секретов.
const DEFAULT_HELP_TIMEOUT_MS = 600_000;
const MAX_HELP_TIMEOUT_MS = 1_800_000;
const MAX_HELP_REASON_LENGTH = 500;

// Запрос секрета ждёт человека, а не браузер — таймауты в минутах.
const DEFAULT_SECRET_TIMEOUT_MS = 900_000;
const MAX_SECRET_TIMEOUT_MS = 3_600_000;
const MAX_SELECTOR_LENGTH = 2_000;
const MAX_TEXT_LENGTH = 16_000;
const MAX_SCRIPT_LENGTH = 32_000;

const ALLOWED_COMMANDS = new Set<BrowserAutomationCommandInput["command"]>([
  "openUrl",
  "state",
  "screenshot",
  "click",
  "clickText",
  "type",
  "press",
  "navigate",
  "reload",
  "back",
  "forward",
  "evaluate",
  "requestHelp",
]);

export function isAllowedBridgeUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 8192) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Уровень вкладки из тела запроса агента. Мусор и незнакомые значения молча
 * деградируют в undefined — клиент подставит уровень по умолчанию (чат).
 */
export function normalizeTabScope(rawScope: unknown): PreviewTabScope | undefined {
  return rawScope === "chat" || rawScope === "project" || rawScope === "global"
    ? rawScope
    : undefined;
}

const MAX_FILE_PATH_LENGTH = 4096;

/**
 * Путь файла для открытия в панели: абсолютный или `~`-относительный.
 * Существование не проверяется здесь — это делает HTTP-роут, у которого есть
 * FileSystem; валидатор отсекает только мусор и относительные пути (их не от
 * чего резолвить — cwd харнесса серверу неизвестен достоверно).
 */
export function isAllowedBridgeFilePath(rawPath: unknown): rawPath is string {
  if (typeof rawPath !== "string") return false;
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_FILE_PATH_LENGTH) return false;
  if (trimmed.includes("\0") || trimmed.includes("\n")) return false;
  return (
    trimmed.startsWith("/") ||
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

function isOptionalString(value: unknown, maxLength: number): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length <= maxLength);
}

function isOptionalFiniteNumber(value: unknown): value is number | undefined {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isOptionalTimeout(value: unknown, max: number): value is number | undefined {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max)
  );
}

export function isAllowedBridgeCommand(
  rawInput: unknown,
): rawInput is BrowserAutomationCommandInput {
  if (typeof rawInput !== "object" || rawInput === null) {
    return false;
  }
  const input = rawInput as Record<string, unknown>;
  if (typeof input.command !== "string" || !ALLOWED_COMMANDS.has(input.command as never)) {
    return false;
  }
  if (!isOptionalString(input.selector, MAX_SELECTOR_LENGTH)) return false;
  if (!isOptionalString(input.text, MAX_TEXT_LENGTH)) return false;
  if (!isOptionalString(input.value, MAX_TEXT_LENGTH)) return false;
  if (!isOptionalString(input.key, 200)) return false;
  if (!isOptionalString(input.script, MAX_SCRIPT_LENGTH)) return false;
  if (!isOptionalFiniteNumber(input.x) || !isOptionalFiniteNumber(input.y)) return false;
  if (input.fullPage !== undefined && typeof input.fullPage !== "boolean") return false;
  const isHelp = input.command === "requestHelp";
  if (!isOptionalTimeout(input.timeoutMs, isHelp ? MAX_HELP_TIMEOUT_MS : MAX_COMMAND_TIMEOUT_MS)) {
    return false;
  }
  if (
    isHelp &&
    (typeof input.text !== "string" ||
      input.text.trim().length === 0 ||
      input.text.length > MAX_HELP_REASON_LENGTH)
  ) {
    return false;
  }

  if (
    (input.command === "openUrl" || input.command === "navigate") &&
    !isAllowedBridgeUrl(input.url)
  ) {
    return false;
  }
  if (input.url !== undefined && !isAllowedBridgeUrl(input.url)) {
    return false;
  }
  return true;
}

export function commandTimeoutMs(input: BrowserAutomationCommandInput): number {
  if (input.command === "requestHelp") {
    return Math.min(
      MAX_HELP_TIMEOUT_MS,
      Math.max(1_000, input.timeoutMs ?? DEFAULT_HELP_TIMEOUT_MS),
    );
  }
  return Math.min(
    MAX_COMMAND_TIMEOUT_MS,
    Math.max(1, input.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS),
  );
}

interface PendingCommandResult {
  readonly responseToken: string;
  readonly deferred: Deferred.Deferred<BrowserAutomationCommandResult>;
}

/** Что вернётся агенту из `POST /api/secrets/request`. Значения секрета тут нет. */
export interface SecretRequestOutcome {
  readonly ok: boolean;
  readonly name?: string;
  readonly file?: string;
  readonly error?: string;
  /** `assistant-telegram-bot`: the username of the bot the token belongs to. */
  readonly botUsername?: string;
  /**
   * The person hasn't answered yet, but the request stays open (the card in
   * their window, replayed when a window connects) — see `holdMs`.
   */
  readonly queued?: boolean;
  readonly requestId?: string;
}

/** Метаданные запроса секрета — по ним result-роут пишет env-файл. */
export interface PendingSecretRequestMeta {
  readonly name: string;
  readonly targetFile: string;
  readonly cwd: string;
  /** Where the value goes when it isn't an env file (see BridgeSecretRequestEvent). */
  readonly purpose?: SecretRequestPurpose;
  /** `assistant-telegram-bot`: the assistant whose Telegram gets the token. */
  readonly projectId?: string;
  /** The asking chat (where the Connect Telegram window opens next). */
  readonly context?: BrowserBridgeRequestContext;
}

export type SecretRequestPurpose = NonNullable<BridgeSecretRequestEvent["purpose"]>;

interface PendingSecretRequest extends PendingSecretRequestMeta {
  readonly responseToken: string;
  readonly deferred: Deferred.Deferred<SecretRequestOutcome>;
  /** Опубликованное событие целиком — для реплея новым подписчикам стрима. */
  readonly event: BridgeSecretRequestEvent;
  /**
   * Set once the agent's call returned `queued`: nobody awaits `deferred`
   * any more, the answer goes here instead (e.g. a message into the chat).
   */
  lateOutcome?: (outcome: SecretRequestOutcome) => Effect.Effect<void>;
}

/** Longest a queued secret request stays open after the agent's call returned. */
export const MAX_SECRET_HOLD_MS = 7 * 24 * 3_600_000;

/** How long an agent waits for Allow / Deny on a `uno-work` tool. */
const DEFAULT_APPROVAL_TIMEOUT_MS = 300_000;
const MAX_APPROVAL_TIMEOUT_MS = 3_600_000;

/**
 * - `approved` / `denied` — the person answered while the call waited;
 * - `timeout` — nobody answered in time (the request is gone);
 * - `queued` — nobody answered while the call waited, but the request stays
 *   open (the card, replayed when a window connects; the Inbox) and the
 *   answer goes to `late.onLateOutcome` (see `requestToolApproval`).
 */
export type ToolApprovalOutcome = "approved" | "denied" | "timeout" | "queued";
export type LateToolApprovalOutcome = "approved" | "denied" | "timeout";

interface PendingToolApproval {
  readonly responseToken: string;
  readonly deferred: Deferred.Deferred<LateToolApprovalOutcome>;
  readonly event: BridgeToolApprovalRequestEvent;
}

/** A long wait looks at the clock this often: a sleeping computer's timers stand still. */
const APPROVAL_CLOCK_CHECK_MS = 10 * 60_000;

/** The answer, or none once the clock passes `untilMs`. */
const awaitAnswerUntil = (
  deferred: Deferred.Deferred<LateToolApprovalOutcome>,
  untilMs: number,
): Effect.Effect<Option.Option<LateToolApprovalOutcome>> =>
  Effect.gen(function* () {
    for (;;) {
      if (yield* Deferred.isDone(deferred)) return Option.some(yield* Deferred.await(deferred));
      const leftMs = untilMs - (yield* Clock.currentTimeMillis);
      if (leftMs <= 0) return Option.none();
      const answer = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption(Duration.millis(Math.min(leftMs, APPROVAL_CLOCK_CHECK_MS))),
      );
      if (Option.isSome(answer)) return answer;
    }
  });

export function approvalTimeoutMs(timeoutMs: number | undefined): number {
  return Math.min(
    MAX_APPROVAL_TIMEOUT_MS,
    Math.max(1_000, timeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS),
  );
}

export function secretRequestTimeoutMs(timeoutMs: number | undefined): number {
  return Math.min(MAX_SECRET_TIMEOUT_MS, Math.max(1_000, timeoutMs ?? DEFAULT_SECRET_TIMEOUT_MS));
}

const MAX_CONTEXT_CWD_LENGTH = 4096;
const MAX_CONTEXT_THREAD_ID_LENGTH = 200;

/**
 * Отбрасывает пустые/непомерные значения контекста; undefined, когда после
 * очистки не осталось ни одного поля — событие уходит без контекста.
 */
export function normalizeBridgeRequestContext(input: {
  readonly threadId?: string | undefined;
  readonly cwd?: string | undefined;
}): BrowserBridgeRequestContext | undefined {
  const threadId = input.threadId?.trim();
  const cwd = input.cwd?.trim();
  const context = {
    ...(threadId && threadId.length <= MAX_CONTEXT_THREAD_ID_LENGTH ? { threadId } : {}),
    ...(cwd && cwd.length <= MAX_CONTEXT_CWD_LENGTH ? { cwd } : {}),
  };
  return Object.keys(context).length > 0 ? context : undefined;
}

/**
 * Результат проверки bridge-токена.
 *
 * `kind: "thread"` — токен выдан сессии конкретного треда, контекст назван им
 * самим. `kind: "legacy"` — базовый токен машины: так представляются сессии,
 * поднятые до обновления. Ручки моста на него отвечают отказом с причиной.
 * `kind: "shared-mcp"` — токен общего сервера uno-code/OpenCode (один процесс
 * на все чаты): открывает только uno-work MCP, а тред вызова называется
 * сессией OpenCode (см. `unoWork/http.ts`). Ручки моста его не принимают.
 */
export type BridgeTokenKind = "thread" | "legacy" | "shared-mcp";

export interface BridgeAuthorization {
  readonly context: BrowserBridgeRequestContext | undefined;
  readonly kind: BridgeTokenKind;
}

/** Отказ моста: код и текст, который агент прочитает в теле ответа. */
export interface BridgeThreadRefusal {
  readonly status: 401 | 403;
  readonly error: string;
  readonly message: string;
}

export type BridgeThreadResolution =
  | { readonly ok: true; readonly threadId: string; readonly context: BrowserBridgeRequestContext }
  | ({ readonly ok: false } & BridgeThreadRefusal);

const UNAUTHORIZED_REFUSAL: BridgeThreadRefusal = {
  status: 401,
  error: "unauthorized",
  message: "Unauthorized",
};

const THREAD_REQUIRED_REFUSAL: BridgeThreadRefusal = {
  status: 403,
  error: "thread_context_required",
  message:
    "Нужен bridge-токен сессии треда ($UNO_WORK_BRIDGE_TOKEN внутри чата). " +
    "Общий токен машины больше не принимается: перезапусти агента в чате, " +
    "чтобы сессия получила свой токен.",
};

/**
 * Единая проверка для всех ручек моста: запрос действует от имени треда,
 * названного его же токеном. Чужой тред своим токеном не назвать — контекст
 * приходит из карты выдачи на сервере, а не из тела запроса.
 */
export function requireBridgeThread(
  authorization: BridgeAuthorization | null,
): BridgeThreadResolution {
  if (authorization === null) return { ok: false, ...UNAUTHORIZED_REFUSAL };
  const threadId = authorization.context?.threadId;
  if (authorization.kind !== "thread" || threadId === undefined || threadId.length === 0) {
    return { ok: false, ...THREAD_REQUIRED_REFUSAL };
  }
  return { ok: true, threadId, context: authorization.context! };
}

export interface BrowserBridgeShape {
  readonly token: string;
  /**
   * Токен uno-work MCP для общего сервера OpenCode: одинаков для всех чатов,
   * чтобы конфиг сервера не отличался от чата к чату (иначе у каждого чата
   * свой процесс). Сам по себе тред не называет — только вместе с сессией.
   */
  readonly sharedMcpToken: string;
  /** undefined, когда слушающий порт неизвестен (bridge выключен). */
  readonly baseUrl: string | undefined;
  /**
   * Bridge-переменные для слияния в `NodeJS.ProcessEnv`. Токен появляется
   * только вместе с тредом; без него остаётся один адрес, а уже лежавший в
   * окружении токен вычищается — процесс инстанса не должен унести токен
   * чужой сессии.
   */
  readonly applyEnvironment: (
    base: NodeJS.ProcessEnv,
    context?: BrowserBridgeRequestContext,
  ) => NodeJS.ProcessEnv;
  /**
   * Токен сессии треда: выдаётся при старте хода и живёт, пока жив сервер.
   * `null` — контекст без треда, такому запросу мост откажет.
   */
  readonly issueThreadToken: (context: BrowserBridgeRequestContext | undefined) => string | null;
  /** Оверлей bridge-переменных со scoped-токеном для точек спавна харнессов. */
  readonly scopedEnvironment: (
    context: BrowserBridgeRequestContext | undefined,
  ) => Record<string, string>;
  /** null — токен не принят; иначе контекст, к которому он был выдан. */
  readonly authorize: (authorizationHeader: string | undefined) => BridgeAuthorization | null;
  readonly publishOpenUrl: (
    url: string,
    context?: BrowserBridgeRequestContext,
    scope?: PreviewTabScope,
  ) => Effect.Effect<BrowserBridgeStreamEvent>;
  readonly publishOpenFile: (
    path: string,
    context?: BrowserBridgeRequestContext,
    scope?: PreviewTabScope,
  ) => Effect.Effect<BrowserBridgeStreamEvent>;
  readonly publishCommand: (
    input: BrowserAutomationCommandInput,
    context?: BrowserBridgeRequestContext,
  ) => Effect.Effect<BrowserAutomationCommandResult>;
  readonly resolveCommandResult: (
    input: BrowserAutomationCommandResult & { readonly responseToken: string },
  ) => Effect.Effect<boolean>;
  /**
   * Запрос секрета от агента: пушит `secretRequest`-событие web-клиентам и
   * блокируется до сабмита/отказа пользователя или таймаута.
   */
  readonly publishSecretRequest: (
    input: {
      readonly name: string;
      readonly description?: string;
      readonly targetFile: string;
      readonly cwd: string;
      /** How long the call waits for the answer (0 = return at once). */
      readonly timeoutMs?: number;
      /**
       * Unanswered after `timeoutMs`: keep the request open this much longer
       * (the card stays, a window that connects later gets it) and return
       * `{ queued: true }` instead of a timeout. Without it the request is
       * dropped as before.
       */
      readonly holdMs?: number;
      /** A queued request's answer — runs when the person answers later. */
      readonly onLateOutcome?: (outcome: SecretRequestOutcome) => Effect.Effect<void>;
      /** Not an env file: see {@link PendingSecretRequestMeta.purpose}. */
      readonly purpose?: SecretRequestPurpose;
      readonly projectId?: string;
    },
    context?: BrowserBridgeRequestContext,
  ) => Effect.Effect<SecretRequestOutcome>;
  /** Метаданные висящего запроса секрета; null — неизвестный id/токен. */
  readonly peekSecretRequest: (input: {
    readonly requestId: string;
    readonly responseToken: string;
  }) => Effect.Effect<PendingSecretRequestMeta | null>;
  /** Закрывает запрос секрета и будит ожидающего агента. */
  readonly completeSecretRequest: (input: {
    readonly requestId: string;
    readonly responseToken: string;
    readonly outcome: SecretRequestOutcome;
  }) => Effect.Effect<boolean>;
  /**
   * Ask the person to allow one `uno-work` tool call: pushes a
   * `toolApprovalRequest` card to web clients (replayed to every window that
   * connects while it is open) and waits for Allow / Deny. Nobody connected
   * is not a refusal (audit 27.10 #3): the card waits for the next window.
   *
   * With `late`, the call waits at most `late.syncWaitMs` (nothing when no
   * window is open), then answers `queued`; the request stays open until
   * `late.holdMs` from the start and its answer — or `timeout` — goes to
   * `late.onLateOutcome`. Without it the call waits up to `timeoutMs`.
   */
  readonly requestToolApproval: (
    input: {
      readonly tool: string;
      readonly title: string;
      readonly detail?: string;
      readonly sensitive: boolean;
      /** Done by the person's Uno Work on Allow, before it answers (see the contract). */
      readonly clientAction?: BridgeToolApprovalRequestEvent["clientAction"];
      readonly timeoutMs?: number;
      readonly late?: {
        readonly syncWaitMs: number;
        readonly holdMs: number;
        readonly onLateOutcome: (outcome: LateToolApprovalOutcome) => Effect.Effect<void>;
      };
      /** Called once with the request id (e.g. to tie an Inbox row to it). */
      readonly onRequestId?: (requestId: string) => void;
      /** A request from before a daemon restart comes back under its own id. */
      readonly requestId?: string;
    },
    context?: BrowserBridgeRequestContext,
  ) => Effect.Effect<ToolApprovalOutcome>;
  /**
   * Answer an open approval by its id without the card's token — the
   * person's own session (an Inbox row's Allow / Decline). False: not open.
   */
  readonly completeToolApprovalById: (input: {
    readonly requestId: string;
    readonly approved: boolean;
  }) => Effect.Effect<boolean>;
  /** An open approval's time is over (`timeout` for its caller). False: not open. */
  readonly expireToolApproval: (input: { readonly requestId: string }) => Effect.Effect<boolean>;
  /** The person's answer from the card; false — unknown id or token. */
  readonly completeToolApproval: (input: {
    readonly requestId: string;
    readonly responseToken: string;
    readonly approved: boolean;
  }) => Effect.Effect<boolean>;
  /** Show a file in the app's Office / Files view (see `BridgeOpenInAppEvent`). */
  readonly publishOpenInApp: (
    input: {
      readonly view: "office" | "files" | "app" | "connect-telegram";
      readonly path: string;
      readonly name?: string;
    },
    context?: BrowserBridgeRequestContext,
  ) => Effect.Effect<BrowserBridgeStreamEvent>;
  readonly stream: Stream.Stream<BrowserBridgeStreamEvent>;
  /**
   * The stream for a client that reconnects: it also gets what it missed since
   * `fromSequenceExclusive` (the last event it saw), from a short in-memory
   * buffer. Commands that already got a result or timed out are not replayed.
   */
  readonly streamFrom: (
    fromSequenceExclusive: number | undefined,
  ) => Stream.Stream<BrowserBridgeStreamEvent>;
  /**
   * Есть ли живые подписчики стрима (подключённые web-клиенты). Счётчик
   * глобальный, не per-context: «подписан хоть кто-то» достаточно для выбора
   * исполнителя auto-роутингом.
   */
  readonly hasSubscribers: Effect.Effect<boolean>;
  readonly subscriberCount: Effect.Effect<number>;
}

export class BrowserBridge extends Context.Service<BrowserBridge, BrowserBridgeShape>()(
  "t3/browserBridge",
) {}

/**
 * Constant-time token compare. Lengths are checked on the encoded buffers
 * (a string length match does not imply equal byte lengths, which would make
 * `timingSafeEqual` throw).
 */
export function tokensEqual(a: unknown, b: unknown): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export function bridgeContextKey(context: BrowserBridgeRequestContext): string {
  return `${context.threadId ?? ""}\u0000${context.cwd ?? ""}`;
}

/**
 * Bridge-токен запроса, но только если запрос пришёл изнутри машины
 * (127.0.0.1, без заголовков прокси). Агенты зовут мост по 127.0.0.1; снаружи —
 * через край или прокси Work — эти ручки не нужны никому, а совпадение токена
 * снаружи ничего не доказывает (см. isDirectLocalRequest).
 */
export function authorizeLocalBridgeRequest(
  bridge: {
    readonly authorize: (authorizationHeader: string | undefined) => BridgeAuthorization | null;
  },
  request: {
    readonly headers: Readonly<Record<string, string | undefined>>;
    readonly source: unknown;
  },
): BridgeAuthorization | null {
  return isDirectLocalRequest(request) ? bridge.authorize(request.headers["authorization"]) : null;
}

/** Экспорт для тестов: Live/Test-слои строятся из этой фабрики. */
export const BRIDGE_REPLAY_MAX_EVENTS = 200;
export const BRIDGE_REPLAY_MAX_AGE_MS = 2 * 60_000;

/**
 * What a client that saw up to `fromSequenceExclusive` missed. Nothing when it
 * has no cursor (first subscribe) or a cursor from before a server restart
 * (ahead of this server's sequence); only recent events; commands only while
 * still waiting for a result.
 */
export function missedBridgeEvents(input: {
  readonly recent: ReadonlyArray<{ readonly event: BrowserBridgeStreamEvent; readonly at: number }>;
  readonly fromSequenceExclusive: number | undefined;
  readonly currentSequence: number;
  readonly now: number;
  readonly isPendingCommand: (commandId: string) => boolean;
}): ReadonlyArray<BrowserBridgeStreamEvent> {
  const from = input.fromSequenceExclusive;
  if (from === undefined || from > input.currentSequence) return [];
  return input.recent
    .filter(
      ({ event, at }) =>
        event.sequence > from &&
        input.now - at <= BRIDGE_REPLAY_MAX_AGE_MS &&
        (event.type !== "command" || input.isPendingCommand(event.commandId)),
    )
    .map(({ event }) => event);
}

export const makeBrowserBridge = (input: {
  readonly token: string;
  readonly baseUrl: string | undefined;
}) =>
  Effect.gen(function* () {
    const { token, baseUrl } = input;
    const sharedMcpToken = randomBytes(24).toString("hex");
    registerKnownSecret(sharedMcpToken);
    const pubsub = yield* PubSub.unbounded<BrowserBridgeStreamEvent>();
    const sequenceRef = yield* Ref.make(0);
    // Recent events for clients that come back after a dropped link (bad
    // internet): without it an "open this page" or a browser command sent
    // while the socket was down is lost and the agent waits for its timeout.
    const recentEvents: Array<{ readonly event: BrowserBridgeStreamEvent; readonly at: number }> =
      [];
    const publishEvent = (event: BrowserBridgeStreamEvent) =>
      Effect.suspend(() => {
        recentEvents.push({ event, at: Date.now() });
        if (recentEvents.length > BRIDGE_REPLAY_MAX_EVENTS) recentEvents.shift();
        return PubSub.publish(pubsub, event);
      });
    const subscriberCountRef = yield* Ref.make(0);
    const pendingCommands = new Map<string, PendingCommandResult>();
    const pendingSecretRequests = new Map<string, PendingSecretRequest>();
    const pendingToolApprovals = new Map<string, PendingToolApproval>();
    // Scoped-токены: один на контекст (тред/проект), переживают рестарты
    // харнесса в рамках жизни сервера. Треды конечны — рост карт ограничен.
    const scopedTokenByContextKey = new Map<string, string>();
    const contextByScopedToken = new Map<string, BrowserBridgeRequestContext>();
    const issueThreadToken = (context: BrowserBridgeRequestContext | undefined): string | null => {
      const normalized = context ? normalizeBridgeRequestContext(context) : undefined;
      if (!normalized?.threadId) return null;
      const key = bridgeContextKey(normalized);
      let scopedToken = scopedTokenByContextKey.get(key);
      if (!scopedToken) {
        scopedToken = randomBytes(24).toString("hex");
        registerKnownSecret(scopedToken);
        scopedTokenByContextKey.set(key, scopedToken);
        contextByScopedToken.set(scopedToken, normalized);
      }
      return scopedToken;
    };

    const scopedEnvironment = (
      context: BrowserBridgeRequestContext | undefined,
    ): Record<string, string> => {
      if (!baseUrl) return {};
      const scopedToken = issueThreadToken(context);
      // Без треда токена нет: адрес отдаём, чтобы запрос дошёл до сервера и
      // агент прочитал причину отказа, а не упёрся в пустую переменную.
      if (scopedToken === null) return { [BROWSER_BRIDGE_URL_ENV]: baseUrl };
      return { [BROWSER_BRIDGE_URL_ENV]: baseUrl, [BROWSER_BRIDGE_TOKEN_ENV]: scopedToken };
    };

    const authorize = (authorizationHeader: string | undefined): BridgeAuthorization | null => {
      const presented = authorizationHeader?.replace(/^Bearer\s+/i, "").trim() ?? "";
      if (presented.length === 0) return null;
      const scopedContext = contextByScopedToken.get(presented);
      if (scopedContext) return { context: scopedContext, kind: "thread" };
      if (tokensEqual(presented, sharedMcpToken)) {
        return { context: undefined, kind: "shared-mcp" };
      }
      // Базовый токен машины больше не открывает ручки, но узнаётся: сессия,
      // поднятая до обновления, получает внятный отказ вместо 401.
      if (tokensEqual(presented, token)) {
        return { context: undefined, kind: "legacy" };
      }
      return null;
    };

    return {
      token,
      sharedMcpToken,
      baseUrl,
      applyEnvironment: (base, context) => {
        const overlay = scopedEnvironment(context);
        // With the bridge comes its shell client: `uno` (~/.uno/sdk/bin, sdkFiles.ts).
        const next: NodeJS.ProcessEnv = {
          ...(baseUrl ? withUnoCliOnPath(base, homedir()) : base),
          ...overlay,
        };
        if (overlay[BROWSER_BRIDGE_TOKEN_ENV] === undefined) {
          delete next[BROWSER_BRIDGE_TOKEN_ENV];
        }
        return next;
      },
      issueThreadToken,
      scopedEnvironment,
      authorize,
      publishOpenUrl: (url, context?, scope?) =>
        Ref.updateAndGet(sequenceRef, (sequence) => sequence + 1).pipe(
          Effect.map(
            (sequence) =>
              ({
                version: 1,
                type: "openUrl",
                sequence,
                url,
                ...(scope ? { scope } : {}),
                ...(context ? { context } : {}),
              }) satisfies BrowserBridgeStreamEvent,
          ),
          Effect.tap((event) => publishEvent(event)),
        ),
      publishOpenFile: (path, context?, scope?) =>
        Ref.updateAndGet(sequenceRef, (sequence) => sequence + 1).pipe(
          Effect.map(
            (sequence) =>
              ({
                version: 1,
                type: "openFile",
                sequence,
                path,
                ...(scope ? { scope } : {}),
                ...(context ? { context } : {}),
              }) satisfies BrowserBridgeStreamEvent,
          ),
          Effect.tap((event) => publishEvent(event)),
        ),
      publishCommand: (input, context?) =>
        Effect.gen(function* () {
          const commandId = randomBytes(12).toString("hex");
          const responseToken = randomBytes(24).toString("hex");
          const deferred = yield* Deferred.make<BrowserAutomationCommandResult>();
          pendingCommands.set(commandId, { responseToken, deferred });

          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "command",
            sequence,
            commandId,
            responseToken,
            resultUrl: `${baseUrl ?? ""}${BROWSER_BRIDGE_COMMAND_RESULT_PATH}`,
            input,
            ...(context ? { context } : {}),
          } satisfies BrowserBridgeStreamEvent);

          const maybeResult = yield* Deferred.await(deferred).pipe(
            Effect.timeoutOption(Duration.millis(commandTimeoutMs(input))),
            Effect.ensuring(Effect.sync(() => pendingCommands.delete(commandId))),
          );

          if (Option.isSome(maybeResult)) {
            return maybeResult.value;
          }
          return {
            ok: false,
            commandId,
            error: `Browser command timed out after ${commandTimeoutMs(input)}ms.`,
          } satisfies BrowserAutomationCommandResult;
        }),
      resolveCommandResult: (input) =>
        Effect.gen(function* () {
          const pending = pendingCommands.get(input.commandId);
          if (!pending || !tokensEqual(pending.responseToken, input.responseToken)) {
            return false;
          }
          pendingCommands.delete(input.commandId);
          yield* Deferred.succeed(pending.deferred, {
            ok: input.ok,
            commandId: input.commandId,
            ...(input.data !== undefined ? { data: input.data } : {}),
            ...(input.error !== undefined ? { error: input.error } : {}),
          });
          return true;
        }),
      publishSecretRequest: (input, context?) =>
        Effect.gen(function* () {
          // Повторный запрос того же секрета вытесняет висящий: иначе у
          // пользователя две плашки на одно имя, и значение, введённое в
          // старую, уходит агенту, который его уже не ждёт.
          const stale = [...pendingSecretRequests.entries()].find(
            ([, pending]) => pending.name === input.name && pending.cwd === input.cwd,
          );
          if (stale) {
            const [staleRequestId, stalePending] = stale;
            pendingSecretRequests.delete(staleRequestId);
            yield* Deferred.succeed(stalePending.deferred, {
              ok: false,
              name: stalePending.name,
              error: "Superseded by a newer request for the same secret.",
            });
            const staleSequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
            yield* publishEvent({
              version: 1,
              type: "secretSettled",
              sequence: staleSequence,
              requestId: staleRequestId,
            } satisfies BrowserBridgeStreamEvent);
          }

          const requestId = randomBytes(12).toString("hex");
          const responseToken = randomBytes(24).toString("hex");
          const deferred = yield* Deferred.make<SecretRequestOutcome>();

          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          const event = {
            version: 1,
            type: "secretRequest",
            sequence,
            requestId,
            responseToken,
            name: input.name,
            ...(input.description !== undefined ? { description: input.description } : {}),
            targetFile: input.targetFile,
            cwd: input.cwd,
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
            ...(context ? { context } : {}),
          } satisfies BridgeSecretRequestEvent;
          pendingSecretRequests.set(requestId, {
            responseToken,
            deferred,
            name: input.name,
            targetFile: input.targetFile,
            cwd: input.cwd,
            ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
            ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
            ...(context ? { context } : {}),
            event,
          });
          yield* publishEvent(event);

          const holdMs =
            input.holdMs !== undefined && input.holdMs > 0
              ? Math.min(MAX_SECRET_HOLD_MS, input.holdMs)
              : 0;
          // 0 is allowed only for a held request: nobody to ask right now.
          const timeoutMs =
            holdMs > 0 && input.timeoutMs === 0 ? 0 : secretRequestTimeoutMs(input.timeoutMs);
          const maybeOutcome =
            timeoutMs === 0
              ? Option.none<SecretRequestOutcome>()
              : yield* Deferred.await(deferred).pipe(
                  Effect.timeoutOption(Duration.millis(timeoutMs)),
                  Effect.ensuring(
                    Effect.sync(() => {
                      if (holdMs === 0) pendingSecretRequests.delete(requestId);
                    }),
                  ),
                );

          if (Option.isSome(maybeOutcome)) {
            pendingSecretRequests.delete(requestId);
            return maybeOutcome.value;
          }
          const stillPending = pendingSecretRequests.get(requestId);
          if (holdMs > 0 && stillPending !== undefined) {
            stillPending.lateOutcome = (outcome) =>
              input.onLateOutcome ? input.onLateOutcome(outcome) : Effect.void;
            // Expire it later: drop the card if it is still the same request.
            yield* Effect.sleep(Duration.millis(holdMs)).pipe(
              Effect.andThen(
                Effect.gen(function* () {
                  if (pendingSecretRequests.get(requestId) !== stillPending) return;
                  pendingSecretRequests.delete(requestId);
                  const expiredSequence = yield* Ref.updateAndGet(
                    sequenceRef,
                    (value) => value + 1,
                  );
                  yield* publishEvent({
                    version: 1,
                    type: "secretSettled",
                    sequence: expiredSequence,
                    requestId,
                  } satisfies BrowserBridgeStreamEvent);
                }),
              ),
              Effect.forkDetach,
            );
            return {
              ok: false,
              queued: true,
              name: input.name,
              requestId,
              error:
                "The person hasn't answered yet. The request stays open in Uno Work (and their Inbox); when they enter it, the value is saved to the env file and this chat gets a message.",
            } satisfies SecretRequestOutcome;
          }
          const settledSequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "secretSettled",
            sequence: settledSequence,
            requestId,
          } satisfies BrowserBridgeStreamEvent);
          return {
            ok: false,
            error: `Secret request timed out after ${timeoutMs}ms — the user didn't respond.`,
          } satisfies SecretRequestOutcome;
        }),
      peekSecretRequest: (input) =>
        Effect.sync(() => {
          const pending = pendingSecretRequests.get(input.requestId);
          if (!pending || !tokensEqual(pending.responseToken, input.responseToken)) {
            return null;
          }
          return {
            name: pending.name,
            targetFile: pending.targetFile,
            cwd: pending.cwd,
            ...(pending.purpose !== undefined ? { purpose: pending.purpose } : {}),
            ...(pending.projectId !== undefined ? { projectId: pending.projectId } : {}),
            ...(pending.context !== undefined ? { context: pending.context } : {}),
          };
        }),
      completeSecretRequest: (input) =>
        Effect.gen(function* () {
          const pending = pendingSecretRequests.get(input.requestId);
          if (!pending || !tokensEqual(pending.responseToken, input.responseToken)) {
            return false;
          }
          pendingSecretRequests.delete(input.requestId);
          yield* Deferred.succeed(pending.deferred, input.outcome);
          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "secretSettled",
            sequence,
            requestId: input.requestId,
          } satisfies BrowserBridgeStreamEvent);
          if (pending.lateOutcome) {
            yield* pending
              .lateOutcome(input.outcome)
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("secret request: late answer handler failed", { cause }),
                ),
              );
          }
          return true;
        }),
      requestToolApproval: (input, context?) =>
        Effect.gen(function* () {
          const subscribers = yield* Ref.get(subscriberCountRef);
          const requestId = input.requestId ?? randomBytes(12).toString("hex");
          input.onRequestId?.(requestId);
          const responseToken = randomBytes(24).toString("hex");
          const deferred = yield* Deferred.make<LateToolApprovalOutcome>();
          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          const event = {
            version: 1,
            type: "toolApprovalRequest",
            sequence,
            requestId,
            responseToken,
            tool: input.tool,
            title: input.title,
            ...(input.detail !== undefined ? { detail: input.detail } : {}),
            sensitive: input.sensitive,
            ...(input.clientAction ? { clientAction: input.clientAction } : {}),
            ...(context ? { context } : {}),
          } satisfies BridgeToolApprovalRequestEvent;
          pendingToolApprovals.set(requestId, { responseToken, deferred, event });
          yield* publishEvent(event);

          const expire = Effect.gen(function* () {
            pendingToolApprovals.delete(requestId);
            const settledSequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
            yield* publishEvent({
              version: 1,
              type: "toolApprovalSettled",
              sequence: settledSequence,
              requestId,
            } satisfies BrowserBridgeStreamEvent);
          });

          const late = input.late;
          if (late === undefined) {
            const maybeOutcome = yield* Deferred.await(deferred).pipe(
              Effect.timeoutOption(Duration.millis(approvalTimeoutMs(input.timeoutMs))),
            );
            if (Option.isSome(maybeOutcome)) {
              pendingToolApprovals.delete(requestId);
              return maybeOutcome.value;
            }
            yield* expire;
            return "timeout" as const;
          }

          // Nobody to look at the card right now: don't hold the caller.
          const syncWaitMs = subscribers === 0 ? 0 : Math.max(0, late.syncWaitMs);
          const startedAt = yield* Clock.currentTimeMillis;
          const quick =
            syncWaitMs === 0
              ? Option.none<LateToolApprovalOutcome>()
              : yield* Deferred.await(deferred).pipe(
                  Effect.timeoutOption(Duration.millis(Math.min(syncWaitMs, late.holdMs))),
                );
          if (Option.isSome(quick)) {
            pendingToolApprovals.delete(requestId);
            return quick.value;
          }
          const untilMs = Math.max(
            startedAt + late.holdMs,
            (yield* Clock.currentTimeMillis) + 1_000,
          );
          yield* awaitAnswerUntil(deferred, untilMs).pipe(
            Effect.flatMap((answer) =>
              Option.isSome(answer)
                ? Effect.sync(() => pendingToolApprovals.delete(requestId)).pipe(
                    Effect.as<LateToolApprovalOutcome>(answer.value),
                  )
                : expire.pipe(Effect.as<LateToolApprovalOutcome>("timeout")),
            ),
            Effect.flatMap((outcome) => late.onLateOutcome(outcome)),
            Effect.catchCause((cause) =>
              Effect.logWarning("tool approval: late answer handler failed", { cause }),
            ),
            Effect.forkDetach,
          );
          return "queued" as const;
        }),
      completeToolApprovalById: (input) =>
        Effect.gen(function* () {
          const pending = pendingToolApprovals.get(input.requestId);
          if (!pending) return false;
          pendingToolApprovals.delete(input.requestId);
          yield* Deferred.succeed(pending.deferred, input.approved ? "approved" : "denied");
          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "toolApprovalSettled",
            sequence,
            requestId: input.requestId,
          } satisfies BrowserBridgeStreamEvent);
          return true;
        }),
      expireToolApproval: (input) =>
        Effect.gen(function* () {
          const pending = pendingToolApprovals.get(input.requestId);
          if (!pending) return false;
          pendingToolApprovals.delete(input.requestId);
          yield* Deferred.succeed(pending.deferred, "timeout");
          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "toolApprovalSettled",
            sequence,
            requestId: input.requestId,
          } satisfies BrowserBridgeStreamEvent);
          return true;
        }),
      completeToolApproval: (input) =>
        Effect.gen(function* () {
          const pending = pendingToolApprovals.get(input.requestId);
          if (!pending || !tokensEqual(pending.responseToken, input.responseToken)) {
            return false;
          }
          pendingToolApprovals.delete(input.requestId);
          yield* Deferred.succeed(pending.deferred, input.approved ? "approved" : "denied");
          const sequence = yield* Ref.updateAndGet(sequenceRef, (value) => value + 1);
          yield* publishEvent({
            version: 1,
            type: "toolApprovalSettled",
            sequence,
            requestId: input.requestId,
          } satisfies BrowserBridgeStreamEvent);
          return true;
        }),
      publishOpenInApp: (input, context?) =>
        Ref.updateAndGet(sequenceRef, (sequence) => sequence + 1).pipe(
          Effect.map(
            (sequence) =>
              ({
                version: 1,
                type: "openInApp",
                sequence,
                view: input.view,
                path: input.path,
                ...(input.name !== undefined ? { name: input.name } : {}),
                ...(context ? { context } : {}),
              }) satisfies BrowserBridgeStreamEvent,
          ),
          Effect.tap((event) => publishEvent(event)),
        ),
      get stream() {
        return this.streamFrom(undefined);
      },
      streamFrom(fromSequenceExclusive) {
        return Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(pubsub);
            const missed = missedBridgeEvents({
              recent: recentEvents,
              fromSequenceExclusive,
              currentSequence: yield* Ref.get(sequenceRef),
              now: Date.now(),
              isPendingCommand: (commandId) => pendingCommands.has(commandId),
            });
            const lastReplayed = missed.at(-1)?.sequence ?? 0;
            yield* Ref.update(subscriberCountRef, (count) => count + 1);
            // Реплей висящих запросов секретов: клиент мог перезагрузиться или
            // переподключиться после публикации — без реплея плашка теряется,
            // а агент ждёт до таймаута. Снимок берётся после подписки: дубль
            // клиент дедуплицирует по requestId, а settled-событие, успевшее
            // между подпиской и снимком, придёт следом и снимет плашку.
            const pendingReplay = [
              ...[...pendingSecretRequests.values()].map(
                (pending) => pending.event as BrowserBridgeStreamEvent,
              ),
              ...[...pendingToolApprovals.values()].map(
                (pending) => pending.event as BrowserBridgeStreamEvent,
              ),
            ];
            return Stream.fromIterable([...pendingReplay, ...missed]).pipe(
              // Published between the subscription and the buffer read: in both.
              Stream.concat(
                Stream.fromSubscription(subscription).pipe(
                  Stream.filter((event) => event.sequence > lastReplayed),
                ),
              ),
              Stream.ensuring(Ref.update(subscriberCountRef, (count) => count - 1)),
            );
          }),
        );
      },
      hasSubscribers: Ref.get(subscriberCountRef).pipe(Effect.map((count) => count > 0)),
      subscriberCount: Ref.get(subscriberCountRef),
    } satisfies BrowserBridgeShape;
  });

export const BrowserBridgeLive = Layer.effect(
  BrowserBridge,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return yield* makeBrowserBridge({
      token: randomBytes(24).toString("hex"),
      baseUrl: config.port > 0 ? `http://127.0.0.1:${config.port}` : undefined,
    });
  }),
);

export const BrowserBridgeTest = Layer.effect(
  BrowserBridge,
  makeBrowserBridge({ token: "test-browser-bridge-token", baseUrl: undefined }),
);
