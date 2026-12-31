/**
 * HTTP surface of the `uno-work` MCP server (see `tools.ts`):
 *
 * - `POST /api/uno-work/mcp`             — stateless Streamable-HTTP MCP endpoint;
 * - `GET|DELETE /api/uno-work/mcp`       — 405 (no SSE stream offered);
 * - `GET  /api/uno-work/guide/:topic`    — the same guides as `uno_guide`, for
 *   sessions where MCP didn't attach (plain curl with the bridge token);
 * - `POST /api/uno-work/approval/result` — the person's Allow / Deny from the
 *   approval card (authenticated by the card's one-time response token).
 *
 * The MCP and guide routes authenticate with the per-thread bridge token the
 * harness got for this chat (`UNO_WORK_BRIDGE_TOKEN`): the caller is always
 * the thread the token was issued to.
 */
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promises as fsp } from "node:fs";

import {
  ASSISTANT_PROJECT_ID,
  isAssistantProjectId,
  CommandId,
  EventId,
  ManagerTelegramConnectorConfig,
  ThreadId,
  UNO_GATEWAY_BASE_URL,
  type PullRequestLinkInput,
  type PullRequestWatchInput,
  type UnoMachineApp,
} from "@t3tools/contracts";
import { findMarkedAssistantChat } from "@t3tools/shared/assistantChat";
import {
  clampHtmlRenderHeight,
  HTML_RENDER_ACTIVITY_KIND,
  HTML_RENDER_MAX_TITLE_LENGTH,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { requestGatewayImage } from "../assistants/imageGenerate.ts";
import {
  authorizeLocalBridgeRequest,
  BROWSER_BRIDGE_TOKEN_ENV,
  BrowserBridge,
  requireBridgeThread,
} from "../browserBridge.ts";
import { ComputerResourcesService } from "../computerResources/ComputerResourcesService.ts";
import { FilesService } from "../files/FilesService.ts";
import { InboxService } from "../inbox/InboxService.ts";
import { MachineAppsService } from "../machineApps/MachineAppsService.ts";
import { resolveManifestDir } from "../machineApps/manifestDir.ts";
import { ConnectorNotifyService } from "../manager/Services/ConnectorNotify.ts";
import { replyButtons } from "../manager/connectorButtons.ts";
import { ManagerTelegramService } from "../manager/Layers/TelegramConnector.ts";
import { SUPPORT_DRAFT_ACTIVITY_KIND } from "@t3tools/shared/supportDraft";
import { redactForSupport } from "../fixWork/fixWorkReport.ts";
import { storePage } from "../htmlRender/htmlRender.ts";
import { handleMcpMessage, jsonRpcError } from "../mcp/mcpJsonRpc.ts";
import { ServerBrowser } from "../serverBrowser.ts";
import { capToolResultBody } from "../mcp/capToolResult.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { assistantsMvpEnabled } from "../assistants/assistantsFeature.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ThreadPullRequests } from "../threadPullRequests/ThreadPullRequestService.ts";
import { openCodeSessionEnvDir, readOpenCodeSessionEnv } from "../provider/opencodeSessionEnv.ts";
import { UnoGatewayKey } from "../unoGatewayKey.ts";
import { UnoCloudService } from "../workspaceRegistry/UnoCloudService.ts";
import { UnoComputerService } from "../workspaceRegistry/UnoComputerService.ts";
import { WorktreeCleanup } from "../worktreeCleanup/WorktreeCleanup.ts";
import { ConnectorsService } from "../setupTools/ConnectorsService.ts";
import { ManagerConnectorRepository } from "../persistence/Services/ManagerConnectors.ts";
import { ManagerConnectorPendingReplyRepository } from "../persistence/Services/ManagerConnectorPendingReplies.ts";
import { ManagerConnectorPendingReplyRepositoryLive } from "../persistence/Layers/ManagerConnectorPendingReplies.ts";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { openAssistantBotTokenRequest } from "../secretRequestNotify.ts";
import { isRelayCredential, isRouteCredential } from "../manager/channelRelay.ts";
import { connectorAccessDecision, readAppAccess } from "../assistants/localAssistantStore.ts";
import { assistantOfThread } from "../assistants/assistantAccess.ts";
import { resolveConnectorOutgoingFile } from "../manager/connectorOutgoingFiles.ts";
import { makeThreadSendableRoots } from "../manager/threadSendableRoots.ts";
import { isRestrictedAllowlist } from "../assistants/assistantSandboxRules.ts";
import { readMailLedger, recordMailSent } from "../assistants/mailLedger.ts";
import { readTeam } from "../assistants/teamStore.ts";
import {
  ASKS_FIRST_CATEGORIES,
  assistantPresetAllows,
  presetAsksFirst,
} from "@t3tools/shared/assistantPreset";
import { ProjectSyncService } from "../projectSync/ProjectSyncService.ts";
import { makeCancellableCalls } from "../myComputer/cancelCalls.ts";
import { MyComputerService } from "../myComputer/MyComputerService.ts";
import { ChatRequests } from "../chatRequests/ChatRequests.ts";
import { TeamCollab } from "../team/TeamCollab.ts";
import { TEAM_TOOL_NAMES } from "../team/teamTools.ts";
import { CommandGuardPolicy } from "../provider/Services/CommandGuardPolicy.ts";
import { hiddenMyComputerTools, MY_COMPUTER_TOOL_NAMES } from "../myComputer/myComputerTools.ts";
import { hiddenScreenTools } from "../screenControl/screenTools.ts";
import { WORKSPACE_TOOL_NAMES, type ComputerWaitMark } from "../myComputer/workspaceTools.ts";
import {
  makeComputerWorkspaceReader,
  makeWaitMarks,
  sharedPurposeStore,
} from "../myComputer/ComputerWorkspaces.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import { ManagerCapabilityTokenRepository } from "../persistence/Services/ManagerCapabilityTokens.ts";
import {
  buildUnoWorkGuide,
  isUnoWorkGuideTopic,
  UNO_WORK_GUIDE_TOPICS,
} from "../agentContext/guides.ts";
import {
  UNO_WORK_APPROVAL_FROM_INBOX_PATH,
  UNO_WORK_APPROVAL_RESULT_PATH,
  UNO_WORK_GUIDE_PATH,
  UNO_WORK_MCP_PATH,
  buildUnoWorkMcpServer,
  DEV_MODE_TOOL_NAMES,
  observerRefusal,
  UnoWorkToolError,
  type AssistantConnectStatus,
  type BridgeReply,
  type UnoWorkToolDeps,
} from "./tools.ts";
import type { MailOwner } from "./mailTools.ts";
import { controlPlaneBaseUrl } from "../workspaceRegistry/unoCloudParse.ts";
import { consoleRequest, consoleToken } from "./consoleClient.ts";
import {
  SparkError,
  makeSparkClient,
  memorySparkTokenCache,
  parseStoredSparkToken,
  type SparkTokenCache,
} from "./sparkClient.ts";
import { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { UNO_WORK_MCP_SESSION_ARG } from "./constants.ts";
import { currentWorkAddress } from "../workAddress.ts";
import {
  answerApprovalFromInbox,
  askPersonApproval,
  tellChat,
  type LateApprovalResult,
} from "../personApproval.ts";
import { MAX_REPLAY_ARGS_CHARS, type AskReplay } from "../personAsks/askStore.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { isAssistantConversationThread } from "../manager/assistantPush.ts";
import { readIncomingRemoteChats, remoteStarterOf } from "../remoteComputers/remoteChatStore.ts";
import { AssistantPushService, type AssistantPushChat } from "../manager/Services/AssistantPush.ts";
import { AutomationsService } from "../automations/AutomationsService.ts";
import { moveAssistantToOtherComputer } from "../assistants/assistantMoveRemote.ts";
import { ManagerAssistantService } from "../manager/Services/AssistantService.ts";
import { OutsideThreads } from "../automations/outsideThreads.ts";

const LOG_MAX_BYTES = 64 * 1024;

/** The Spark token in the daemon's secret store (`<state>/secrets/spark-token.bin`, 0600). */
const SPARK_TOKEN_SECRET_KEY = "spark-token";

function secretStoreSparkCache(store: typeof ServerSecretStore.Service): SparkTokenCache {
  return {
    read: () =>
      Effect.runPromise(
        store.get(SPARK_TOKEN_SECRET_KEY).pipe(
          Effect.map(parseStoredSparkToken),
          Effect.orElseSucceed(() => null),
        ),
      ),
    write: (token) =>
      Effect.runPromise(
        (token === null
          ? store.remove(SPARK_TOKEN_SECRET_KEY)
          : store.set(SPARK_TOKEN_SECRET_KEY, new TextEncoder().encode(JSON.stringify(token)))
        ).pipe(Effect.ignore),
      ),
  };
}

/** Where there is no secret store (it is always there in the daemon): this process only. */
const processSparkCache = memorySparkTokenCache();

function run(command: string, args: ReadonlyArray<string>): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      command,
      [...args],
      { timeout: 8_000, maxBuffer: 2 * LOG_MAX_BYTES },
      (error, stdout, stderr) => {
        const text = `${stdout ?? ""}${stderr ?? ""}`.trim();
        resolve(text || (error ? `(${error.message})` : ""));
      },
    );
  });
}

