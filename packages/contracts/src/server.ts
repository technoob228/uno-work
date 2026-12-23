import { Effect, Schema } from "effect";
import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import { ServerAuthDescriptor } from "./auth.ts";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { KeybindingCommand, KeybindingRule, ResolvedKeybindingsConfig } from "./keybindings.ts";
import { EditorId } from "./editor.ts";
import { ModelCapabilities } from "./model.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ServerSettings } from "./settings.ts";

const KeybindingsMalformedConfigIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.malformed-config"),
  message: TrimmedNonEmptyString,
});

const KeybindingsInvalidEntryIssue = Schema.Struct({
  kind: Schema.Literal("keybindings.invalid-entry"),
  message: TrimmedNonEmptyString,
  index: Schema.Number,
});

export const ServerConfigIssue = Schema.Union([
  KeybindingsMalformedConfigIssue,
  KeybindingsInvalidEntryIssue,
]);
export type ServerConfigIssue = typeof ServerConfigIssue.Type;

const ServerConfigIssues = Schema.Array(ServerConfigIssue);

export const ServerProviderState = Schema.Literals(["ready", "warning", "error", "disabled"]);
export type ServerProviderState = typeof ServerProviderState.Type;

export const ServerProviderAuthStatus = Schema.Literals([
  "authenticated",
  "unauthenticated",
  "unknown",
]);
export type ServerProviderAuthStatus = typeof ServerProviderAuthStatus.Type;

export const ServerProviderAuth = Schema.Struct({
  status: ServerProviderAuthStatus,
  type: Schema.optional(TrimmedNonEmptyString),
  label: Schema.optional(TrimmedNonEmptyString),
  email: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderAuth = typeof ServerProviderAuth.Type;

export const ServerProviderModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  shortName: Schema.optional(TrimmedNonEmptyString),
  subProvider: Schema.optional(TrimmedNonEmptyString),
  isCustom: Schema.Boolean,
  capabilities: Schema.NullOr(ModelCapabilities),
  /**
   * Other names the harness itself gives this model — Claude Code resolves
   * `fable` to its default Fable, so "fable" means what the installed CLI
   * means by it (resolveSelectableModel). Absent from older servers.
   */
  aliases: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  /**
   * The harness's own recommended model for this sign-in — Claude Code's
   * "Default (recommended)", Codex's `isDefault` (14.11, Misha: which model
   * is the strongest comes from the CLI, not a list in Uno Work). Absent from
   * older servers and harnesses that don't say.
   */
  isDefault: Schema.optional(Schema.Boolean),
});
export type ServerProviderModel = typeof ServerProviderModel.Type;

export const ServerProviderSlashCommandInput = Schema.Struct({
  hint: TrimmedNonEmptyString,
});
export type ServerProviderSlashCommandInput = typeof ServerProviderSlashCommandInput.Type;

export const ServerProviderSlashCommand = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  input: Schema.optional(ServerProviderSlashCommandInput),
});
export type ServerProviderSlashCommand = typeof ServerProviderSlashCommand.Type;

export const ServerProviderSkill = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  path: TrimmedNonEmptyString,
  scope: Schema.optional(TrimmedNonEmptyString),
  enabled: Schema.Boolean,
  displayName: Schema.optional(TrimmedNonEmptyString),
  shortDescription: Schema.optional(TrimmedNonEmptyString),
});
export type ServerProviderSkill = typeof ServerProviderSkill.Type;

/**
 * Availability of a configured provider instance from the runtime's POV.
 *
 *  - `available` — the build ships this driver and an instance is wired
 *    up. Default for legacy snapshots produced from the closed
 *    `ServerSettings.providers` map.
 *  - `unavailable` — the user's `ServerSettings.providerInstances` (or a
 *    persisted thread / session binding) references a driver this build
 *    doesn't ship. Common after rolling back from a fork or PR branch
 *    that introduced a new driver. The snapshot is preserved so the UI
 *    can render "missing driver" affordances and so the data round-trips
 *    when the user moves back to the fork.
 *
 * Snapshots with `availability: "unavailable"` MUST set
 * `installed: false` and `enabled: false`; the runtime refuses turn
 * starts against them with a structured error.
 */
export const ServerProviderAvailability = Schema.Literals(["available", "unavailable"]);
export type ServerProviderAvailability = typeof ServerProviderAvailability.Type;

