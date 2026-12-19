/**
 * Internal M7-signed execution bridge for Uno Work 2.0 Personal Mac Hands
 * (`POST /api/internal/my-computer/:computerId/exec`).
 *
 * Disabled (unmounted -> 404) by default in Uno Work 2.0 server until
 * caller-identity verification and an out-of-band owner approval flow are
 * wired. Opt-in only via `UNO_WORK_ENABLE_INTERNAL_MY_COMPUTER_EXEC=1` (never
 * set by desktop). Even when enabled, caller-supplied `approved` and
 * `allowed_folders` fields are ignored — any command requiring approval is
 * refused fail-closed.
 *
 * @module myComputer/internalExecHttp
 */
import { Data, Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { MyComputerService, type MyComputerShape } from "./MyComputerService.ts";
import { MyComputerFailure } from "./myComputerCore.ts";
import { shQuote } from "./workspaceTools.ts";

export const INTERNAL_MY_COMPUTER_EXEC_PATH = "/api/internal/my-computer/:computerId/exec";
export const INTERNAL_MY_COMPUTER_EXEC_ENV_VAR = "UNO_WORK_ENABLE_INTERNAL_MY_COMPUTER_EXEC";
export const HAND_PROTOCOL_HEADER = "x-uno-hand-protocol";
export const HAND_PROTOCOL_VERSION = "hand_protocol_v1";

export function isInternalMyComputerExecEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[INTERNAL_MY_COMPUTER_EXEC_ENV_VAR] === "1";
}

const DEFAULT_TIMEOUT_S = 60;
const MAX_TIMEOUT_S = 600;
const MAX_CAPTURE_BYTES = 64 * 1024;
export const MAX_STDOUT_TAIL_BYTES = 4096;
const COMPUTER_ID_RE = /^[1-9]\d{0,18}$/;

const FORBIDDEN_PROXY_OR_BROWSER_HEADERS: ReadonlyArray<string> = [
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
  "forwarded",
  "origin",
  "cookie",
];

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });

export function isLoopbackOrPrivateBridgeIp(address: string | undefined | null): boolean {
  if (!address) return true;
  const trimmed = address.trim().toLowerCase();
  const normalized = trimmed.startsWith("::ffff:") ? trimmed.slice("::ffff:".length) : trimmed;
  if (normalized === "::1" || normalized === "127.0.0.1" || normalized.startsWith("127.")) {
    return true;
  }
  if (normalized.startsWith("10.")) return true;
  if (normalized.startsWith("192.168.")) return true;
  const m172 = /^172\.(\d{1,3})\./.exec(normalized);
  if (m172) {
    const second = Number.parseInt(m172[1]!, 10);
    if (second >= 16 && second <= 31) return true;
  }
  if (
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe80:")
  ) {
    return true;
  }
  return false;
}

export type InternalAuthDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: string;
      readonly error: string;
    };

/**
 * Verifies that a request arrived directly from `uno-node-agent` `guestProxy`
 * (or local loopback) with the required `X-Uno-Hand-Protocol: hand_protocol_v1`
 * header and ZERO external proxy/browser headers (`X-Forwarded-*`, `Origin`,
 * `Cookie`). External traffic via `WorkProxyHandler` or `<box>.app.uno4.dev`
 * always carries `X-Forwarded-For` / `X-Real-IP` and is unconditionally denied.
 */
export function authorizeInternalExecRequest(request: {
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly source?: unknown;
}): InternalAuthDecision {
  for (const name of FORBIDDEN_PROXY_OR_BROWSER_HEADERS) {
    const val = request.headers[name];
    if (typeof val === "string" && val.trim().length > 0) {
      return { ok: false, status: 403, code: "FORBIDDEN", error: "FORBIDDEN" };
    }
  }

  const source = request.source as
    | { readonly socket?: { readonly remoteAddress?: string | null } }
    | null
    | undefined;
  const remote = source && typeof source === "object" ? source.socket?.remoteAddress : undefined;
  if (!isLoopbackOrPrivateBridgeIp(remote)) {
    return { ok: false, status: 403, code: "FORBIDDEN", error: "FORBIDDEN" };
  }

  const proto = (request.headers[HAND_PROTOCOL_HEADER] ?? "").trim();
  if (proto !== HAND_PROTOCOL_VERSION) {
    return { ok: false, status: 400, code: "INVALID_PROTOCOL", error: "INVALID_PROTOCOL" };
  }
  return { ok: true };
}