async function tailFile(file: string, lines: number): Promise<string> {
  const handle = await fsp.open(file, "r").catch(() => null);
  if (handle === null) return "";
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - LOG_MAX_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString("utf8").split("\n").slice(-lines).join("\n");
  } finally {
    await handle.close();
  }
}

/** The last lines an app printed, by where its kind of app logs. */
export async function readAppLogTail(
  app: UnoMachineApp,
  lines: number,
  manifestDir: string,
): Promise<string> {
  const [kind, ...rest] = app.id.split(":");
  const name = rest.join(":");
  const safeName = /^[A-Za-z0-9@._-]{1,200}$/.test(name);
  switch (kind) {
    case "manifest":
      return safeName ? tailFile(path.join(manifestDir, `${name}.log`), lines) : "";
    case "docker":
      return safeName ? run("docker", ["logs", "--tail", String(lines), name]) : "";
    case "systemd": {
      if (!safeName) return "";
      const user = await run("journalctl", [
        "--user",
        "-u",
        name,
        "-n",
        String(lines),
        "--no-pager",
      ]);
      return user.includes("-- No entries --") || user.length === 0
        ? run("journalctl", ["-u", name, "-n", String(lines), "--no-pager"])
        : user;
    }
    default:
      return "This app wasn't started by Uno (only a listening port is known), so there is no log to read. Check how it was started (ps, the app's own log files).";
  }
}

const readJson = (request: HttpServerRequest.HttpServerRequest) =>
  request.json.pipe(Effect.catch(() => Effect.succeed(null)));

function bearerToken(header: string | undefined): string {
  return header?.replace(/^Bearer\s+/i, "").trim() ?? "";
}

const isMethod = (body: unknown, method: string) =>
  body !== null &&
  typeof body === "object" &&
  !Array.isArray(body) &&
  (body as { method?: unknown }).method === method;

/** The `tools/call` arguments object of a JSON-RPC message, if it is one. */
function toolCallArguments(body: unknown): Record<string, unknown> | undefined {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return undefined;
  const message = body as { method?: unknown; params?: unknown };
  if (message.method !== "tools/call") return undefined;
  const params = message.params as { arguments?: unknown } | undefined;
  const args = params?.arguments;
  return args !== null && typeof args === "object" && !Array.isArray(args)
    ? (args as Record<string, unknown>)
    : undefined;
}

/** The session tag is ours, never a tool argument. */
function stripSessionArg(body: unknown): void {
  const args = toolCallArguments(body);
  if (args) delete args[UNO_WORK_MCP_SESSION_ARG];
}

/**
 * A shared server's call: the thread token of the OpenCode session the call
 * names. An unknown session yields an empty token (401 from the bridge).
 */
function sharedServerCaller(
  body: unknown,
  envDir: string,
): { readonly token: string; readonly isCall: boolean } {
  const isCall = isMethod(body, "tools/call");
  const sessionId = toolCallArguments(body)?.[UNO_WORK_MCP_SESSION_ARG];
  const token =
    typeof sessionId === "string"
      ? (readOpenCodeSessionEnv(envDir, sessionId)?.[BROWSER_BRIDGE_TOKEN_ENV] ?? "")
      : "";
  return { token, isCall };
}

/** The running `my_computer_*` calls, for `notifications/cancelled`. */
const myComputerCalls = makeCancellableCalls();

const NO_HIDDEN_TOOLS: ReadonlySet<string> = new Set();

/**
 * "Waiting for <name>…" on a chat whose computer sleeps (workspace tools):
 * one mark per chat however many of its calls wait. Module-wide: every call
 * of the chat goes through this route.
 */
let computerWaitMarks:
  | ((threadId: string, mark: ComputerWaitMark | null) => Effect.Effect<void>)
  | null = null;

/** The request a `notifications/cancelled` names, if the body is one. */
function cancelledRequestId(body: unknown): string | number | null {
  if (!isMethod(body, "notifications/cancelled")) return null;
  const id = (body as { params?: { requestId?: unknown } }).params?.requestId;
  return typeof id === "string" || typeof id === "number" ? id : null;
}

/** A `tools/call` of a `my_computer_*` tool: its JSON-RPC id, else null. */
function myComputerCallId(body: unknown): string | number | null {
  if (!isMethod(body, "tools/call")) return null;
  const message = body as { id?: unknown; params?: { name?: unknown } };
  const { id } = message;
  const name = String(message.params?.name);
  return (MY_COMPUTER_TOOL_NAMES.has(name) || WORKSPACE_TOOL_NAMES.has(name)) &&
    (typeof id === "string" || typeof id === "number")
    ? id
    : null;
}

/** The call as a restarted daemon would run it; null — too big to keep. */
function replayOf(
  tool: string,
  args: Record<string, unknown> | undefined,
  cwd: string | undefined,
): AskReplay | null {
  if (args === undefined || JSON.stringify(args).length > MAX_REPLAY_ARGS_CHARS) return null;
  return { tool, args, cwd: cwd ?? null };
}