export const ServerProviderContinuation = Schema.Struct({
  groupKey: TrimmedNonEmptyString,
});
export type ServerProviderContinuation = typeof ServerProviderContinuation.Type;

export const ServerProvider = Schema.Struct({
  // Routing key for the configured instance this snapshot represents. This
  // is the only stable identity consumers may use for provider routing.
  instanceId: ProviderInstanceId,
  // Open driver kind slug that selects the implementation handling this
  // instance. It is metadata/capability context, not a routing key.
  driver: ProviderDriverKind,
  displayName: Schema.optional(TrimmedNonEmptyString),
  accentColor: Schema.optional(TrimmedNonEmptyString),
  badgeLabel: Schema.optional(TrimmedNonEmptyString),
  // Short text icon (one emoji or two letters) for drivers without a brand
  // icon — custom ACP harnesses set it from their config.
  iconText: Schema.optional(TrimmedNonEmptyString),
  continuation: Schema.optional(ServerProviderContinuation),
  showInteractionModeToggle: Schema.optional(Schema.Boolean),
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  version: Schema.NullOr(TrimmedNonEmptyString),
  status: ServerProviderState,
  auth: ServerProviderAuth,
  checkedAt: IsoDateTime,
  message: Schema.optional(TrimmedNonEmptyString),
  // The installed CLI is older than the newest models need; installing the
  // harness again updates it (Settings shows "Update").
  updateAvailable: Schema.optional(Schema.Boolean),
  // The newest model the installed CLI is too old for, while Uno Work updates
  // that CLI by itself: it is on its way, nobody has to do anything.
  updatingForModel: Schema.optional(TrimmedNonEmptyString),
  // Optional for back-compat: every legacy producer omits this field and
  // an absent value is interpreted as `"available"` by consumers (see
  // `isProviderAvailable`). New `ProviderInstanceRegistry` outputs set it
  // explicitly so the UI can render unavailable shadows from
  // `ServerSettings.providerInstances`.
  availability: Schema.optional(ServerProviderAvailability),
  // Human-readable reason populated when `availability === "unavailable"`.
  // Surfaces in the UI alongside the missing-driver affordance.
  unavailableReason: Schema.optional(TrimmedNonEmptyString),
  models: Schema.Array(ServerProviderModel),
  slashCommands: Schema.Array(ServerProviderSlashCommand).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  skills: Schema.Array(ServerProviderSkill).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type ServerProvider = typeof ServerProvider.Type;

export const ServerProviders = Schema.Array(ServerProvider);
export type ServerProviders = typeof ServerProviders.Type;

/**
 * Treat the optional `availability` as "available" when absent. This is
 * the rule legacy producers (which omit the field) and new producers
 * (which set it explicitly) agree on so consumers never have to thread
 * `?? "available"` defaults through their code paths.
 */
export const isProviderAvailable = (snapshot: ServerProvider): boolean =>
  snapshot.availability !== "unavailable";

export const ServerObservability = Schema.Struct({
  logsDirectoryPath: TrimmedNonEmptyString,
  localTracingEnabled: Schema.Boolean,
  otlpTracesUrl: Schema.optional(TrimmedNonEmptyString),
  otlpTracesEnabled: Schema.Boolean,
  otlpMetricsUrl: Schema.optional(TrimmedNonEmptyString),
  otlpMetricsEnabled: Schema.Boolean,
});
export type ServerObservability = typeof ServerObservability.Type;

export const ServerConfig = Schema.Struct({
  environment: ExecutionEnvironmentDescriptor,
  auth: ServerAuthDescriptor,
  cwd: TrimmedNonEmptyString,
  keybindingsConfigPath: TrimmedNonEmptyString,
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
  providers: ServerProviders,
  availableEditors: Schema.Array(EditorId),
  observability: ServerObservability,
  settings: ServerSettings,
});
export type ServerConfig = typeof ServerConfig.Type;

export const ServerUpsertKeybindingInput = KeybindingRule;
export type ServerUpsertKeybindingInput = typeof ServerUpsertKeybindingInput.Type;

export const ServerUpsertKeybindingResult = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerUpsertKeybindingResult = typeof ServerUpsertKeybindingResult.Type;

/** Back to the default keys of a command: its rules leave keybindings.json. */
export const ServerRemoveKeybindingInput = Schema.Struct({ command: KeybindingCommand });
export type ServerRemoveKeybindingInput = typeof ServerRemoveKeybindingInput.Type;

export const ServerConfigUpdatedPayload = Schema.Struct({
  issues: ServerConfigIssues,
  providers: ServerProviders,
  settings: Schema.optional(ServerSettings),
});
export type ServerConfigUpdatedPayload = typeof ServerConfigUpdatedPayload.Type;

export const ServerConfigKeybindingsUpdatedPayload = Schema.Struct({
  keybindings: ResolvedKeybindingsConfig,
  issues: ServerConfigIssues,
});
export type ServerConfigKeybindingsUpdatedPayload =
  typeof ServerConfigKeybindingsUpdatedPayload.Type;

export const ServerConfigProviderStatusesPayload = Schema.Struct({
  providers: ServerProviders,
});
export type ServerConfigProviderStatusesPayload = typeof ServerConfigProviderStatusesPayload.Type;

export const ServerConfigSettingsUpdatedPayload = Schema.Struct({
  settings: ServerSettings,
});
export type ServerConfigSettingsUpdatedPayload = typeof ServerConfigSettingsUpdatedPayload.Type;

export const ServerConfigStreamSnapshotEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("snapshot"),
  config: ServerConfig,
});
export type ServerConfigStreamSnapshotEvent = typeof ServerConfigStreamSnapshotEvent.Type;