/** Keeps the last `maxBytes` UTF-8 bytes of text without splitting a multi-byte character. */
export function tailUtf8(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly trimmed: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return { text, trimmed: false };
  let start = buf.length - maxBytes;
  // Advance past UTF-8 continuation bytes (10xxxxxx) so output stays valid UTF-8.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
    start += 1;
  }
  return { text: buf.subarray(start).toString("utf8"), trimmed: true };
}

function isOfflineCause(cause: unknown): boolean {
  if (cause instanceof MyComputerFailure) {
    if (cause.kind === "timeout") return true;
    if (cause.kind === "off") return false;
  }
  const msg = (cause instanceof Error ? cause.message : String(cause)).toLowerCase();
  return (
    msg.includes("computer_offline") ||
    msg.includes("offline") ||
    msg.includes("went to sleep") ||
    msg.includes("asleep") ||
    msg.includes("didn't start") ||
    msg.includes("did not start") ||
    msg.includes("not connected") ||
    msg.includes("isn't connected") ||
    msg.includes("disconnected") ||
    msg.includes("channel closed") ||
    msg.includes("tunnel closed") ||
    msg.includes("timed out")
  );
}

function normalizeCommand(body: Record<string, unknown>): string | null {
  const rawCmd = typeof body["cmd"] === "string" ? body["cmd"].trim() : "";
  if (rawCmd.length > 0) return rawCmd;
  if (Array.isArray(body["argv"])) {
    const parts = body["argv"].filter((item): item is string => typeof item === "string");
    if (parts.length > 0 && parts.length === body["argv"].length && parts[0]!.trim().length > 0) {
      return parts.map(shQuote).join(" ");
    }
  }
  return null;
}