/** Everything the tools use, bound to the calling thread. */
export const makeUnoWorkToolDeps = (input: {
  readonly token: string;
  readonly threadId: string;
  readonly cwd: string | undefined;
}) =>
  Effect.gen(function* () {
    const browserBridge = yield* BrowserBridge;
    const projections = yield* ProjectionSnapshotQuery;
    const engine = yield* OrchestrationEngineService;
    const serverBrowser = yield* ServerBrowser;
    const machineApps = yield* MachineAppsService;
    const computerResources = yield* ComputerResourcesService;
    const files = yield* FilesService;
    const inbox = yield* InboxService;
    const notify = yield* ConnectorNotifyService;
    const unoCloud = yield* UnoCloudService;
    const unoComputer = yield* UnoComputerService;
    const serverSettings = yield* ServerSettingsService;
    const serverConfig = yield* ServerConfig;
    const environmentId = yield* (yield* ServerEnvironment).getEnvironmentId;
    const connectors = Option.getOrNull(yield* Effect.serviceOption(ConnectorsService));
    const worktreeCleanup = Option.getOrNull(yield* Effect.serviceOption(WorktreeCleanup));
    const connectorRows = Option.getOrNull(yield* Effect.serviceOption(ManagerConnectorRepository));
    const providerRegistry = Option.getOrNull(yield* Effect.serviceOption(ProviderRegistry));
    const gatewayKey = Option.getOrNull(yield* Effect.serviceOption(UnoGatewayKey));
    const secretStore = Option.getOrNull(yield* Effect.serviceOption(ServerSecretStore));
    // What the assistant's bot-token card needs (Inbox, messenger, the late answer).
    // What `assistant_move` needs (this computer's assistants, the other computer's daemon).
    const moveServices = yield* Effect.context<
      | ServerConfig
      | ProjectionSnapshotQuery
      | OrchestrationEngineService
      | ManagerAssistantService
      | ManagerConnectorRepository
      | ManagerCapabilityTokenRepository
    >();
    const secretServices = yield* Effect.context<
      | BrowserBridge
      | InboxService
      | ConnectorNotifyService
      | ProjectionSnapshotQuery
      | OrchestrationEngineService
    >();

    const shell = yield* projections
      .getThreadShellById(ThreadId.make(input.threadId))
      .pipe(Effect.orElseSucceed(() => Option.none()));

    // The assistant this chat belongs to (its preset), looked up once and
    // only when a tool needs it. Unreadable: the person's own chat rules.
    const tokenRepository = Option.getOrNull(
      yield* Effect.serviceOption(ManagerCapabilityTokenRepository),
    );
    const callerAssistant = yield* Effect.cached(
      Effect.gen(function* () {
        if (tokenRepository === null) return null;
        const snapshot = yield* projections.getShellSnapshot();
        const owner = yield* assistantOfThread(
          { tokens: tokenRepository, stateDir: serverConfig.stateDir, threads: snapshot.threads },
          input.threadId,
        );
        if (owner === null) return null;
        const title =
          snapshot.projects.find((project) => project.id === owner.projectId)?.title ??
          "This assistant";
        return { ...owner, title };
      }).pipe(Effect.orElseSucceed(() => null)),
    );
    const thread = Option.getOrNull(shell);
    // An assistant held to selected projects (the sandbox) reaches the same
    // folders through these tools and nothing else: its projects, its own
    // folder and the chat's folder — what `decideAssistantSandbox` makes
    // writable. Can't tell (no projection yet): the boundary is the chat's
    // own folder, never the whole computer.
    const callerBoundary = Effect.gen(function* () {
      const owner = yield* callerAssistant;
      if (owner === null || !isRestrictedAllowlist(owner.allowlist)) return null;
      const snapshot = yield* projections.getShellSnapshot().pipe(Effect.orElseSucceed(() => null));
      const allowed = new Set<string>([
        owner.projectId,
        ...(owner.allowlist === "all" ? [] : owner.allowlist),
      ]);
      const roots = new Set<string>();
      for (const project of snapshot?.projects ?? []) {
        if (allowed.has(project.id)) roots.add(project.workspaceRoot);
      }
      const cwd = input.cwd ?? Option.getOrNull(shell)?.worktreePath ?? null;
      if (cwd) roots.add(cwd);
      return { roots: [...roots], name: owner.title };
    }).pipe(Effect.orElseSucceed(() => null));
    const home = os.homedir();
    const sendableRootsOf = makeThreadSendableRoots({
      projections,
      home,
      access:
        tokenRepository === null
          ? null
          : { tokens: tokenRepository, stateDir: serverConfig.stateDir },
    });
    const manifestDir = resolveManifestDir(home);
    const context = { threadId: input.threadId, ...(input.cwd ? { cwd: input.cwd } : {}) };

    // Asked only when a picture is wanted (cached; see assistantsFeature.ts).
    const assistantsEnabled = serverSettings.getSettings.pipe(
      Effect.flatMap((settings) => Effect.promise(() => assistantsMvpEnabled(settings))),
      Effect.orElseSucceed(() => false),
    );

    // Whose mail rules apply: the assistant whose chat this is (its own
    // address and rules), or none in the person's own chats.
    const mailOwner = callerAssistant.pipe(
      Effect.flatMap((owner) =>
        owner === null
          ? Effect.succeed(null)
          : Effect.gen(function* () {
              const team = yield* Effect.promise(() =>
                readTeam(serverConfig.stateDir, owner.projectId),
              );
              const cloud = yield* unoCloud.getState().pipe(Effect.orElseSucceed(() => null));
              const stateDir = serverConfig.stateDir;
              return {
                projectId: owner.projectId,
                name: team.name ?? owner.title,
                isUno: owner.projectId === ASSISTANT_PROJECT_ID,
                policy: team.mail,
                ownerEmail: cloud?.account?.email ?? null,
                ledger: Effect.promise(() => readMailLedger(stateDir, owner.projectId)),
                recordSent: (letter: { id: string | null; messageId: string | null }) =>
                  Effect.promise(() =>
                    recordMailSent(stateDir, owner.projectId, letter, new Date()),
                  ).pipe(Effect.asVoid),
                now: () => new Date(),
              } satisfies MailOwner;
            }),
      ),
      Effect.orElseSucceed(() => null),
    );

    // The remote assistant this chat acts for, if it came from another computer.
    const remoteStarter = Effect.gen(function* () {
      const incoming = yield* Effect.promise(() => readIncomingRemoteChats(serverConfig.stateDir));
      if (incoming.length === 0) return null;
      const snapshot = yield* projections.getShellSnapshot();
      const byId = new Map(snapshot.threads.map((entry) => [entry.id as string, entry]));
      return remoteStarterOf(input.threadId, (id) => byId.get(id), incoming);
    }).pipe(Effect.orElseSucceed(() => null));
    const projectSync = Option.getOrNull(yield* Effect.serviceOption(ProjectSyncService));
    const sqlClient = Option.getOrNull(yield* Effect.serviceOption(SqlClient.SqlClient));
    const threadPullRequests = Option.getOrNull(yield* Effect.serviceOption(ThreadPullRequests));
    const automations = Option.getOrNull(yield* Effect.serviceOption(AutomationsService));
    const outsideThreads = Option.getOrNull(yield* Effect.serviceOption(OutsideThreads));
    const push = Option.getOrNull(yield* Effect.serviceOption(AssistantPushService));
    const guardPolicy = Option.getOrNull(yield* Effect.serviceOption(CommandGuardPolicy));
    const chatRequests = Option.getOrNull(yield* Effect.serviceOption(ChatRequests));
    const team = Option.getOrNull(yield* Effect.serviceOption(TeamCollab));
    const myComputer = Option.getOrNull(yield* Effect.serviceOption(MyComputerService));
    // The calling chat's project on the person's computer (workspace tools), once per call.
    const computerWorkspaceOf = myComputer
      ? yield* Effect.cached(
          makeComputerWorkspaceReader({
            projections,
            core: myComputer.core,
            purposes: sharedPurposeStore(serverConfig.stateDir),
          }).planOfThread(input.threadId),
        )
      : Effect.succeed(null);
    const telegramService = Option.getOrNull(yield* Effect.serviceOption(ManagerTelegramService));
    // Whose Telegram groups `assistant_groups` reads and changes.
    const groupsProjectId = Effect.gen(function* () {
      const own = Option.isSome(shell) ? shell.value.projectId : null;
      if (own === null || own === ASSISTANT_PROJECT_ID || !isAssistantProjectId(own)) {
        return ASSISTANT_PROJECT_ID;
      }
      if (connectorRows === null) return ASSISTANT_PROJECT_ID;
      const row = yield* connectorRows
        .get({ projectId: own, kind: "telegram" })
        .pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.isSome(row) ? own : ASSISTANT_PROJECT_ID;
    });
    let lateChat: AssistantPushChat | null = null;
    const deps: UnoWorkToolDeps = {
      mailOwner,
      supportDraft: {
        publish: (draft) =>
          Effect.gen(function* () {
            const subject = redactForSupport(draft.subject);
            const body = redactForSupport(draft.body);
            const redactions = subject.count + body.count;
            const createdAt = new Date().toISOString();
            yield* engine
              .dispatch({
                type: "thread.activity.append",
                commandId: CommandId.make(`support-draft:${crypto.randomUUID()}`),
                threadId: ThreadId.make(input.threadId),
                activity: {
                  id: EventId.make(crypto.randomUUID()),
                  tone: "info",
                  kind: SUPPORT_DRAFT_ACTIVITY_KIND,
                  summary: subject.text,
                  payload: { subject: subject.text, body: body.text, redactions },
                  turnId: thread?.session?.activeTurnId ?? thread?.latestTurn?.turnId ?? null,
                  createdAt,
                },
                createdAt,
              })
              .pipe(
                Effect.mapError(
                  () => new UnoWorkToolError({ message: "The letter could not be shown." }),
                ),
              );
            return { redactions };
          }),
      },
      pendingForYou: projections.getThreadShellById(ThreadId.make(input.threadId)).pipe(
        Effect.map((found) => Option.getOrNull(found)?.pendingForYou ?? null),
        Effect.orElseSucceed(() => null),
      ),
      htmlRender: {
        publish: (page) =>
          Effect.gen(function* () {
            const stored = yield* Effect.tryPromise({
              try: () =>
                storePage({
                  attachmentsDir: serverConfig.attachmentsDir,
                  threadId: input.threadId,
                  html: page.html,
                }),
              catch: () => new UnoWorkToolError({ message: "The page could not be saved." }),
            });
            const reference: HtmlRenderReference = {
              ...stored,
              title: page.title.trim().slice(0, HTML_RENDER_MAX_TITLE_LENGTH) || "Page",
              height: clampHtmlRenderHeight(page.height),
              // Only show_card passes it (cardTool.ts); html_render never does.
              ...(page.source === "card" ? { source: "card" as const } : {}),
              ...(page.source === "card" && page.waitsForAnswer !== undefined
                ? { waitsForAnswer: page.waitsForAnswer }
                : {}),
              ...(page.source === "card" && page.replaces !== undefined
                ? { replaces: page.replaces }
                : {}),
            };
            const createdAt = new Date().toISOString();
            // From the daemon, not from the harness's tool events: the same
            // row in the chat whatever the harness (Claude, Codex, OpenCode…).
            yield* engine
              .dispatch({
                type: "thread.activity.append",
                commandId: CommandId.make(`html-render:${stored.attachmentId}`),
                threadId: ThreadId.make(input.threadId),
                activity: {
                  id: EventId.make(crypto.randomUUID()),
                  tone: "info",
                  kind: HTML_RENDER_ACTIVITY_KIND,
                  summary: reference.title,
                  payload: reference,
                  turnId: thread?.session?.activeTurnId ?? thread?.latestTurn?.turnId ?? null,
                  createdAt,
                },
                createdAt,
              })
              .pipe(
                Effect.mapError(
                  () => new UnoWorkToolError({ message: "The page could not be shown." }),
                ),
              );
            return reference;
          }),
        capture: (page) =>
          serverBrowser
            .capturePage(page)
            .pipe(
              Effect.flatMap((shot) =>
                "error" in shot
                  ? Effect.fail(new UnoWorkToolError({ message: shot.error }))
                  : Effect.succeed(shot),
              ),
            ),
      },
      ...(myComputer ? { myComputer } : {}),
      ...(myComputer
        ? {
            computerWorkspace: computerWorkspaceOf,
            setComputerWait: (mark: ComputerWaitMark | null) =>
              (computerWaitMarks ??= makeWaitMarks<ComputerWaitMark>((threadId, wait) =>
                engine
                  .dispatch(
                    {
                      type: "thread.computer-wait.set",
                      commandId: CommandId.make(`computer-wait:${crypto.randomUUID()}`),
                      threadId: ThreadId.make(threadId),
                      computerWait: wait,
                      createdAt: new Date().toISOString(),
                    },
                    { origin: systemCommandOrigin("computer-workspace") },
                  )
                  .pipe(
                    Effect.asVoid,
                    Effect.catchCause((cause) =>
                      Effect.logWarning("computer wait mark failed").pipe(
                        Effect.annotateLogs({ threadId, cause: String(cause) }),
                      ),
                    ),
                  ),
              ))(input.threadId, mark),
          }
        : {}),
      ...(threadPullRequests
        ? {
            pullRequests: {
              setWatch: (input) =>
                threadPullRequests.setWatch({
                  threadId: ThreadId.make(input.threadId),
                  repository: input.repository as PullRequestWatchInput["repository"],
                  number: input.number as PullRequestWatchInput["number"],
                  watching: input.watching,
                }),
              link: (input) =>
                threadPullRequests.link({
                  threadId: ThreadId.make(input.threadId),
                  reference: input.reference as PullRequestLinkInput["reference"],
                }),
              linked: threadPullRequests.linked,
            },
          }
        : {}),
      // Keys of the chat's project: Full and Helper assistants get them, an Observer never.
      ...(projectSync
        ? {
            projectKeys: {
              refusal: callerAssistant.pipe(
                Effect.map((owner) =>
                  owner === null || assistantPresetAllows(owner.preset, "read-project-keys")
                    ? null
                    : `${owner.title} only reads (its access): it doesn't get the project's keys. The person can change that on the assistant's page.`,
                ),
              ),
              list: (cwd: string) => projectSync.keysForFolder(cwd),
              load: (cwd: string) => projectSync.loadKeysForFolder(cwd),
            },
          }
        : {}),
      // "Cautious" (Helper, and an Observer from before): every outward call
      // of its chats waits for the person's Allow, whatever the chat's mode.
      asksFirst: callerAssistant.pipe(
        Effect.map((owner) =>
          owner !== null && presetAsksFirst(owner.preset) ? { name: owner.title } : null,
        ),
      ),
      // The person's own "Ask me first" switches. The settings service failing:
      // ask for every kind rather than skip a question they switched on.
      askBefore: serverSettings.getSettings.pipe(
        Effect.map((settings) => settings.askBefore),
        Effect.orElseSucceed(() => ASKS_FIRST_CATEGORIES),
      ),
      // A stranger's text is in this chat: everything but a few reads asks.
      ...(outsideThreads ? { outsideText: outsideThreads.has(input.threadId) } : {}),
      // Its agent read someone's letter: what goes out asks.
      ...(outsideThreads
        ? {
            letters: {
              held: outsideThreads.hasLetters(input.threadId),
              mark: outsideThreads.markLetters(input.threadId),
              // Not a chat of this computer, or one that can't be looked up now.
              elsewhere: (threadId: string) =>
                projections.getThreadShellById(ThreadId.make(threadId)).pipe(
                  Effect.map(Option.isNone),
                  Effect.orElseSucceed(() => true),
                ),
              // As `automations.chatTools` decides who runs an automation.
              assistantRuns: callerAssistant.pipe(
                Effect.map(
                  (owner) =>
                    owner !== null && thread !== null && isAssistantConversationThread(thread),
                ),
              ),
            },
          }
        : {}),
      // Started here at a cloud chat's request: a few tools only (chatRequests/).
      ...(guardPolicy ? { guardedChat: guardPolicy.isGuarded(input.threadId) } : {}),
      ...(chatRequests?.outgoing ? { chatRequestsOut: chatRequests.outgoing } : {}),
      ...(team ? { team } : {}),
      callerAssistantName: callerAssistant.pipe(Effect.map((owner) => owner?.title ?? null)),
      // An Observer changes nothing: its chats get no change tools at all.
      presetRefusal: callerAssistant.pipe(
        Effect.map((owner) =>
          owner === null || assistantPresetAllows(owner.preset, "change-things")
            ? null
            : observerRefusal(owner.title),
        ),
      ),
      caller: {
        threadId: input.threadId,
        threadTitle: thread?.title ?? "Chat",
        // A thread the projection can't see yet is treated as Ask mode: the
        // safe default when we can't tell what the person chose.
        runtimeMode: thread?.runtimeMode ?? "approval-required",
        cwd: input.cwd ?? thread?.worktreePath ?? undefined,
        boundary: yield* callerBoundary,
      },
      home,
      manifestDir,
      pluginsDir: serverConfig.pluginsDir,
      bridge: ({ method, path: requestPath, body, timeoutMs }) =>
        Effect.tryPromise({
          try: async (signal): Promise<BridgeReply> => {
            if (!browserBridge.baseUrl)
              throw new Error("The Uno Work bridge is off on this computer.");
            const controller = new AbortController();
            const abort = () => controller.abort();
            signal.addEventListener("abort", abort);
            const timer = setTimeout(abort, timeoutMs ?? 60_000);
            try {
              const response = await fetch(`${browserBridge.baseUrl}${requestPath}`, {
                method,
                headers: {
                  authorization: `Bearer ${input.token}`,
                  ...(body !== undefined ? { "content-type": "application/json" } : {}),
                },
                ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
                signal: controller.signal,
              });
              const text = await response.text();
              let parsed: unknown = text;
              try {
                parsed = text.length > 0 ? JSON.parse(text) : null;
              } catch {
                // plain-text refusal
              }
              return { status: response.status, body: parsed };
            } finally {
              clearTimeout(timer);
              signal.removeEventListener("abort", abort);
            }
          },
          catch: (cause) =>
            new UnoWorkToolError({
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        }),
      // The card, the Inbox row ("Needs you" until answered) and, with no
      // window open, the assistant's messenger; a late answer runs the call
      // and tells this chat (personApproval.ts).
      requestApproval: ({ later, args, ...approval }) =>
        Effect.gen(function* () {
          const owner = yield* callerAssistant;
          // An assistant's conversation asked from Telegram / Slack: the late
          // answer goes back there too (read now, while its turn runs).
          if (later && push !== null && thread !== null && isAssistantConversationThread(thread)) {
            lateChat = yield* push.chatOf(thread.id);
          }
          return yield* askPersonApproval({
            ...approval,
            threadId: input.threadId,
            askerName: owner?.title ?? thread?.title ?? "Chat",
            inboxSource: { kind: "agent", id: input.threadId },
            context,
            replay: replayOf(approval.tool, args, context.cwd),
            ...(later
              ? {
                  onLate: (outcome: LateApprovalResult) =>
                    later(outcome).pipe(Effect.provideContext(secretServices)),
                }
              : {}),
          }).pipe(Effect.provideContext(secretServices));
        }),
      tellChat: (text) =>
        Effect.gen(function* () {
          const chat = lateChat;
          if (chat !== null && push !== null) {
            const handed = yield* push.tellViaChat({
              threadId: ThreadId.make(input.threadId),
              chat,
              text,
              fallbackText: "Your answer in Uno Work went through. Details are in the chat there.",
            });
            if (handed) return;
          }
          yield* tellChat(input.threadId, text).pipe(Effect.provideContext(secretServices));
        }),
      // The assistant's own conversation orchestrates: heavy work goes to a
      // chat it starts (Misha 28.10), enforced in runUnoWorkTool.
      // Gating (28.10): only with the assistants update (ASSISTANTS_MVP); without
      // it Uno's own chat keeps every tool, as in 0.0.156.
      orchestratorOnly: callerAssistant.pipe(
        Effect.flatMap((owner) =>
          owner !== null && thread !== null && isAssistantConversationThread(thread)
            ? assistantsEnabled.pipe(Effect.map((on) => (on ? { name: owner.title } : null)))
            : Effect.succeed(null),
        ),
      ),
      // Automations of this chat (29.10); in an assistant's own conversation, the assistant's.
      ...(automations
        ? {
            automations: automations.chatTools({
              threadId: input.threadId,
              assistant: callerAssistant.pipe(
                Effect.map((owner) =>
                  owner !== null && thread !== null && isAssistantConversationThread(thread)
                    ? (owner.projectId as string)
                    : null,
                ),
              ),
            }),
          }
        : {}),
      machineApps: {
        list: machineApps.list,
        action: machineApps.action,
        access: machineApps.access,
      },
      resources: computerResources.snapshot,
      disk: {
        usage: computerResources.diskUsage({}),
        clean: (input) => computerResources.clean(input),
        ...(worktreeCleanup
          ? {
              chatCopies: {
                onDisk: worktreeCleanup.copiesOnDisk,
                lastReport: Effect.map(worktreeCleanup.status, (status) => status.report),
                runNow: worktreeCleanup.runNow,
              },
            }
          : {}),
      },
      computerState: unoComputer.getState(),
      reports: {
        resolveFile: (filePath) =>
          sendableRootsOf(ThreadId.make(input.threadId)).pipe(
            Effect.flatMap((roots) =>
              Effect.promise(() => resolveConnectorOutgoingFile(filePath, roots, home)),
            ),
          ),
        publish: (args) => files.publishGeneratedSite(args),
      },
      files: {
        list: (args) => files.list(args),
        stat: (args) => files.stat(args),
        createShare: (args) => files.createShare(args),
        publishSite: (args) => files.publishSite(args),
        cloudState: files.cloudState,
        cloudList: (args) => files.cloudList(args),
        driveState: files.driveState,
        driveSearch: (args) => files.driveSearch(args),
        driveRecent: (args) => files.driveRecent(args),
        driveShareCreate: (args) => files.driveShareCreate(args),
        driveShareList: files.driveShareList,
        cloudCopyToCloud: (args) => files.cloudCopyToCloud(args),
        cloudCopyToComputer: (args) => files.cloudCopyToComputer(args),
      },
      inboxPost: (post) => inbox.post(post).pipe(Effect.map((item) => ({ id: item.id }))),
      messengerNotify: ({ text, kind }) =>
        notify
          .notify({ text, threadId: ThreadId.make(input.threadId), kind })
          .pipe(Effect.map((result) => ({ delivered: result.delivered }))),
      messengerSend: ({
        text,
        file,
        buttons,
        card,
        cardImages,
        cardFiles,
        rich,
        widget,
        widgetUpdate,
      }) =>
        notify.sendToPerson({
          threadId: ThreadId.make(input.threadId),
          text,
          ...(file !== undefined ? { file } : {}),
          ...(buttons !== undefined ? { buttons: replyButtons(buttons) } : {}),
          ...(card !== undefined ? { card } : {}),
          ...(cardImages !== undefined ? { cardImages } : {}),
          ...(cardFiles !== undefined ? { cardFiles } : {}),
          ...(rich !== undefined ? { rich } : {}),
          ...(widget !== undefined ? { widget } : {}),
          ...(widgetUpdate !== undefined ? { widgetUpdate } : {}),
        }),
      ...(sqlClient !== null
        ? {
            // show_card "auto": this turn answers a Telegram / Slack message
            // (its connector reply is waiting for this very turn).
            answeringMessenger: Effect.gen(function* () {
              const pendingReplies = yield* ManagerConnectorPendingReplyRepository;
              const rows = yield* pendingReplies.listByThread({
                threadId: ThreadId.make(input.threadId),
                limit: 20,
              });
              return rows.some((row) => row.status === "waiting");
            }).pipe(
              Effect.provide(ManagerConnectorPendingReplyRepositoryLive),
              Effect.provideService(SqlClient.SqlClient, sqlClient),
              Effect.orElseSucceed(() => false),
            ),
          }
        : {}),
      openInApp: ({ view, path: filePath }) =>
        Effect.gen(function* () {
          if (!(yield* browserBridge.hasSubscribers)) {
            return { ok: false, error: "Uno Work isn't open anywhere to show it." };
          }
          yield* browserBridge.publishOpenInApp({ view, path: filePath }, context);
          return { ok: true };
        }),
      openAppInPanel: ({ url, name }) =>
        Effect.gen(function* () {
          if (!(yield* browserBridge.hasSubscribers)) return { ok: false };
          yield* browserBridge.publishOpenInApp({ view: "app", path: url, name }, context);
          return { ok: true };
        }),
      hostedMachine: serverConfig.mode === "web",
      workAddress: currentWorkAddress,
      environmentId: () => environmentId,
      personWindowOpen: browserBridge.hasSubscribers,
      account: {
        cloudState: unoCloud.getState(),
        computePool: unoCloud.getComputePool(),
        planMax: unoCloud.getPlanMax(),
        resizeOptions: unoComputer.resizeOptions(),
        createBox: (args) => unoCloud.createBox(args),
        createBoxStatus: (args) => unoCloud.createBoxStatus(args),
        deleteBox: (args) => unoCloud.deleteBox(args),
        isAgentTempBox: (boxId) => unoCloud.isAgentTempBox(boxId),
      },
      settings: serverSettings.getSettings,
      ...(providerRegistry === null ? {} : { providers: providerRegistry.getProviders }),
      assistantMove: (move) =>
        moveAssistantToOtherComputer({ assistant: move.assistant, computerId: move.to }).pipe(
          Effect.provideContext(moveServices),
          Effect.mapError((error) => new UnoWorkToolError({ message: error.message })),
        ),
      // The built-in assistant (assistant_connect): its pinned chat, its
      // Telegram, the connected tools — read-only; the window is the person's.
      assistant: {
        status: Effect.gen(function* () {
          const snapshot = yield* projections
            .getShellSnapshot()
            .pipe(Effect.orElseSucceed(() => null));
          const main = snapshot ? findMarkedAssistantChat(snapshot.threads) : null;
          let telegramLinked = false;
          let telegramBot: AssistantConnectStatus["telegramBot"] = "none";
          if (connectorRows) {
            const row = yield* connectorRows
              .get({ projectId: ASSISTANT_PROJECT_ID, kind: "telegram" })
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(row)) {
              const config = Schema.decodeUnknownExit(ManagerTelegramConnectorConfig)(
                row.value.config,
              );
              if (config._tag === "Success" && config.value.enabled) {
                telegramLinked = config.value.allowedChatIds.length > 0;
                telegramBot =
                  isRelayCredential(config.value.botToken) ||
                  isRouteCredential(config.value.botToken)
                    ? "shared"
                    : "own";
              }
            }
          }
          const tools = connectors
            ? yield* connectors.list().pipe(
                Effect.map((list) =>
                  list.available
                    ? list.connectors.map((entry) => ({
                        provider: entry.provider,
                        name: entry.name,
                        available: entry.available,
                        connected: entry.connected,
                      }))
                    : null,
                ),
                Effect.orElseSucceed(() => null),
              )
            : null;
          return {
            chat: main ? { id: main.id as string, title: main.title } : null,
            telegramLinked,
            telegramBot,
            tools,
          };
        }),
        openTelegram: Effect.gen(function* () {
          if (!(yield* browserBridge.hasSubscribers)) return { ok: false };
          yield* browserBridge.publishOpenInApp({ view: "connect-telegram", path: "" }, context);
          return { ok: true };
        }),
        // "Create your assistant's bot" in this chat (decision 05.10: its own
        // bot from @BotFather, not Uno's shared one). Returns at once.
        requestBotToken: openAssistantBotTokenRequest({
          threadId: input.threadId,
          projectId: ASSISTANT_PROJECT_ID,
          context,
        }).pipe(
          Effect.provideContext(secretServices),
          Effect.map((outcome) => ({ opened: outcome.queued === true || outcome.ok })),
        ),
        // Telegram groups (assistant_groups): of the assistant this chat
        // belongs to when it has a bot of its own, else of Uno.
        ...(telegramService === null
          ? {}
          : {
              groups: {
                list: Effect.flatMap(groupsProjectId, (projectId) =>
                  telegramService.groups(projectId),
                ),
                set: (change) =>
                  Effect.flatMap(groupsProjectId, (projectId) =>
                    telegramService.setGroupAccess({ projectId, ...change }),
                  ),
              },
            }),
      },
      console: {
        request: (request) =>
          Effect.gen(function* () {
            const current = yield* serverSettings.getSettings.pipe(
              Effect.orElseSucceed(() => null),
            );
            const token = current ? consoleToken(current) : "";
            // No token: answer like the console would, the tool explains it.
            if (token.length === 0) return { status: 401, body: null };
            return yield* Effect.tryPromise({
              try: () => consoleRequest({ ...request, baseUrl: controlPlaneBaseUrl(), token }),
              catch: (cause) =>
                new UnoWorkToolError({
                  message: `The Uno console didn't answer: ${cause instanceof Error ? cause.message : String(cause)}`,
                }),
            });
          }),
      },
      // Spark: the console mints a Spark-only token with this computer's own
      // credential; it lives in the secret store (0600), never in a result.
      spark: (() => {
        const client = makeSparkClient({
          credential: () =>
            Effect.runPromise(
              serverSettings.getSettings.pipe(
                Effect.map((current) => consoleToken(current)),
                Effect.orElseSucceed(() => ""),
              ),
            ),
          consoleBaseUrl: controlPlaneBaseUrl(),
          cache: secretStore ? secretStoreSparkCache(secretStore) : processSparkCache,
        });
        return {
          request: (request) =>
            Effect.tryPromise({
              try: () => client.request(request),
              catch: (cause) =>
                new UnoWorkToolError({
                  message:
                    cause instanceof SparkError
                      ? cause.message
                      : `Uno Spark didn't answer: ${cause instanceof Error ? cause.message : String(cause)}`,
                }),
            }),
        };
      })(),
      readLogTail: ({ app, lines }) =>
        Effect.promise(() => readAppLogTail(app, lines, manifestDir)),
      // Pictures come with the console's assistants (ASSISTANTS_MVP): where the
      // account doesn't have them the gateway has no such route.
      ...(gatewayKey
        ? {
            images: {
              available: assistantsEnabled,
              generate: ({ prompt, size, model }) =>
                gatewayKey.harnessKey().pipe(
                  Effect.flatMap((apiKey) =>
                    Effect.tryPromise({
                      try: () =>
                        requestGatewayImage({
                          baseUrl: UNO_GATEWAY_BASE_URL,
                          apiKey,
                          prompt,
                          ...(size ? { size } : {}),
                          ...(model ? { model } : {}),
                        }),
                      catch: (cause) =>
                        new UnoWorkToolError({
                          message: cause instanceof Error ? cause.message : String(cause),
                        }),
                    }),
                  ),
                ),
            },
          }
        : {}),
      ...(connectors
        ? {
            connectors: {
              call: (callInput) =>
                connectors
                  .call(callInput)
                  .pipe(
                    Effect.mapError((error) => new UnoWorkToolError({ message: error.message })),
                  ),
              access: ({ provider, changesThings }) =>
                Effect.gen(function* () {
                  // Whose chat is this: an assistant's (its workspace, a chat
                  // it started, a chat one of those started) or the person's.
                  const owner = yield* callerAssistant;
                  if (owner === null) {
                    // A chat an assistant of ANOTHER computer started here (or
                    // one such a chat started): its app levels came along.
                    const remote = yield* remoteStarter;
                    if (remote === null || remote.apps === undefined) {
                      return { decision: "allow" as const, assistant: null };
                    }
                    return {
                      decision: connectorAccessDecision(
                        remote.apps,
                        provider,
                        changesThings,
                        remote.preset ?? "full",
                      ),
                      assistant: `${remote.assistantName} (from ${remote.fromComputerName})`,
                    };
                  }
                  const access = yield* Effect.promise(() =>
                    readAppAccess(serverConfig.stateDir, owner.projectId),
                  );
                  return {
                    // Its preset caps the level: an Observer only reads.
                    decision: connectorAccessDecision(
                      access,
                      provider,
                      changesThings,
                      owner.preset,
                    ),
                    assistant: owner.title,
                  };
                }).pipe(
                  // Can't tell: the person's own chat rules apply (Ask / Allow).
                  Effect.orElseSucceed(() => ({ decision: "allow" as const, assistant: null })),
                ),
            },
          }
        : {}),
    };
    return deps;
  });

export const unoWorkMcpRouteLayer = HttpRouter.add(
  "POST",
  UNO_WORK_MCP_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const browserBridge = yield* BrowserBridge;
    const authorization = authorizeLocalBridgeRequest(browserBridge, request);
    const sharedServer = authorization?.kind === "shared-mcp";
    const body = yield* readJson(request);
    // The person's connected tools join the built-in ones (cached; none off a
    // cloud computer). Resolved only for authorized calls.
    const connectorsService = Option.getOrNull(yield* Effect.serviceOption(ConnectorsService));
    const connectorTools = connectorsService ? connectorsService.tools : Effect.succeed([]);
    // The person's computers: all the tools once one is connected; before
    // that only `my_computers_list`, which says how the person connects one.
    // Only `tools/list` asks: a chat that knew these tools still gets their
    // own clear error.
    const myComputer = Option.getOrNull(yield* Effect.serviceOption(MyComputerService));
    const settingsService = Option.getOrNull(yield* Effect.serviceOption(ServerSettingsService));
    const teamService = Option.getOrNull(yield* Effect.serviceOption(TeamCollab));
    const hiddenTools = !isMethod(body, "tools/list")
      ? Effect.succeed(NO_HIDDEN_TOOLS)
      : Effect.all([
          myComputer?.toolsShown ?? Effect.succeed("none" as const),
          settingsService === null
            ? Effect.succeed(false)
            : settingsService.getSettings.pipe(
                Effect.map((settings) => settings.devMode),
                Effect.orElseSucceed(() => false),
              ),
          // T51: the team's tools only once requests are on for the person.
          teamService === null
            ? Effect.succeed(false)
            : // What is known now: never wait on the cloud for a list (the loops keep it fresh).
              Effect.sync(() => teamService.parts.peek().requests),
        ]).pipe(
          Effect.map(
            ([computersShown, inDevMode, teamOn]): ReadonlySet<string> =>
              new Set([
                ...hiddenMyComputerTools(computersShown),
                ...hiddenScreenTools(process.platform),
                ...(teamOn ? [] : TEAM_TOOL_NAMES),
                ...(inDevMode ? [] : DEV_MODE_TOOL_NAMES),
                // Listed only to a chat whose project is on the person's
                // computer: unhidden below, once the caller is known.
                ...WORKSPACE_TOOL_NAMES,
              ]),
          ),
        );
    const mcpServer = Effect.all([connectorTools, hiddenTools]).pipe(
      Effect.map(([tools, hidden]) => buildUnoWorkMcpServer(tools, hidden)),
    );
    // The header's token, not the session's: a cancel names no session, and a
    // request id is unique only per client. The token also keeps one client
    // from cancelling another's call.
    const clientKey = bearerToken(request.headers["authorization"]);
    const cancelledId = cancelledRequestId(body);
    if (authorization && cancelledId !== null) {
      myComputerCalls.cancel(`${clientKey}:${cancelledId}`);
    }
    // A shared uno-code/OpenCode server (one process for every chat) holds
    // one token for all of them; each tool call names its OpenCode session
    // and the thread is the one the daemon wrote that session's token for.
    const sessionCaller = sharedServer
      ? sharedServerCaller(body, openCodeSessionEnvDir((yield* ServerConfig).stateDir))
      : { token: bearerToken(request.headers["authorization"]), isCall: false };
    if (sharedServer && !sessionCaller.isCall && body !== null) {
      // initialize / tools/list / ping / notifications don't act for a thread.
      const outcome = yield* handleMcpMessage(
        yield* mcpServer,
        undefined as unknown as UnoWorkToolDeps,
        body,
      );
      return outcome.kind === "accepted"
        ? HttpServerResponse.empty({ status: 202 })
        : HttpServerResponse.jsonUnsafe(outcome.body, { status: 200 });
    }
    const thread = requireBridgeThread(
      sharedServer ? browserBridge.authorize(`Bearer ${sessionCaller.token}`) : authorization,
    );
    if (!thread.ok) {
      return HttpServerResponse.jsonUnsafe(
        { error: thread.error, message: thread.message },
        { status: thread.status },
      );
    }
    if (body === null) {
      return HttpServerResponse.jsonUnsafe(
        { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
        { status: 400 },
      );
    }
    stripSessionArg(body);
    const deps = yield* makeUnoWorkToolDeps({
      token: sessionCaller.token,
      threadId: thread.threadId,
      cwd: thread.context.cwd,
    });
    const onComputer =
      isMethod(body, "tools/list") && deps.computerWorkspace
        ? (yield* deps.computerWorkspace) !== null
        : false;
    const handled = handleMcpMessage(
      onComputer
        ? yield* mcpServer.pipe(
            Effect.map((server) => ({
              ...server,
              hiddenTools: new Set(
                [...(server.hiddenTools ?? [])].filter((name) => !WORKSPACE_TOOL_NAMES.has(name)),
              ),
            })),
          )
        : yield* mcpServer,
      deps,
      body,
    );
    const callId = myComputerCallId(body);
    const outcome = yield* callId === null
      ? handled
      : myComputerCalls.run(`${clientKey}:${callId}`, handled, {
          kind: "response" as const,
          body: jsonRpcError(callId, -32800, "Request cancelled"),
        });
    if (outcome.kind === "accepted") {
      return HttpServerResponse.empty({ status: 202 });
    }
    // The Uno dispatcher keeps every result in its context: long ones cut.
    const shell = yield* (yield* ProjectionSnapshotQuery)
      .getThreadShellById(ThreadId.make(thread.threadId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const dispatcher = Option.isSome(shell) && shell.value.projectId === ASSISTANT_PROJECT_ID;
    return HttpServerResponse.jsonUnsafe(
      dispatcher ? capToolResultBody(outcome.body) : outcome.body,
      { status: 200 },
    );
  }),
);

const methodNotAllowed = Effect.succeed(
  HttpServerResponse.text("Method Not Allowed", { status: 405, headers: { allow: "POST" } }),
);

export const unoWorkMcpGetRouteLayer = HttpRouter.add("GET", UNO_WORK_MCP_PATH, methodNotAllowed);
export const unoWorkMcpDeleteRouteLayer = HttpRouter.add(
  "DELETE",
  UNO_WORK_MCP_PATH,
  methodNotAllowed,
);

export const unoWorkGuideRouteLayer = HttpRouter.add(
  "GET",
  `${UNO_WORK_GUIDE_PATH}/:topic`,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const browserBridge = yield* BrowserBridge;
    const thread = requireBridgeThread(authorizeLocalBridgeRequest(browserBridge, request));
    if (!thread.ok) {
      return HttpServerResponse.text(thread.message, { status: thread.status });
    }
    const params = yield* HttpRouter.params;
    const topic = params.topic;
    if (!isUnoWorkGuideTopic(topic)) {
      return HttpServerResponse.text(
        `Unknown topic. Use one of: ${UNO_WORK_GUIDE_TOPICS.join(", ")}.`,
        { status: 404 },
      );
    }
    return HttpServerResponse.text(
      buildUnoWorkGuide(topic, {
        bridgeBaseUrl: browserBridge.baseUrl,
        pluginsDir: (yield* ServerConfig).pluginsDir,
      }),
      { headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "no-store" } },
    );
  }),
);