export const ServerConfigStreamKeybindingsUpdatedEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("keybindingsUpdated"),
  payload: ServerConfigKeybindingsUpdatedPayload,
});
export type ServerConfigStreamKeybindingsUpdatedEvent =
  typeof ServerConfigStreamKeybindingsUpdatedEvent.Type;

export const ServerConfigStreamProviderStatusesEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("providerStatuses"),
  payload: ServerConfigProviderStatusesPayload,
});
export type ServerConfigStreamProviderStatusesEvent =
  typeof ServerConfigStreamProviderStatusesEvent.Type;

export const ServerConfigStreamSettingsUpdatedEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("settingsUpdated"),
  payload: ServerConfigSettingsUpdatedPayload,
});
export type ServerConfigStreamSettingsUpdatedEvent =
  typeof ServerConfigStreamSettingsUpdatedEvent.Type;

export const ServerConfigStreamEvent = Schema.Union([
  ServerConfigStreamSnapshotEvent,
  ServerConfigStreamKeybindingsUpdatedEvent,
  ServerConfigStreamProviderStatusesEvent,
  ServerConfigStreamSettingsUpdatedEvent,
]);
export type ServerConfigStreamEvent = typeof ServerConfigStreamEvent.Type;

export const ServerLifecycleReadyPayload = Schema.Struct({
  at: IsoDateTime,
  environment: ExecutionEnvironmentDescriptor,
});
export type ServerLifecycleReadyPayload = typeof ServerLifecycleReadyPayload.Type;

export const ServerLifecycleWelcomePayload = Schema.Struct({
  environment: ExecutionEnvironmentDescriptor,
  cwd: TrimmedNonEmptyString,
  projectName: TrimmedNonEmptyString,
  bootstrapProjectId: Schema.optional(ProjectId),
  bootstrapThreadId: Schema.optional(ThreadId),
});
export type ServerLifecycleWelcomePayload = typeof ServerLifecycleWelcomePayload.Type;

export const ServerLifecycleStreamWelcomeEvent = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeInt,
  type: Schema.Literal("welcome"),
  payload: ServerLifecycleWelcomePayload,
});
export type ServerLifecycleStreamWelcomeEvent = typeof ServerLifecycleStreamWelcomeEvent.Type;

export const ServerLifecycleStreamReadyEvent = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeInt,
  type: Schema.Literal("ready"),
  payload: ServerLifecycleReadyPayload,
});
export type ServerLifecycleStreamReadyEvent = typeof ServerLifecycleStreamReadyEvent.Type;

export const ServerLifecycleStreamEvent = Schema.Union([
  ServerLifecycleStreamWelcomeEvent,
  ServerLifecycleStreamReadyEvent,
]);
export type ServerLifecycleStreamEvent = typeof ServerLifecycleStreamEvent.Type;

/**
 * Where a bridge request came from: the harness thread and/or its working
 * directory. Clients use it to route the event into the matching project's
 * browser pane instead of whichever project is currently on screen. Absent on
 * requests from legacy tokens or callers that did not identify themselves.
 */