export interface InternalExecResponse {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

/**
 * Pure policy-checked M7-signed execution handler matching `fishcode`'s
 * `WorkDaemonConnectExecutor` (`ConnectExecRequest` -> `ConnectExecResult`).
 */
export async function executeInternalMyComputerExec(input: {
  readonly computerId: string;
  readonly body: Record<string, unknown>;
  readonly myComputer: MyComputerShape;
  readonly signal?: AbortSignal | undefined;
}): Promise<InternalExecResponse> {
  const { computerId, body, myComputer, signal } = input;
  if (!COMPUTER_ID_RE.test(computerId)) {
    return { status: 400, body: { error: "INVALID_COMPUTER_ID", code: "INVALID_COMPUTER_ID" } };
  }

  if (body["computer_id"] !== undefined && body["computer_id"] !== null) {
    const bodyId = String(body["computer_id"]).trim();
    if (bodyId !== computerId) {
      return { status: 400, body: { error: "COMPUTER_ID_MISMATCH", code: "COMPUTER_ID_MISMATCH" } };
    }
  }

  const cmd = normalizeCommand(body);
  const cwd = typeof body["cwd"] === "string" ? body["cwd"].trim() : "";
  const botId = typeof body["bot_id"] === "string" ? body["bot_id"].trim() : "";
  const taskId = typeof body["task_id"] === "string" ? body["task_id"].trim() : "";
  const autonomyLevel =
    typeof body["autonomy_level"] === "string" ? body["autonomy_level"].trim().toUpperCase() : "";

  if (!cmd || !cwd || !botId) {
    return {
      status: 400,
      body: {
        error: "INVALID_REQUEST",
        code: "INVALID_REQUEST",
        message: "Fields cmd (or argv), cwd, and bot_id are required.",
      },
    };
  }

  const rawTimeoutS =
    typeof body["timeout_s"] === "number" && Number.isFinite(body["timeout_s"])
      ? Math.floor(body["timeout_s"])
      : DEFAULT_TIMEOUT_S;
  const timeoutS = Math.min(MAX_TIMEOUT_S, Math.max(1, rawTimeoutS));

  // 1. Respect "Stop all agents on my computers" local pause state.
  const paused = await myComputer.trust.paused().catch(() => null);
  if (paused !== null) {
    return {
      status: 403,
      body: {
        exit_code: 0,
        stdout_tail: "",
        duration_ms: 0,
        decision: "block",
        reason: "Agents on this computer are currently paused by the owner.",
        preview: cmd,
      },
    };
  }

  // 2. Check known online status & OS via cached status (refreshing once on
  // stale offline so a just-woken Mac isn't rejected from cache).
  let computerOs = "darwin";
  const cached = await myComputer.core.cachedStatus(30_000).catch(() => null);
  if (cached !== null) {
    if (!cached.enabled) {
      return {
        status: 503,
        body: { error: "TRUSTED_EXECUTOR_UNAVAILABLE", code: "TRUSTED_EXECUTOR_UNAVAILABLE" },
      };
    }
    let found = cached.computers.find((c) => c.id === computerId);
    if (found && !found.online) {
      const fresh = await myComputer.core.cachedStatus(0).catch(() => cached);
      found = fresh.computers.find((c) => c.id === computerId) ?? found;
    }
    if (found) {
      if (!found.online) {
        return {
          status: 409,
          body: { error: "COMPUTER_OFFLINE", code: "COMPUTER_OFFLINE" },
        };
      }
      if (found.os) computerOs = found.os;
    }
  }

  // 3. Local trust policy check (tiers + pathPolicy + resolver on the Mac).
  const trustSettings = await myComputer.trust.settings().catch(() => ({
    allowedFolders: [] as ReadonlyArray<string>,
    allowedCommands: [] as ReadonlyArray<string>,
  }));

  let verdict: Awaited<ReturnType<MyComputerShape["judge"]["judge"]>>;
  try {
    // Caller-supplied `allowed_folders` is never trusted on this route; only
    // locally configured owner trust settings are passed to the judge.
    verdict = await myComputer.judge.judge(
      {
        computerId,
        os: computerOs,
        allowedFolders: trustSettings.allowedFolders,
        allowedCommands: trustSettings.allowedCommands,
        extraAllowed: [],
        operation: { kind: "run", command: cmd, cwd },
      },
      signal,
    );
  } catch (cause) {
    if (isOfflineCause(cause)) {
      return { status: 409, body: { error: "COMPUTER_OFFLINE", code: "COMPUTER_OFFLINE" } };
    }
    return {
      status: 502,
      body: {
        error: "POLICY_CHECK_FAILED",
        code: "POLICY_CHECK_FAILED",
        reason: cause instanceof Error ? cause.message : String(cause),
      },
    };
  }

  if (verdict.tier === "blocked" || (verdict.tier === "always" && verdict.askable !== true)) {
    return {
      status: 403,
      body: {
        exit_code: 0,
        stdout_tail: "",
        duration_ms: 0,
        decision: "block",
        reason: verdict.reason || "Blocked by local computer safety policy.",
        preview: cmd,
      },
    };
  }

  // Without an independent out-of-band confirmation channel, never accept
  // caller-supplied `approved: true` from the request body: anything above
  // `free` (including `chat`, `ask`, and askable `always`) or `L1` is refused.
  const needsApproval = verdict.tier !== "free" || autonomyLevel === "L1";
  if (needsApproval) {
    return {
      status: 403,
      body: {
        exit_code: 0,
        stdout_tail: "",
        duration_ms: 0,
        decision: "block",
        code: "APPROVAL_REQUIRED",
        error: "APPROVAL_REQUIRED",
        reason:
          verdict.reason ||
          "Requires independent owner approval before running on personal computer.",
        preview: cmd,
      },
    };
  }

  // 4. Execute over the M7-signed `/channel` tunnel via `myComputer.core.exec`.
  try {
    const result = await myComputer.core.exec(
      {
        computerId,
        cmd,
        cwd,
        timeoutMs: timeoutS * 1000,
        maxOutputBytes: MAX_CAPTURE_BYTES,
        threadId: taskId || `bot:${botId}`,
        trust: { tier: verdict.tier, threadTitle: `Bot ${botId}` },
      },
      signal,
    );
    const tail = tailUtf8(result.text, MAX_STDOUT_TAIL_BYTES);
    const exitCode = result.exitCode ?? (result.timedOut ? 124 : 1);
    return {
      status: 200,
      body: {
        exit_code: exitCode,
        stdout_tail: tail.text,
        truncated: result.cutBytes > 0 || tail.trimmed,
        duration_ms: result.durationMs,
        decision: "allow",
      },
    };
  } catch (cause) {
    if (cause instanceof MyComputerFailure && cause.kind === "off") {
      return {
        status: 503,
        body: { error: "TRUSTED_EXECUTOR_UNAVAILABLE", code: "TRUSTED_EXECUTOR_UNAVAILABLE" },
      };
    }
    if (isOfflineCause(cause)) {
      return {
        status: 409,
        body: { error: "COMPUTER_OFFLINE", code: "COMPUTER_OFFLINE" },
      };
    }
    return {
      status: 502,
      body: {
        error: "EXEC_FAILED",
        code: "EXEC_FAILED",
        reason: cause instanceof Error ? cause.message : String(cause),
      },
    };
  }
}

class InternalMyComputerExecError extends Data.TaggedError("InternalMyComputerExecError")<{
  readonly message: string;
}> {}

export const internalMyComputerExecRouteLayer = HttpRouter.add(
  "POST",
  INTERNAL_MY_COMPUTER_EXEC_PATH,
  Effect.gen(function* () {
    if (!isInternalMyComputerExecEnabled()) {
      return HttpServerResponse.empty({ status: 404 });
    }

    const request = yield* HttpServerRequest.HttpServerRequest;
    const authDecision = authorizeInternalExecRequest({
      headers: request.headers,
      source: request.source,
    });
    if (!authDecision.ok) {
      return json({ error: authDecision.error, code: authDecision.code }, authDecision.status);
    }

    const myComputerOpt = yield* Effect.serviceOption(MyComputerService);
    if (Option.isNone(myComputerOpt)) {
      return json(
        { error: "TRUSTED_EXECUTOR_UNAVAILABLE", code: "TRUSTED_EXECUTOR_UNAVAILABLE" },
        503,
      );
    }

    const params = yield* HttpRouter.params;
    const computerId = (params.computerId ?? "").trim();
    const rawBody = yield* request.json.pipe(Effect.orElseSucceed(() => null));
    if (typeof rawBody !== "object" || rawBody === null || Array.isArray(rawBody)) {
      return json({ error: "INVALID_REQUEST", code: "INVALID_REQUEST" }, 400);
    }

    const response = yield* Effect.tryPromise({
      try: (signal) =>
        executeInternalMyComputerExec({
          computerId,
          body: rawBody as Record<string, unknown>,
          myComputer: myComputerOpt.value,
          signal,
        }),
      catch: (cause) =>
        new InternalMyComputerExecError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchTag("InternalMyComputerExecError", (err) =>
        Effect.succeed({
          status: 502,
          body: { error: "EXEC_FAILED", code: "EXEC_FAILED", reason: err.message },
        }),
      ),
    );

    return json(response.body, response.status);
  }),
);

export const internalMyComputerRouteLayers = [
  Layer.suspend(() =>
    isInternalMyComputerExecEnabled() ? internalMyComputerExecRouteLayer : Layer.empty,
  ),
] as const;
