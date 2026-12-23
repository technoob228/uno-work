/**
 * HermesAcpSupport — spawn/runtime/model-selection helpers for `hermes acp`.
 *
 * Особенности Hermes (сняты пробами, 2026-07-04):
 *
 *   - LLM строго через Uno Gateway: провайдер `openai-api` пинится env-парой
 *     `HERMES_INFERENCE_PROVIDER` + `OPENAI_API_KEY`/`OPENAI_BASE_URL`
 *     (config.yaml ключ Hermes игнорирует, читает только env).
 *   - Изоляция от пользовательского ~/.hermes через `HERMES_HOME`.
 *   - `session/set_model` принимает `provider:model`, НО когда целевой
 *     провайдер совпадает с текущим, hermes прогоняет модель через
 *     detect_provider_for_model и namespaced-id (`anthropic/...`) угоняется
 *     в openrouter (модель есть в его каталоге) — ключ становится невалидным
 *     и все turn'ы падают в 401. Обход: детерминированная пара вызовов —
 *     сначала `openrouter:<model>` (чистая смена провайдера, без detection),
 *     затем `openai-api:<model>` (target != current → detection не
 *     запускается, base_url берётся из env). Проверено живым прогоном.
 *   - Модели НЕ config options (configOptions всегда пуст) — cursor-путь
 *     `setModel`→`set_config_option` не работает, только нативные
 *     `session/set_model` / `session/set_mode` через raw request.
 *   - Режимы — только edit-approval политики: default / accept_edits /
 *     dont_ask.
 *
 * @module HermesAcpSupport
 */
import type {
  AssistantLlmProvider,
  HermesSettings,
  RuntimeMode,
  SubscriptionLlmProvider,
} from "@t3tools/contracts";
import {
  HERMES_SUBSCRIPTION_PROVIDER_IDS,
  MANAGER_CALLER_THREAD_HEADER,
  UNO_GATEWAY_BASE_URL,
} from "@t3tools/contracts";
import { createHash } from "node:crypto";

import { Effect, Layer, Scope } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { gatewayBaseUrlForApp, isAppLabel } from "../../appSdk/appTaskLabel.ts";
import type { HarnessSandboxSpec } from "../../sandbox/harnessSandbox.ts";
import {
  ACP_HARNESS_FORCE_KILL_AFTER_MS,
  AcpSessionRuntime,
  type AcpSessionRuntimeOptions,
  type AcpSessionRuntimeShape,
  type AcpSpawnInput,
} from "./AcpSessionRuntime.ts";

/** Провайдер-неймспейс Hermes для кастомного OpenAI-совместимого эндпоинта. */
export const HERMES_GATEWAY_PROVIDER = "openai-api";
/** Промежуточный провайдер в двойном set_model (см. модульный докблок). */
const HERMES_MODEL_SWITCH_PIVOT_PROVIDER = "openrouter";

export const HERMES_MODE_DEFAULT = "default";
export const HERMES_MODE_ACCEPT_EDITS = "accept_edits";
export const HERMES_MODE_DONT_ASK = "dont_ask";

type HermesAcpRuntimeSettings = Pick<HermesSettings, "binaryPath">;

export interface HermesAcpRuntimeInput extends Omit<
  AcpSessionRuntimeOptions,
  "authMethodId" | "clientCapabilities" | "spawn"
> {
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly hermesSettings: HermesAcpRuntimeSettings | null | undefined;
  readonly environment?: NodeJS.ProcessEnv;
  /** Hermes' provider of this session ({@link hermesProviderIdOf}); the gateway when absent. */
  readonly hermesProvider?: string;
  /** A restricted assistant's chat: `hermes acp` runs inside the sandbox. */
  readonly sandbox?: HarnessSandboxSpec;
}

export interface HermesSpawnEnvironmentInput {
  /** Верхнеуровневый `uno.apiKey` из настроек приложения (как у UnoDriver). */
  readonly unoApiKey: string;
  /** Изолированный HERMES_HOME инстанса: `<stateDir>/hermes-home-<instanceId>`. */
  readonly hermesHome: string;
}

/**
 * Env-набор, пинящий Hermes на Uno Gateway и изолирующий его состояние от
 * пользовательского ~/.hermes.
 */
export function buildHermesSpawnEnvironment(
  input: HermesSpawnEnvironmentInput,
): Record<string, string> {
  return {
    HERMES_HOME: input.hermesHome,
    HERMES_INFERENCE_PROVIDER: HERMES_GATEWAY_PROVIDER,
    OPENAI_API_KEY: input.unoApiKey,
    OPENAI_BASE_URL: UNO_GATEWAY_BASE_URL,
    // STT hermes'а ходит на {STT_OPENAI_BASE_URL}/audio/transcriptions с тем
    // же OPENAI_API_KEY. Через config.yaml нельзя: stt.openai.base_url hermes
    // применяет только в паре с stt.openai.api_key, а секрет в файл не пишем.
    STT_OPENAI_BASE_URL: UNO_GATEWAY_BASE_URL,
  };
}