export const BrowserBridgeRequestContext = Schema.Struct({
  threadId: Schema.optional(Schema.String),
  cwd: Schema.optional(Schema.String),
});
export type BrowserBridgeRequestContext = typeof BrowserBridgeRequestContext.Type;

/**
 * Уровень вкладки правой панели: `chat` — только в треде-источнике (по
 * умолчанию), `project` — во всех чатах проекта, `global` — всегда и везде.
 * Клиент кладёт вкладку в бакет соответствующего уровня.
 */
export const PreviewTabScope = Schema.Literals(["chat", "project", "global"]);
export type PreviewTabScope = typeof PreviewTabScope.Type;

/**
 * Events pushed to clients when a harness (or any local process holding the
 * bridge token) asks the app to open a URL in the built-in browser pane.
 */
export const BrowserBridgeOpenUrlEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("openUrl"),
  sequence: NonNegativeInt,
  url: Schema.String,
  scope: Schema.optional(PreviewTabScope),
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BrowserBridgeOpenUrlEvent = typeof BrowserBridgeOpenUrlEvent.Type;

/**
 * Событие «открой локальный файл в правой панели предпросмотра». Путь —
 * абсолютный (после серверной нормализации `~`); клиент лениво читает
 * содержимое через `filesystem.readFile` своего окружения.
 */
export const BrowserBridgeOpenFileEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("openFile"),
  sequence: NonNegativeInt,
  path: Schema.String,
  scope: Schema.optional(PreviewTabScope),
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BrowserBridgeOpenFileEvent = typeof BrowserBridgeOpenFileEvent.Type;

export const BrowserAutomationCommandName = Schema.Literals([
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
  // Агент просит человека (логин, капча, 2FA, решение) и ждёт, пока браузер
  // вернут. Только у браузера самой машины — см. browserLive.ts.
  "requestHelp",
  // Автозаполнение логина из хранилища кредов. НЕ доступна харнессам: команда
  // не входит в allowlist bridge-эндпоинта, её публикует только сервер по
  // явному действию пользователя (`vault.fill`), уже подставив значения.
  "fillCredential",
]);
export type BrowserAutomationCommandName = typeof BrowserAutomationCommandName.Type;

export const BrowserAutomationCommandInput = Schema.Struct({
  command: BrowserAutomationCommandName,
  url: Schema.optional(Schema.String),
  selector: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  value: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  script: Schema.optional(Schema.String),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  /**
   * Конкретная вкладка-адресат (`fillCredential`): пользователь нажал «заполнить»
   * на видимой вкладке, и подставить значения надо именно в неё, а не в ту, что
   * выбрал бы роутинг по уровню.
   */
  tabId: Schema.optional(Schema.String),
  /** Логин для `fillCredential` — подставляет сервер, не агент. */
  username: Schema.optional(Schema.String),
  /**
   * Пароль для `fillCredential`. Единственное место, где секрет из хранилища
   * доходит до исполнителя; в переписку и в контекст модели не попадает.
   */
  password: Schema.optional(Schema.String),
  // Полностраничный скриншот. Поддержан серверным headless-исполнителем;
  // клиентский webview снимает только видимую область и игнорирует флаг.
  fullPage: Schema.optional(Schema.Boolean),
  timeoutMs: Schema.optional(NonNegativeInt),
});
export type BrowserAutomationCommandInput = typeof BrowserAutomationCommandInput.Type;

export const BrowserAutomationCommandResult = Schema.Struct({
  ok: Schema.Boolean,
  commandId: Schema.String,
  data: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.String),
});
export type BrowserAutomationCommandResult = typeof BrowserAutomationCommandResult.Type;

export const BrowserBridgeCommandEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("command"),
  sequence: NonNegativeInt,
  commandId: Schema.String,
  responseToken: Schema.String,
  resultUrl: Schema.String,
  input: BrowserAutomationCommandInput,
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BrowserBridgeCommandEvent = typeof BrowserBridgeCommandEvent.Type;

/**
 * Запрос секрета от агента: приложение показывает пользователю маскированный
 * input, значение пишется сервером в env-файл проекта и НИКОГДА не попадает в
 * транскрипт чата. Событие несёт только метаданные (имя переменной, описание,
 * целевой файл) — самого значения здесь нет и быть не может.
 */