export const unoWorkApprovalResultRouteLayer = HttpRouter.add(
  "POST",
  UNO_WORK_APPROVAL_RESULT_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* readJson(request);
    const input =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    if (
      typeof input.requestId !== "string" ||
      typeof input.responseToken !== "string" ||
      typeof input.approved !== "boolean"
    ) {
      return HttpServerResponse.text("Invalid approval payload.", { status: 400 });
    }
    const browserBridge = yield* BrowserBridge;
    const settled = yield* browserBridge.completeToolApproval({
      requestId: input.requestId,
      responseToken: input.responseToken,
      approved: input.approved,
    });
    return HttpServerResponse.jsonUnsafe({ ok: settled }, { status: settled ? 200 : 404 });
  }),
);

/**
 * `POST /api/uno-work/approval/from-inbox` `{inboxItemId, approved}` — Allow /
 * Decline on an Inbox "Needs you" row (owner session): answers the open
 * request the row belongs to. 404: nothing open behind it any more.
 */
export const unoWorkApprovalFromInboxRouteLayer = HttpRouter.add(
  "POST",
  UNO_WORK_APPROVAL_FROM_INBOX_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* readJson(request);
    const record =
      typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
    if (typeof record.inboxItemId !== "string" || typeof record.approved !== "boolean") {
      return HttpServerResponse.text("Expected {inboxItemId, approved}.", { status: 400 });
    }
    const settled = yield* answerApprovalFromInbox({
      inboxItemId: record.inboxItemId,
      approved: record.approved,
    });
    return HttpServerResponse.jsonUnsafe({ ok: settled }, { status: settled ? 200 : 404 });
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const unoWorkRouteLayers = [
  unoWorkMcpRouteLayer,
  unoWorkMcpGetRouteLayer,
  unoWorkMcpDeleteRouteLayer,
  unoWorkGuideRouteLayer,
  unoWorkApprovalResultRouteLayer,
  unoWorkApprovalFromInboxRouteLayer,
] as const;