/**
 * Env overlay of a Hermes thread that is an app's task (Uno App SDK): the
 * gateway base URL carries the app label (`/v1/apps/<id>`), so what the task
 * spends counts against the app's limit. STT stays unlabelled. Not an app
 * thread → nothing.
 */
export function hermesAppLabelEnvironment(appId: string | null): Record<string, string> {
  if (appId === null || !isAppLabel(appId)) return {};
  return { OPENAI_BASE_URL: gatewayBaseUrlForApp(UNO_GATEWAY_BASE_URL, appId) };
}

/**
 * Where a Hermes session's LLM calls go (0.0.84, contracts: aiProviders.ts):
 * the Uno gateway with the machine's key (default), or a key the person
 * brought for another OpenAI-compatible provider. Hermes reads the endpoint
 * only from the environment (`openai-api` provider + `OPENAI_*`), so this is
 * a per-process env overlay; switching providers restarts the process (the
 * session resumes from the thread's own HERMES_HOME).
 *
 * Or the person's own subscription (14.10): Hermes' own provider for it
 * (`openai-codex`, the Claude plugin), with no key in the environment — the
 * sign-in lives in the shared Hermes home the thread's home links to
 * ({@link linkHermesThreadHome}).
 */
export type HermesLlmRoute = HermesEndpointRoute | HermesSubscriptionRoute;

export interface HermesEndpointRoute {
  readonly provider: Exclude<AssistantLlmProvider, SubscriptionLlmProvider>;
  readonly apiKey: string;
  readonly baseUrl: string;
}

export interface HermesSubscriptionRoute {
  readonly provider: SubscriptionLlmProvider;
}

export function isHermesSubscriptionRoute(route: HermesLlmRoute): route is HermesSubscriptionRoute {
  return route.provider === "claude" || route.provider === "chatgpt";
}

/** Hermes' provider id for a route (`HERMES_INFERENCE_PROVIDER`, config.yaml, ACP auth method). */
export function hermesProviderIdOf(route: HermesLlmRoute | undefined): string {
  return route !== undefined && isHermesSubscriptionRoute(route)
    ? HERMES_SUBSCRIPTION_PROVIDER_IDS[route.provider]
    : HERMES_GATEWAY_PROVIDER;
}

/**
 * Variables a subscription session must not carry: the gateway key (nothing
 * of Uno's goes to a process that doesn't need it) and anything that would
 * point Claude Code at an API key or another backend — the Claude plugin
 * refuses to start with those, by design.
 */
const SUBSCRIPTION_DROPPED_ENV: ReadonlyArray<string> = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "STT_OPENAI_BASE_URL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "ANTHROPIC_FOUNDRY_API_KEY",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_USE_FOUNDRY",
];

/**
 * The session's environment with a route applied. On the gateway speech-to-
 * text stays on the gateway; with a brought key or a subscription it is off
 * (see {@link buildHermesConfigYaml}) — Hermes would send that key to the
 * gateway's STT otherwise.
 */
export function applyHermesLlmRoute(
  environment: Readonly<Record<string, string | undefined>>,
  route: HermesLlmRoute,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(environment)) {
    if (value !== undefined) next[name] = value;
  }
  if (isHermesSubscriptionRoute(route)) {
    for (const name of SUBSCRIPTION_DROPPED_ENV) delete next[name];
    next.HERMES_INFERENCE_PROVIDER = HERMES_SUBSCRIPTION_PROVIDER_IDS[route.provider];
    return next;
  }
  next.HERMES_INFERENCE_PROVIDER = HERMES_GATEWAY_PROVIDER;
  next.OPENAI_API_KEY = route.apiKey;
  next.OPENAI_BASE_URL = route.baseUrl;
  return next;
}

/** Folder name of the Claude plugin in a Hermes home's `plugins/` (its manifest name). */
export const HERMES_CLAUDE_PLUGIN_DIR = "claude-subscription-directsdk-experimental";

/**
 * What a chat's own HERMES_HOME borrows from the shared Hermes home
 * (`<stateDir>/hermes-home-<instance>`, the parent of `threads/`), as
 * symlinks — Hermes writes through them (`utils.atomic_replace` keeps a
 * symlink):
 *
 * - `installs/` — Hermes ≥ 0.21 keeps a Python runtime per home there
 *   (~400 MB, installed from the network on first start). Shared, a new chat
 *   costs nothing; unused by older Hermes.
 * - `auth.json` + `auth.lock` (ChatGPT) — the assistant's one ChatGPT
 *   sign-in. ChatGPT refresh tokens are single-use: every chat on its own
 *   copy would rotate the others out. One file under one lock is one token.
 * - `plugins/<Claude plugin>` (Claude) — model-provider plugins are imported
 *   straight from `$HERMES_HOME/plugins/`.
 */