export const BridgeSecretRequestEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("secretRequest"),
  sequence: NonNegativeInt,
  requestId: Schema.String,
  responseToken: Schema.String,
  /** Имя переменной окружения, например OPENAI_API_KEY. */
  name: Schema.String,
  /** Что это и где взять — текст от агента для пользователя. */
  description: Schema.optional(Schema.String),
  /** Env-файл относительно корня проекта (.env, .env.local, …). */
  targetFile: Schema.String,
  /** Корень проекта, в чей env-файл сервер запишет значение. */
  cwd: Schema.String,
  /**
   * `assistant-telegram-bot` (assistant_connect, 05.10): the token of the
   * assistant's own bot from @BotFather. It goes into the assistant's Telegram
   * settings, not into an env file (`targetFile`/`cwd` unused); the card says
   * "Create your assistant's bot" with Open @BotFather.
   */
  purpose: Schema.optional(Schema.Literal("assistant-telegram-bot")),
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BridgeSecretRequestEvent = typeof BridgeSecretRequestEvent.Type;

/** Запрос секрета закрыт (сохранён/отклонён/таймаут) — клиенты убирают панель. */
export const BridgeSecretSettledEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("secretSettled"),
  sequence: NonNegativeInt,
  requestId: Schema.String,
});
export type BridgeSecretSettledEvent = typeof BridgeSecretSettledEvent.Type;

/**
 * An agent asks the person to allow one action of the `uno-work` MCP server
 * (show an app on the internet, publish a site, remove an app…). The app
 * shows Allow / Deny above the chat's composer; the answer goes to
 * `/api/uno-work/approval/result` with `responseToken`.
 */
export const BridgeToolApprovalRequestEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("toolApprovalRequest"),
  sequence: NonNegativeInt,
  requestId: Schema.String,
  responseToken: Schema.String,
  /** MCP tool name, e.g. `app_show_on_internet`. */
  tool: Schema.String,
  /** One line in plain words: "Show “Notes” on the internet". */
  title: Schema.String,
  /** Optional detail: what exactly happens. */
  detail: Schema.optional(Schema.String),
  /** Always asks (exposes, deletes or costs something) — not only in Ask mode. */
  sensitive: Schema.Boolean,
  /**
   * What the app does itself when the person presses Allow, before it
   * answers: `site-unpublish` takes the site down with the person's own Uno
   * session (a computer's token may not delete sites). The tool then checks
   * the result; an app that doesn't know the action just answers.
   */
  clientAction: Schema.optional(
    Schema.Struct({
      kind: Schema.Literal("site-unpublish"),
      slug: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/)),
      /** The site's address, so the app can close the panel tabs still showing it. */
      url: Schema.optional(Schema.String),
    }),
  ),
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BridgeToolApprovalRequestEvent = typeof BridgeToolApprovalRequestEvent.Type;

/** The approval was answered, timed out or withdrawn — clients drop the card. */
export const BridgeToolApprovalSettledEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("toolApprovalSettled"),
  sequence: NonNegativeInt,
  requestId: Schema.String,
});
export type BridgeToolApprovalSettledEvent = typeof BridgeToolApprovalSettledEvent.Type;

/**
 * An agent asks to show a file in the app's own Office or Files view (not in
 * the right panel). Clients switch views only when the person is looking at
 * the chat the event came from; otherwise they offer it as a notice.
 */
export const BridgeOpenInAppEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("openInApp"),
  sequence: NonNegativeInt,
  /**
   * `app`: `path` is the public address of an app of the computer (open_in_panel).
   * `connect-telegram`: the assistant's Connect Telegram window (assistant_connect); `path` is empty.
   */
  view: Schema.Literals(["office", "files", "app", "connect-telegram"]),
  path: Schema.String,
  /** `app`: its name for the panel tab. */
  name: Schema.optional(Schema.String),
  context: Schema.optional(BrowserBridgeRequestContext),
});
export type BridgeOpenInAppEvent = typeof BridgeOpenInAppEvent.Type;

export const BrowserBridgeStreamEvent = Schema.Union([
  BrowserBridgeOpenUrlEvent,
  BrowserBridgeOpenFileEvent,
  BrowserBridgeCommandEvent,
  BridgeSecretRequestEvent,
  BridgeSecretSettledEvent,
  BridgeToolApprovalRequestEvent,
  BridgeToolApprovalSettledEvent,
  BridgeOpenInAppEvent,
]);
export type BrowserBridgeStreamEvent = typeof BrowserBridgeStreamEvent.Type;

