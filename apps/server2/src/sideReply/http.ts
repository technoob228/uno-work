/**
 * HTTP endpoint for Uno Work 2.0 Side Reply (owner sessions only):
 *
 * - `POST /api/manager/threads/:threadId/side-reply`
 *   Body: `{ message: string }`
 *   Returns: `SideReplyResponse` (200), `400` on invalid input, `404` if thread
 *   not found, `409 THREAD_NOT_RUNNING` if the thread has no active turn.
 *
 * Strictly read-only: reads `ProjectionSnapshotQuery` + best-effort `git status
 * --porcelain`, redacts secrets, and calls the machine's fast AI route
 * (`UnoGatewayKey` / `resolveAppAiRoute`) with zero agent tools.
 *
 * @module sideReply/http
 */
import { execFile } from "node:child_process";

import {
  APP_SDK_DEFAULT_CHAT_MODEL,
  ThreadId,
  UNO_GATEWAY_BASE_URL,
  type OrchestrationThread,
} from "@t3tools/contracts";
import { Data, Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { AiProviderKeys } from "../aiProviders/AiProviderKeys.ts";
import { APP_API_GATEWAY_ENV } from "../appSdk/AppSdkService.ts";
import {
  probeOpenAiEndpoint,
  resolveAppAiRoute,
  type AppAiRoute,
} from "../appSdk/appAiProviders.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { UnoGatewayKey } from "../unoGatewayKey.ts";
import {
  SIDE_REPLY_MAX_MESSAGE_CHARS,
  isThreadTurnRunning,
  parseGitPorcelainPaths,
  runSideReply,
  type SideReplyModelClient,
  type SideReplyResponse,
} from "./sideReplyLogic.ts";

export const SIDE_REPLY_PATH = "/api/manager/threads/:threadId/side-reply";
export const SIDE_REPLY_MODEL_ENV = "UNO_WORK_SIDE_REPLY_MODEL";

const GIT_STATUS_TIMEOUT_MS = 1_500;
const GIT_STATUS_MAX_BUFFER = 64 * 1024;

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });

const readJsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const parsed = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
});

function readGitChangedFilesBestEffort(cwd: string | null): Promise<ReadonlyArray<string>> {
  if (!cwd) return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      "git",
      ["status", "--porcelain"],
      { cwd, timeout: GIT_STATUS_TIMEOUT_MS, maxBuffer: GIT_STATUS_MAX_BUFFER },
      (error, stdout) => {
        if (error) {
          resolve([]);
          return;
        }
        resolve(parseGitPorcelainPaths(String(stdout)));
      },
    );
  });
}

function extractChatCompletionText(payload: unknown): string {
  if (typeof payload !== "object" || payload === null) return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first = choices[0] as { message?: { content?: unknown } } | undefined;
  const content = first?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part === "object" && part !== null && "text" in part) {
          const text = (part as { text?: unknown }).text;
          return typeof text === "string" ? text : "";
        }
        return "";
      })
      .join("");
  }
  return "";
}

export function makeOpenAiSideReplyClient(input: {
  readonly route: AppAiRoute;
  readonly modelOverride?: string | null;
  readonly fetchImpl?: typeof fetch;
}): SideReplyModelClient {
  const fetchImpl = input.fetchImpl ?? fetch;
  return async ({ systemPrompt, userPrompt, maxTokens, timeoutMs }) => {
    let model = input.modelOverride?.trim() || input.route.defaultModel;
    if (!model) {
      const listed = await probeOpenAiEndpoint(input.route.baseUrl, {
        fetch: fetchImpl,
        timeoutMs: 3_000,
        ...(input.route.apiKey ? { apiKey: input.route.apiKey } : {}),
      });
      model = listed?.ids[0] ?? null;
    }
    if (!model) {
      throw new Error("No model available for side reply route.");
    }

    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...input.route.headers,
    };
    if (input.route.apiKey) {
      headers["authorization"] = `Bearer ${input.route.apiKey}`;
    }

    const response = await fetchImpl(
      `${input.route.baseUrl.replace(/\/+$/, "")}/chat/completions`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          temperature: 0.2,
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );

    if (!response.ok) {
      throw new Error(`Side reply upstream error: HTTP ${response.status}`);
    }

    const parsed = (await response.json()) as unknown;
    return {
      text: extractChatCompletionText(parsed),
      model,
    };
  };
}

export interface HandleSideReplyDeps {
  readonly loadThread: (threadId: string) => Promise<{
    readonly thread: OrchestrationThread;
    readonly workspaceCwd: string | null;
  } | null>;
  readonly readGitChangedFiles?: (cwd: string | null) => Promise<ReadonlyArray<string>>;
  readonly resolveModelClient: () => Promise<SideReplyModelClient | null>;
}