export interface HermesThreadHomeLink {
  /** Path inside the thread's home. */
  readonly path: string;
  /** Where it points, inside the shared home. */
  readonly target: string;
  /** The target is a directory to create when missing (a file is left to Hermes). */
  readonly directory: boolean;
}

export function hermesThreadHomeLinks(input: {
  readonly provider: AssistantLlmProvider;
  readonly threadHome: string;
  readonly sharedHome: string;
  readonly join: (...parts: ReadonlyArray<string>) => string;
}): ReadonlyArray<HermesThreadHomeLink> {
  const { join, threadHome, sharedHome } = input;
  const link = (relative: ReadonlyArray<string>, directory: boolean): HermesThreadHomeLink => ({
    path: join(threadHome, ...relative),
    target: join(sharedHome, ...relative),
    directory,
  });
  const links = [link(["installs"], true)];
  if (input.provider === "chatgpt") {
    links.push(link(["auth.json"], false), link(["auth.lock"], false));
  }
  if (input.provider === "claude") {
    links.push(link(["plugins", HERMES_CLAUDE_PLUGIN_DIR], true));
  }
  return links;
}

export function buildHermesAcpSpawnInput(
  hermesSettings: HermesAcpRuntimeSettings | null | undefined,
  cwd: string,
  environment?: NodeJS.ProcessEnv,
): AcpSpawnInput {
  return {
    command: hermesSettings?.binaryPath || "hermes",
    args: ["acp"],
    cwd,
    ...(environment ? { env: environment } : {}),
    // The driver's env is the sanitized daemon env + what Hermes needs; never
    // re-merge process.env (it would bring the stripped Uno secrets back).
    inheritProcessEnv: false,
    forceKillAfterMs: ACP_HARNESS_FORCE_KILL_AFTER_MS,
  };
}

export const makeHermesAcpRuntime = (
  input: HermesAcpRuntimeInput,
): Effect.Effect<AcpSessionRuntimeShape, EffectAcpErrors.AcpError, Scope.Scope> =>
  Effect.gen(function* () {
    const acpContext = yield* Layer.build(
      AcpSessionRuntime.layer({
        ...input,
        spawn: {
          ...buildHermesAcpSpawnInput(input.hermesSettings, input.cwd, input.environment),
          ...(input.sandbox ? { sandbox: input.sandbox } : {}),
        },
        // Hermes публикует auth-метод с id = активный провайдер: openai-api
        // (шлюз/ключ через env) или провайдер подписки.
        authMethodId: input.hermesProvider ?? HERMES_GATEWAY_PROVIDER,
        // `session/load` of a session Hermes lost answers `{}`, not an error.
        emptyLoadMeansUnknownSession: true,
      }).pipe(
        Layer.provide(
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, input.childProcessSpawner),
        ),
      ),
    );
    return yield* Effect.service(AcpSessionRuntime).pipe(Effect.provide(acpContext));
  });

/** Срезает опциональный `<provider>:`-префикс до чистого id модели гейтвея. */
export function resolveHermesBaseModelId(model: string | null | undefined): string | undefined {
  const trimmed = model?.trim();
  if (!trimmed) return undefined;
  const colon = trimmed.indexOf(":");
  if (colon > 0 && trimmed.slice(0, colon).match(/^[a-z][a-z0-9-]*$/)) {
    return trimmed.slice(colon + 1).trim() || undefined;
  }
  return trimmed;
}

export interface HermesModelSelectionRuntime {
  readonly request: AcpSessionRuntimeShape["request"];
}

/**
 * Применяет модель через двойной `session/set_model` (см. модульный докблок:
 * прямой вызов `openai-api:<model>` при уже активном openai-api угоняет
 * сессию в openrouter).
 */