export const ServerProviderUpdatedPayload = Schema.Struct({
  providers: ServerProviders,
});
export type ServerProviderUpdatedPayload = typeof ServerProviderUpdatedPayload.Type;

export const ServerTraceDiagnosticsErrorKind = Schema.Literals([
  "trace-file-not-found",
  "trace-file-read-failed",
]);
export type ServerTraceDiagnosticsErrorKind = typeof ServerTraceDiagnosticsErrorKind.Type;

export const ServerTraceDiagnosticsSpanSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  count: NonNegativeInt,
  failureCount: NonNegativeInt,
  totalDurationMs: Schema.Number,
  averageDurationMs: Schema.Number,
  maxDurationMs: Schema.Number,
});
export type ServerTraceDiagnosticsSpanSummary = typeof ServerTraceDiagnosticsSpanSummary.Type;

export const ServerTraceDiagnosticsFailureSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  cause: TrimmedNonEmptyString,
  count: NonNegativeInt,
  lastSeenAt: Schema.DateTimeUtc,
  traceId: TrimmedNonEmptyString,
  spanId: TrimmedNonEmptyString,
});
export type ServerTraceDiagnosticsFailureSummary = typeof ServerTraceDiagnosticsFailureSummary.Type;

export const ServerTraceDiagnosticsRecentFailure = Schema.Struct({
  name: TrimmedNonEmptyString,
  cause: TrimmedNonEmptyString,
  durationMs: Schema.Number,
  endedAt: Schema.DateTimeUtc,
  traceId: TrimmedNonEmptyString,
  spanId: TrimmedNonEmptyString,
});
export type ServerTraceDiagnosticsRecentFailure = typeof ServerTraceDiagnosticsRecentFailure.Type;

export const ServerTraceDiagnosticsSpanOccurrence = Schema.Struct({
  name: TrimmedNonEmptyString,
  durationMs: Schema.Number,
  endedAt: Schema.DateTimeUtc,
  traceId: TrimmedNonEmptyString,
  spanId: TrimmedNonEmptyString,
});
export type ServerTraceDiagnosticsSpanOccurrence = typeof ServerTraceDiagnosticsSpanOccurrence.Type;

export const ServerTraceDiagnosticsLogEvent = Schema.Struct({
  spanName: TrimmedNonEmptyString,
  level: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
  seenAt: Schema.DateTimeUtc,
  traceId: TrimmedNonEmptyString,
  spanId: TrimmedNonEmptyString,
});
export type ServerTraceDiagnosticsLogEvent = typeof ServerTraceDiagnosticsLogEvent.Type;

export const ServerTraceDiagnosticsResult = Schema.Struct({
  traceFilePath: TrimmedNonEmptyString,
  scannedFilePaths: Schema.Array(TrimmedNonEmptyString),
  readAt: Schema.DateTimeUtc,
  recordCount: NonNegativeInt,
  parseErrorCount: NonNegativeInt,
  firstSpanAt: Schema.Option(Schema.DateTimeUtc),
  lastSpanAt: Schema.Option(Schema.DateTimeUtc),
  failureCount: NonNegativeInt,
  interruptionCount: NonNegativeInt,
  slowSpanThresholdMs: NonNegativeInt,
  slowSpanCount: NonNegativeInt,
  logLevelCounts: Schema.Record(TrimmedNonEmptyString, NonNegativeInt),
  topSpansByCount: Schema.Array(ServerTraceDiagnosticsSpanSummary),
  slowestSpans: Schema.Array(ServerTraceDiagnosticsSpanOccurrence),
  commonFailures: Schema.Array(ServerTraceDiagnosticsFailureSummary),
  latestFailures: Schema.Array(ServerTraceDiagnosticsRecentFailure),
  latestWarningAndErrorLogs: Schema.Array(ServerTraceDiagnosticsLogEvent),
  partialFailure: Schema.Option(Schema.Boolean),
  error: Schema.Option(
    Schema.Struct({
      kind: ServerTraceDiagnosticsErrorKind,
      message: TrimmedNonEmptyString,
    }),
  ),
});
export type ServerTraceDiagnosticsResult = typeof ServerTraceDiagnosticsResult.Type;