export async function handleSideReplyRequest(
  threadId: string,
  body: Record<string, unknown>,
  deps: HandleSideReplyDeps,
): Promise<{
  readonly status: number;
  readonly body: SideReplyResponse | { readonly code: string; readonly error: string };
}> {
  const trimmedThreadId = threadId.trim();
  if (!trimmedThreadId) {
    return {
      status: 400,
      body: { code: "INVALID_THREAD_ID", error: "Thread id is required." },
    };
  }

  const rawMessage = body["message"];
  if (typeof rawMessage !== "string" || rawMessage.trim().length === 0) {
    return {
      status: 400,
      body: { code: "EMPTY_MESSAGE", error: "A non-empty message is required." },
    };
  }
  if (rawMessage.length > SIDE_REPLY_MAX_MESSAGE_CHARS) {
    return {
      status: 400,
      body: {
        code: "MESSAGE_TOO_LONG",
        error: `Message exceeds ${SIDE_REPLY_MAX_MESSAGE_CHARS} characters.`,
      },
    };
  }

  const loaded = await deps.loadThread(trimmedThreadId);
  if (!loaded) {
    return {
      status: 404,
      body: { code: "THREAD_NOT_FOUND", error: "Thread not found." },
    };
  }

  if (!isThreadTurnRunning(loaded.thread)) {
    return {
      status: 409,
      body: {
        code: "THREAD_NOT_RUNNING",
        error: "Thread does not currently have an active running turn.",
      },
    };
  }

  const readGit = deps.readGitChangedFiles ?? readGitChangedFilesBestEffort;
  const [gitChangedFiles, callModel] = await Promise.all([
    readGit(loaded.workspaceCwd).catch(() => [] as ReadonlyArray<string>),
    deps.resolveModelClient().catch(() => null),
  ]);

  const result = await runSideReply({
    thread: loaded.thread,
    userMessage: rawMessage,
    gitChangedFiles,
    callModel,
  });

  return { status: 200, body: result };
}

class SideReplyError extends Data.TaggedError("SideReplyError")<{
  readonly message: string;
}> {}

export const sideReplyRouteLayer = HttpRouter.add(
  "POST",
  SIDE_REPLY_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const params = yield* HttpRouter.params;
    const body = yield* readJsonBody;
    const projections = yield* ProjectionSnapshotQuery;
    const settings = yield* ServerSettingsService;
    const gatewayKey = Option.getOrNull(yield* Effect.serviceOption(UnoGatewayKey));
    const aiKeys = Option.getOrNull(yield* Effect.serviceOption(AiProviderKeys));
    const context = yield* Effect.context<never>();
    const runPromise = Effect.runPromiseWith(context);

    const gatewayBaseUrl = (
      process.env[APP_API_GATEWAY_ENV]?.trim() || UNO_GATEWAY_BASE_URL
    ).replace(/\/+$/, "");

    const modelOverride = process.env[SIDE_REPLY_MODEL_ENV]?.trim() || null;

    const result = yield* Effect.tryPromise({
      try: () =>
        handleSideReplyRequest(params.threadId ?? "", body, {
          loadThread: async (rawId) => {
            const threadOpt = await runPromise(
              projections
                .getThreadDetailById(ThreadId.make(rawId))
                .pipe(Effect.orElseSucceed(() => Option.none())),
            );
            if (Option.isNone(threadOpt)) return null;
            const thread = threadOpt.value;
            let workspaceCwd: string | null = thread.worktreePath ?? null;
            if (!workspaceCwd) {
              const projectOpt = await runPromise(
                projections
                  .getProjectShellById(thread.projectId)
                  .pipe(Effect.orElseSucceed(() => Option.none())),
              );
              if (Option.isSome(projectOpt)) {
                workspaceCwd = projectOpt.value.workspaceRoot;
              }
            }
            return { thread, workspaceCwd };
          },
          resolveModelClient: async () => {
            const currentSettings = await runPromise(
              settings.getSettings.pipe(Effect.orElseSucceed(() => null)),
            );
            const routed = await resolveAppAiRoute(null, {
              gateway: async () => {
                const key = gatewayKey
                  ? await runPromise(gatewayKey.harnessKey().pipe(Effect.orElseSucceed(() => "")))
                  : "";
                return key.length > 0 ? { baseUrl: gatewayBaseUrl, key } : null;
              },
              gatewayChatModel: async () =>
                currentSettings?.appsAi.chatModel?.trim() || APP_SDK_DEFAULT_CHAT_MODEL,
              byokKey: (provider) =>
                aiKeys
                  ? runPromise(aiKeys.resolve(provider).pipe(Effect.orElseSucceed(() => null)))
                  : Promise.resolve(null),
            });
            if (!routed.ok) return null;
            return makeOpenAiSideReplyClient({
              route: routed.route,
              modelOverride,
            });
          },
        }),
      catch: (cause) =>
        new SideReplyError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchTag("SideReplyError", () =>
        Effect.succeed({
          status: 500,
          body: {
            code: "SIDE_REPLY_FAILED",
            error: "Side reply failed unexpectedly.",
          },
        }),
      ),
    );

    return json(result.body, result.status);
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const sideReplyRouteLayers = [sideReplyRouteLayer] as const;