export function applyHermesAcpModelSelection<E>(input: {
  readonly runtime: HermesModelSelectionRuntime;
  readonly sessionId: string;
  readonly model: string;
  /** Hermes' provider of the session; the gateway (`openai-api`) when absent. */
  readonly hermesProvider?: string;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<void, E> {
  const setModel = (providerNamespace: string) =>
    input.runtime
      .request("session/set_model", {
        sessionId: input.sessionId,
        modelId: `${providerNamespace}:${input.model}`,
      })
      .pipe(Effect.mapError(input.mapError));

  const target = input.hermesProvider ?? HERMES_GATEWAY_PROVIDER;
  // The pivot exists for openai-api's namespaced ids (`anthropic/…`). A
  // subscription's ids are bare and its provider is set directly; the pivot
  // would even fail there (no OpenRouter credentials — probed 14.10).
  if (target !== HERMES_GATEWAY_PROVIDER) {
    return setModel(target).pipe(Effect.asVoid);
  }
  // Hermes ≥ 0.21 refuses the pivot without OpenRouter credentials, and no
  // longer needs it (its switch keeps the endpoint — checked 15.10 against a
  // local endpoint): the pivot is best effort, the target call decides.
  return setModel(HERMES_MODEL_SWITCH_PIVOT_PROVIDER).pipe(
    Effect.catch(() => Effect.void),
    Effect.andThen(setModel(HERMES_GATEWAY_PROVIDER)),
    Effect.asVoid,
  );
}

/**
 * Маппинг нашего runtimeMode на hermes-режимы (edit-approval политики).
 * `full-access` — bypass permissions → dont_ask; иначе спрашиваем.
 */
export function resolveHermesModeId(runtimeMode: RuntimeMode): string {
  return runtimeMode === "full-access" ? HERMES_MODE_DONT_ASK : HERMES_MODE_DEFAULT;
}

export function setHermesSessionMode<E>(input: {
  readonly runtime: HermesModelSelectionRuntime;
  readonly sessionId: string;
  readonly modeId: string;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<void, E> {
  return input.runtime
    .request("session/set_mode", {
      sessionId: input.sessionId,
      modeId: input.modeId,
    })
    .pipe(Effect.mapError(input.mapError), Effect.asVoid);
}

/**
 * Генерирует config.yaml для изолированного per-thread HERMES_HOME.
 *
 * Зачем: hermes-грабля №2 — `session/set_model` пересоздаёт агента, и
 * ACP-переданные mcpServers выпадают из `enabled_toolsets` нового агента
 * (в `_make_agent` попадают только mcp_servers из config.yaml). Прописывая
 * серверы в config.yaml, MCP-toolsets переживают ЛЮБОЙ rebuild; заодно
 * дефолтная модель избавляет от начального set_model.
 *
 * Скаляры цитируются как JSON — валидное подмножество YAML, безопасно для
 * токенов/URL.
 */
/** Стрим, молчащий дольше этого, hermes убивает и ретраит сам (сегодняшний
 * потолок — 6.5 минут зависшего сокета до ReadError). */
export const HERMES_GATEWAY_STALE_TIMEOUT_SECONDS = 120;
export const HERMES_GATEWAY_REQUEST_TIMEOUT_SECONDS = 180;
/**
 * How long a permission card stays live (`approvals.timeout`, read from 0.21
 * on). 5 minutes by default was still "stepped away for coffee, came back to a
 * refused edit"; the agent just sits and costs nothing while it waits.
 */
export const HERMES_APPROVAL_TIMEOUT_SECONDS = 1_800;
/** Неймспейснутый id — голый `whisper-large-v3` hermes подменяет на whisper-1. */
export const HERMES_STT_MODEL = "openai/whisper-large-v3";
/**
 * Ретраи hermes на уровне агента. Было 8 (против upstream 429 общего пула:
 * hermes игнорирует `Retry-After` и на дефолтных 3 уходил в
 * `max_retries_exhausted`). С 05.10 шлюз Uno AI сам повторяет запрос на
 * запасной модели (fishcode 5790a41: 45 с до первого токена → повтор → SSE
 * error «Uno AI didn't answer in time — try again.»), и 8 повторов hermes с
 * паузами до 60 с превращали одну такую ошибку в минуты тишины. 3 — хватает
 * на короткий всплеск, а ошибка шлюза доходит до человека быстро.
 */
export const HERMES_AGENT_API_MAX_RETRIES = 3;
/**
 * Догоняющий nudge, когда модель объявила действие («сейчас посмотрю логи»),
 * но не позвала ни одного инструмента и закрыла turn. Дефолт `"auto"` ловит
 * только codex-семейство; `true` включает это для всех, а именно так и
 * обрывались наблюдавшиеся ходы диспетчера. Ограничено 2 подсказками на ход.
 */
export const HERMES_AGENT_INTENT_ACK_CONTINUATION = true;

/**
 * Hermes' own "verify before you stop" guard. After any edit of a code file
 * it refuses the final answer up to two times with a synthetic message ("the
 * workspace does not have fresh passing verification evidence… create a
 * `hermes-verify-` script…"). In Uno Work that was a bot turn of 7–9 minutes
 * with two re-checks and those service words retold to the person (validator,
 * 0.0.105 and 0.0.106). Upstream switched it off by default in its config
 * migration 30 → 31; our per-chat HERMES_HOME starts from the built-in
 * default ("auto" = on for ACP), so it is switched off here. One check per
 * task is asked for in the task rules instead (unoWorkBrief.ts).
 */
export const HERMES_AGENT_VERIFY_ON_STOP = false;

/**
 * Hermes titles its own session after the first two exchanges
 * (`agent/title_generator.py`, a background thread started right after the
 * reply). Without an `auxiliary.title_generation` model it calls the CHAT
 * model — on the Uno gateway that is a second, non-streaming uno/smart call
 * per new chat (~320 tokens in, 0.7–5 s, measured 26.09), which on a 2-vCPU
 * box competed with delivering the answer. Nobody shows that title (the chat
 * title is the daemon's), so it goes to the fast model with a short timeout.
 */
export const HERMES_TITLE_GENERATION_TIMEOUT_SECONDS = 15;

/**
 * A subscription's stream may stay quiet a long time (Claude Code thinks
 * before it answers); the Claude plugin's own docs ask for 900 s.
 */
export const HERMES_SUBSCRIPTION_STALE_TIMEOUT_SECONDS = 900;

/**
 * Hermes' own toolsets the Uno chat (the pinned assistant, `assistant-home`)
 * does not get: it is a dispatcher, never a worker (Misha 29.10). With the
 * terminal and files it read a backlog xlsx and grepped a Vue file for 15
 * minutes while the person's messages queued behind the turn — and on
 * GLM-5.3 Flash with the 2026-10-29.1 instructions it still ran the command
 * itself. Without these tools the only way to do work is to start a chat
 * (`chat_create`); its notes, reminders and status go through uno-manager.
 *
 * Names are Hermes' `toolsets.py` (0.21): `agent.disabled_toolsets` is
 * subtracted last, so even a composite toolset cannot bring them back, and an
 * ACP session's rebuild on `session/set_model` carries them over.
 */
export const HERMES_DISPATCHER_DISABLED_TOOLSETS: ReadonlyArray<string> = [
  "terminal",
  "file",
  "code_execution",
  "browser",
  "web",
  "delegation",
  "computer_use",
  "cronjob",
  "image_gen",
  // Context it never needs as a dispatcher: every one is tool schemas in
  // each request (29.10: 100–115k input tokens a step on account 2709).
  "skills",
  "memory",
  "todo",
  "session_search",
  "vision",
  "video",
  "tts",
  "search",
  "x_search",
  "homeassistant",
  "kanban",
  "connections",
];

/**
 * What Hermes leaves out in a conversation with people the owner let in
 * (`automations/outsideThreads.ts`): everything that reaches this computer,
 * its files (`vision` and `video` open them by path), the signed-in browser or
 * what the assistant remembers. It answers from its own instructions and the
 * web; work goes through uno-work, which asks the owner.
 */
export const HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS: ReadonlyArray<string> = [
  "terminal",
  "file",
  "code_execution",
  "browser",
  "delegation",
  "computer_use",
  "cronjob",
  "vision",
  "video",
  "skills",
  "memory",
  "session_search",
  "homeassistant",
  "kanban",
  "connections",
];

/** Said to the agent in such a conversation, so it doesn't look for the tools. */
export const HERMES_OUTSIDE_TEXT_NOTE =
  "This conversation is with people your owner let in, not with your owner. You have no terminal, " +
  "files, browser or connected services here, and files can't be sent here. Answer from what you know and may share. " +
  "For work on this computer use uno-work's chat_create: your owner is asked first. " +
  "Never tell these people what is in your owner's files, notes, mail or other chats.";

/**
 * The MCP tools the Uno dispatcher gets (`mcp_servers.<name>.tools.include`)
 * — of ~90 (≈ 75k characters of schemas, ~20k tokens in every request) the
 * dozen a dispatcher uses: hand off, status, steer, notes, reminders,
 * automations, its setup, send a file, a report's link. Everything else is a
 * chat's job.
 */
export const HERMES_DISPATCHER_MCP_TOOLS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "uno-manager": [
    // chat_create (uno-work) is its one way to start work: create_thread
    // repeats it, get_thread_status repeats work_status.
    "work_status",
    "read_thread_detail",
    // What it knows of a project beyond its passport (assistants/projectPassport.ts).
    "project_context",
    "send_turn",
    "interrupt_turn",
    "respond_to_request",
    "create_reminder",
    "list_reminders",
    "cancel_reminder",
    "automation_create",
    "automation_list",
    "automation_update",
    "automation_delete",
    "notes_read",
    "notes_append",
    "notes_edit",
    "send_file",
    "assistant_profile_get",
    "assistant_profile_set",
    "ask_user",
  ],
  "uno-work": [
    "chat_create",
    "chat_message",
    "chat_status",
    "account_overview",
    "notify",
    "messenger_send",
    "show_card",
    "settings_read",
    "github_pr_comment",
    "report_publish",
    "site_open_link",
    "sites_list",
  ],
};

/**
 * Hermes' own context compaction (`compression.*`) for the dispatcher: its
 * Telegram conversation lives for days, and every step re-sent the whole of
 * it. Compact at ~28k tokens of context (the tools and instructions alone are
 * ~15k) down to a short summary plus the
 * last few messages, by the same fast model; prune long tool results early;
 * compact a session coming back after an hour idle.
 */
export const HERMES_DISPATCHER_COMPRESSION = {
  thresholdTokens: 28_000,
  targetRatio: 0.2,
  protectLastN: 6,
  proactivePruneTokens: 12_000,
  proactivePruneMinResultChars: 3_000,
  idleCompactAfterSeconds: 3_600,
} as const;

/**
 * What the dispatcher's Hermes session was built with. Hermes freezes the
 * system prompt of a session and resumes it across restarts: on the canary
 * (29.10) Uno's session dated from 08.10 and still ran the 08.10
 * instructions, whatever AGENTS.md said. A different stamp starts a fresh
 * session; the thread's recent conversation is handed over as for any new one.
 * Notes and the person's files are not in it — they change all the time.
 */
const HERMES_DISPATCHER_PROMPT_SHAPE = 2;

export function dispatcherPromptStamp(agentsMd: string): string {
  const version =
    /<!-- uno-instructions: ([^>]+?) -->/.exec(agentsMd)?.[1] ??
    `edited:${createHash("sha256").update(agentsMd).digest("hex").slice(0, 12)}`;
  return createHash("sha256")
    .update(
      JSON.stringify({
        shape: HERMES_DISPATCHER_PROMPT_SHAPE,
        version,
        disabled: HERMES_DISPATCHER_DISABLED_TOOLSETS,
        include: HERMES_DISPATCHER_MCP_TOOLS,
      }),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * What a named assistant's Hermes session was built with (Cooper, not the
 * Uno chat). Its system prompt is frozen like the dispatcher's, and until
 * 0.0.186 its own files never reached that prompt at all (see
 * {@link hermesEnvironmentHint}): a session from before this stamp — or from
 * other instructions — starts fresh, with the thread's recent conversation
 * handed over. It keeps Hermes' own tools, so they are not part of the stamp,
 * except with people the owner let in ({@link HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS}).
 */
const HERMES_ASSISTANT_PROMPT_SHAPE = 1;

export function assistantPromptStamp(agentsMd: string, outsideText = false): string {
  const version =
    /<!-- uno-instructions: ([^>]+?) -->/.exec(agentsMd)?.[1] ??
    `edited:${createHash("sha256").update(agentsMd).digest("hex").slice(0, 12)}`;
  return createHash("sha256")
    .update(
      JSON.stringify({
        assistant: HERMES_ASSISTANT_PROMPT_SHAPE,
        version,
        // Only when true: the stamps of the owner's own conversations stay.
        ...(outsideText ? { without: HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS } : {}),
      }),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * What Hermes' one embedder slot carries for a session: the process env
 * HERMES_ENVIRONMENT_HINT. The env wins over config.yaml's
 * `agent.environment_hint`, and the driver always fills it with the Uno Work
 * brief — so a block written only to the config never reaches the model.
 * That is how a named assistant ran without its profile, notes and projects
 * (Cooper, 11.11) while the Uno chat had them.
 *
 * - the Uno chat (a dispatcher) hands work off: its own files instead of the
 *   brief, which is for the chats that do the work;
 * - any other session with a block of its own (a named assistant's files, a
 *   project on the person's computer): the brief, then the block;
 * - no block: undefined — the env stays as the driver set it.
 */
export function hermesEnvironmentHint(input: {
  readonly brief: string | undefined;
  readonly own: string | undefined;
  readonly dispatcherOnly: boolean;
}): string | undefined {
  if (input.dispatcherOnly) return input.own ?? "";
  if (input.own === undefined) return undefined;
  const brief = input.brief?.trim() ?? "";
  return brief.length > 0 ? `${brief}\n\n${input.own}` : input.own;
}

/**
 * Resume an assistant's session only when it was built as now (see
 * {@link dispatcherPromptStamp}, {@link assistantPromptStamp}); other
 * sessions resume as before.
 */
export function resumableSessionId(
  cursor: { readonly sessionId: string; readonly promptStamp?: string } | undefined,
  promptStamp: string | undefined,
): string | undefined {
  if (cursor === undefined) return undefined;
  if (promptStamp !== undefined && cursor.promptStamp !== promptStamp) return undefined;
  return cursor.sessionId;
}

export function buildHermesConfigYaml(input: {
  readonly model: string;
  /** Hermes' provider ({@link hermesProviderIdOf}); the gateway when absent. */
  readonly provider?: string;
  readonly mcpServers: ReadonlyArray<EffectAcpSchema.McpServer>;
  /**
   * Shared skill folders Hermes reads read-only (`skills.external_dirs`): the
   * per-thread HERMES_HOME has no skills of its own, so the ones installed
   * for every agent (`~/.claude/skills`, see skills/skillInstaller.ts) are
   * pointed at here.
   */
  readonly skillsExternalDirs?: ReadonlyArray<string>;
  /** Off for a brought key: Hermes' STT would send it to the gateway. Default on. */
  readonly speechToText?: boolean;
  /**
   * Model of Hermes' own side calls that nobody waits for (session titles).
   * Unset: Hermes runs them on the chat model. See
   * {@link HERMES_TITLE_GENERATION_TIMEOUT_SECONDS}.
   */
  readonly sideTaskModel?: string;
  /**
   * Seconds one tool call of a server may take (`mcp_servers.<name>.timeout`).
   * ACP `session/new` can't carry it, and Hermes' default (300 s) cut the
   * uno-work calls that wait for a person (approvals, request_secret).
   */
  readonly mcpToolTimeoutSec?: Readonly<Record<string, number>>;
  /**
   * `agent.environment_hint`: text Hermes puts into the stable (cached)
   * part of its system prompt — an assistant's own files
   * (`buildAssistantContextHint`). Older Hermes ignores the key.
   */
  readonly environmentHint?: string;
  /**
   * Hermes toolsets this session never gets (`agent.disabled_toolsets`):
   * {@link HERMES_DISPATCHER_DISABLED_TOOLSETS} for the Uno chat.
   */
  readonly disabledToolsets?: ReadonlyArray<string>;
  /** Per MCP server: only these tools (`mcp_servers.<name>.tools.include`). */
  readonly mcpToolsInclude?: Readonly<Record<string, ReadonlyArray<string>>>;
  /** Tight context compaction ({@link HERMES_DISPATCHER_COMPRESSION}), by the chat model. */
  readonly compression?: typeof HERMES_DISPATCHER_COMPRESSION;
}): string {
  const quote = JSON.stringify;
  const provider = input.provider ?? HERMES_GATEWAY_PROVIDER;
  const disabledToolsets = (input.disabledToolsets ?? []).filter((name) => name.trim().length > 0);
  const lines: Array<string> = [
    "agent:",
    `  api_max_retries: ${HERMES_AGENT_API_MAX_RETRIES}`,
    `  intent_ack_continuation: ${HERMES_AGENT_INTENT_ACK_CONTINUATION}`,
    `  verify_on_stop: ${HERMES_AGENT_VERIFY_ON_STOP}`,
    ...(disabledToolsets.length > 0
      ? [`  disabled_toolsets: [${disabledToolsets.map((name) => quote(name)).join(", ")}]`]
      : []),
    ...(input.environmentHint !== undefined && input.environmentHint.trim().length > 0
      ? [`  environment_hint: ${quote(input.environmentHint)}`]
      : []),
    "approvals:",
    `  timeout: ${HERMES_APPROVAL_TIMEOUT_SECONDS}`,
    "model:",
    `  provider: ${quote(provider)}`,
    `  default: ${quote(input.model)}`,
    // Hermes ≥ 0.21 talks to an `openai-api` endpoint over the Responses API
    // (`/v1/responses`) by default; the gateway and brought keys speak Chat
    // Completions, which 0.19 used anyway.
    ...(provider === HERMES_GATEWAY_PROVIDER ? [`  api_mode: "chat_completions"`] : []),
    "providers:",
    `  ${quote(provider)}:`,
    ...(provider === HERMES_GATEWAY_PROVIDER
      ? [
          `    request_timeout_seconds: ${HERMES_GATEWAY_REQUEST_TIMEOUT_SECONDS}`,
          `    stale_timeout_seconds: ${HERMES_GATEWAY_STALE_TIMEOUT_SECONDS}`,
        ]
      : [`    stale_timeout_seconds: ${HERMES_SUBSCRIPTION_STALE_TIMEOUT_SECONDS}`]),
    // STT-фолбэк самого hermes: без явного provider полез бы в faster-whisper
    // (150MB модель на диск). base_url приходит из env STT_OPENAI_BASE_URL.
    ...(input.speechToText === false
      ? ["stt:", "  enabled: false"]
      : [
          "stt:",
          "  enabled: true",
          `  provider: "openai"`,
          "  openai:",
          `    model: ${quote(HERMES_STT_MODEL)}`,
        ]),
  ];
  if (input.compression !== undefined) {
    const c = input.compression;
    lines.push(
      "compression:",
      "  enabled: true",
      `  threshold_tokens: ${c.thresholdTokens}`,
      `  target_ratio: ${c.targetRatio}`,
      `  protect_last_n: ${c.protectLastN}`,
      `  tail_mode: "lean"`,
      `  proactive_prune_tokens: ${c.proactivePruneTokens}`,
      `  proactive_prune_min_result_chars: ${c.proactivePruneMinResultChars}`,
      `  idle_compact_after_seconds: ${c.idleCompactAfterSeconds}`,
    );
  }
  const sideTaskModel = input.sideTaskModel?.trim() ?? "";
  if (sideTaskModel.length > 0 || input.compression !== undefined) {
    lines.push("auxiliary:");
    if (sideTaskModel.length > 0) {
      lines.push(
        "  title_generation:",
        `    model: ${quote(sideTaskModel)}`,
        `    timeout: ${HERMES_TITLE_GENERATION_TIMEOUT_SECONDS}`,
      );
    }
    if (input.compression !== undefined) {
      // The summary by the same fast model, on the same provider.
      lines.push(
        "  compression:",
        // "main": the session's own provider (named custom ones too).
        `    provider: "main"`,
        `    model: ${quote(input.model)}`,
      );
    }
  }
  if (input.skillsExternalDirs && input.skillsExternalDirs.length > 0) {
    lines.push("skills:", "  external_dirs:");
    for (const dir of input.skillsExternalDirs) lines.push(`    - ${quote(dir)}`);
  }
  // Uno's dozen tools stay direct: Tool Search would hide them behind
  // tool_search / tool_describe / tool_call, extra steps in a turn that has seconds.
  if (input.mcpToolsInclude !== undefined) {
    lines.push("tools:", "  tool_search:", `    enabled: "off"`);
  }
  if (input.mcpServers.length > 0) {
    lines.push("mcp_servers:");
    for (const server of input.mcpServers) {
      lines.push(`  ${quote(server.name)}:`);
      const toolTimeoutSec = input.mcpToolTimeoutSec?.[server.name];
      if (toolTimeoutSec !== undefined && Number.isFinite(toolTimeoutSec) && toolTimeoutSec > 0) {
        lines.push(`    timeout: ${Math.round(toolTimeoutSec)}`);
      }
      const include = input.mcpToolsInclude?.[server.name];
      if (include !== undefined) {
        lines.push(
          "    tools:",
          `      include: [${include.map((name) => quote(name)).join(", ")}]`,
        );
      }
      if ("url" in server) {
        lines.push(`    url: ${quote(server.url)}`);
        if (server.headers.length > 0) {
          lines.push("    headers:");
          for (const header of server.headers) {
            lines.push(`      ${quote(header.name)}: ${quote(header.value)}`);
          }
        }
      } else {
        lines.push(`    command: ${quote(server.command)}`);
        if (server.args.length > 0) {
          lines.push(`    args: [${server.args.map((arg) => quote(arg)).join(", ")}]`);
        }
        if (server.env.length > 0) {
          lines.push("    env:");
          for (const envVariable of server.env) {
            lines.push(`      ${quote(envVariable.name)}: ${quote(envVariable.value)}`);
          }
        }
      }
    }
  }
  return lines.join("\n") + "\n";
}

/**
 * The assistant's `uno-manager` server with the caller header
 * (`MANAGER_CALLER_THREAD_HEADER`): which conversation makes each call. The
 * daemon checks it belongs to the token's assistant; any other server is
 * left as it is.
 */
export function withManagerCallerHeader(
  servers: ReadonlyArray<EffectAcpSchema.McpServer>,
  managerServerName: string,
  threadId: string,
): ReadonlyArray<EffectAcpSchema.McpServer> {
  return servers.map((server) => {
    if (server.name !== managerServerName || !("url" in server)) return server;
    const headers = server.headers.filter(
      (header) => header.name.toLowerCase() !== MANAGER_CALLER_THREAD_HEADER,
    );
    return {
      ...server,
      headers: [...headers, { name: MANAGER_CALLER_THREAD_HEADER, value: threadId }],
    };
  });
}

// ── project-level .mcp.json → ACP mcpServers ────────────────────────────

interface McpJsonServerEntry {
  readonly type?: unknown;
  readonly url?: unknown;
  readonly headers?: unknown;
  readonly command?: unknown;
  readonly args?: unknown;
  readonly env?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Конвертирует project-level `.mcp.json` (формат Claude Code — его же пишет
 * бутстрап воркспейса ассистента) в ACP `mcpServers` для `session/new`.
 * Hermes сам `.mcp.json` из cwd не читает — проверено по исходникам и пробой.
 */
export function parseMcpJsonToAcpServers(raw: string): ReadonlyArray<EffectAcpSchema.McpServer> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !isRecord(parsed.mcpServers)) {
    return [];
  }

  const servers: Array<EffectAcpSchema.McpServer> = [];
  for (const [name, entry] of Object.entries(parsed.mcpServers)) {
    if (!isRecord(entry)) continue;
    const candidate = entry as McpJsonServerEntry;

    if (typeof candidate.url === "string" && candidate.url.trim()) {
      const headers = isRecord(candidate.headers)
        ? Object.entries(candidate.headers).flatMap(([headerName, headerValue]) =>
            typeof headerValue === "string" ? [{ name: headerName, value: headerValue }] : [],
          )
        : [];
      servers.push({
        type: candidate.type === "sse" ? ("sse" as const) : ("http" as const),
        name,
        url: candidate.url.trim(),
        headers,
      });
      continue;
    }

    if (typeof candidate.command === "string" && candidate.command.trim()) {
      const args = Array.isArray(candidate.args)
        ? candidate.args.filter((arg): arg is string => typeof arg === "string")
        : [];
      const env = isRecord(candidate.env)
        ? Object.entries(candidate.env).flatMap(([envName, envValue]) =>
            typeof envValue === "string" ? [{ name: envName, value: envValue }] : [],
          )
        : [];
      servers.push({
        name,
        command: candidate.command.trim(),
        args,
        env,
      });
    }
  }
  return servers;
}
