import {
  BOT_PROTECTED_CONFIRMATION_CODE,
  ComputePoolState,
  ComputeVmSummary,
  ManagerComputerExecResult,
  type ComputeVmMode,
} from "@t3tools/contracts";
import { Effect, Layer, Option, Schema } from "effect";

import { ServerSettingsService } from "../../serverSettings.ts";
import { ManagerBotProtectedError, ManagerComputeApiError } from "../Errors.ts";
import {
  type CreateComputerRequest,
  type ExecComputerRequest,
  ManagerComputeClient,
  type ManagerComputeClientShape,
} from "../Services/ManagerComputeClient.ts";

const DEFAULT_UNO_COMPUTE_BASE_URL = "https://api.getuno.xyz";
const COMPUTE_REQUEST_TIMEOUT_MS = 20_000;

/**
 * Uno Compute 2.0 CU billing formula (fractional below 1 GB with shared CPU):
 *   - ram_mb <= 256 && vcpu <= 1 -> 0.25 CU
 *   - 256 < ram_mb <= 512 && vcpu <= 1 -> 0.50 CU
 *   - otherwise -> max(vcpu, ceil(ram_mb / 1024))
 */
export function computeBilledCu(ramMb: number, vcpu: number): number {
  if (ramMb <= 256 && vcpu <= 1) return 0.25;
  if (ramMb <= 512 && vcpu <= 1) return 0.5;
  return Math.max(vcpu, Math.ceil(ramMb / 1024));
}

export function defaultVcpuForRamMb(ramMb: number): number {
  if (ramMb <= 1024) return 1;
  if (ramMb <= 2048) return 2;
  if (ramMb <= 4096) return 4;
  if (ramMb <= 8192) return 4;
  if (ramMb <= 16384) return 8;
  return Math.min(32, Math.max(8, Math.floor(ramMb / 2048)));
}

function normalizeVmSummary(raw: unknown): ComputeVmSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const boxId =
    typeof record.box_id === "number"
      ? record.box_id
      : typeof record.id === "number"
        ? record.id
        : null;
  if (boxId === null || !Number.isInteger(boxId)) return null;

  const vmMode: ComputeVmMode =
    record.vm_mode === "instant" || record.mode === "instant" || record.ephemeral === true
      ? "instant"
      : "persistent";
  const ramMb =
    typeof record.ram_mb === "number" && Number.isInteger(record.ram_mb) && record.ram_mb >= 256
      ? record.ram_mb
      : 1024;
  const vcpu = typeof record.vcpu === "number" && record.vcpu > 0 ? record.vcpu : 1;
  const billedCu =
    typeof record.billed_cu === "number" && record.billed_cu > 0
      ? record.billed_cu
      : computeBilledCu(ramMb, vcpu);
  const botProtected =
    typeof record.bot_protected === "boolean" ? record.bot_protected : vmMode === "persistent";
  const networkExit =
    typeof record.network_exit === "string" && record.network_exit.trim().length > 0
      ? record.network_exit
      : vmMode === "instant"
        ? "any"
        : "account:default";

  const candidate: ComputeVmSummary = {
    box_id: boxId,
    name: typeof record.name === "string" && record.name.length > 0 ? record.name : `box-${boxId}`,
    status: typeof record.status === "string" ? record.status : "unknown",
    vm_mode: vmMode,
    ram_mb: ramMb,
    vcpu,
    billed_cu: billedCu,
    bot_protected: botProtected,
    network_exit: networkExit,
    ...(typeof record.overflow_provider === "string" && record.overflow_provider.length > 0
      ? { overflow_provider: record.overflow_provider }
      : {}),
  };

  const decoded = Schema.decodeUnknownExit(ComputeVmSummary)(candidate);
  return decoded._tag === "Success" ? decoded.value : null;
}

function extractErrorPayload(body: unknown): { code?: string; message?: string } {
  if (!body || typeof body !== "object") return {};
  const record = body as Record<string, unknown>;
  const code = typeof record.code === "string" ? record.code : undefined;
  for (const key of ["message", "error", "detail"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return { ...(code ? { code } : {}), message: value };
    }
  }
  return code ? { code } : {};
}

const makeManagerComputeClient = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService;

  const resolveCredentials = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ManagerComputeApiError({
            detail: `Unable to read server settings for Uno Compute: ${cause.message}`,
          }),
      ),
    );
    const apiKey = settings.uno.apiKey.trim() || process.env.UNO_API_KEY?.trim() || "";
    if (apiKey.length === 0) {
      return yield* new ManagerComputeApiError({
        code: "UNO_API_KEY_MISSING",
        detail: "Connect your Uno account API key in Settings before managing Cloud VMs.",
      });
    }
    const baseUrl = (process.env.UNO_API_BASE_URL?.trim() || DEFAULT_UNO_COMPUTE_BASE_URL).replace(
      /\/$/,
      "",
    );
    return { apiKey, baseUrl };
  });

  const requestJson = (input: {
    readonly method: "GET" | "POST";
    readonly path: string;
    readonly body?: unknown;
  }) =>
    Effect.gen(function* () {
      const { apiKey, baseUrl } = yield* resolveCredentials;
      const url = `${baseUrl}${input.path.startsWith("/") ? input.path : `/${input.path}`}`;
      const response = yield* Effect.tryPromise({
        try: () =>
          fetch(url, {
            method: input.method,
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: "application/json",
              ...(input.body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
            signal: AbortSignal.timeout(COMPUTE_REQUEST_TIMEOUT_MS),
          }),
        catch: (cause) =>
          new ManagerComputeApiError({
            detail: cause instanceof Error ? cause.message : "Uno Compute request failed.",
          }),
      });

      const body = yield* Effect.tryPromise({
        try: async () => {
          const text = await response.text();
          if (text.trim().length === 0) return null;
          try {
            return JSON.parse(text) as unknown;
          } catch {
            return text;
          }
        },
        catch: (cause) =>
          new ManagerComputeApiError({
            status: response.status,
            detail: cause instanceof Error ? cause.message : "Unable to read Uno Compute response.",
          }),
      });

      return { status: response.status, ok: response.ok, body };
    });

  const getPoolState: ManagerComputeClientShape["getPoolState"] = () =>
    Effect.gen(function* () {
      const res = yield* requestJson({ method: "GET", path: "/api/v1/compute/pool" });
      if (!res.ok) {
        const err = extractErrorPayload(res.body);
        return yield* new ManagerComputeApiError({
          status: res.status,
          ...(err.code ? { code: err.code } : {}),
          detail: err.message ?? `Failed to load compute pool state (HTTP ${res.status}).`,
        });
      }
      return yield* Schema.decodeUnknownEffect(ComputePoolState)(res.body).pipe(
        Effect.mapError(
          (cause) =>
            new ManagerComputeApiError({
              detail: `Invalid compute pool payload: ${cause.message}`,
            }),
        ),
      );
    });

  const listComputers: ManagerComputeClientShape["listComputers"] = () =>
    Effect.gen(function* () {
      const res = yield* requestJson({ method: "GET", path: "/api/v1/boxes" });
      if (!res.ok) {
        const err = extractErrorPayload(res.body);
        return yield* new ManagerComputeApiError({
          status: res.status,
          ...(err.code ? { code: err.code } : {}),
          detail: err.message ?? `Failed to list computers (HTTP ${res.status}).`,
        });
      }
      const rawList = Array.isArray(res.body)
        ? res.body
        : res.body &&
            typeof res.body === "object" &&
            Array.isArray((res.body as { boxes?: unknown }).boxes)
          ? (res.body as { boxes: ReadonlyArray<unknown> }).boxes
          : [];
      return rawList
        .map(normalizeVmSummary)
        .filter((item): item is ComputeVmSummary => item !== null);
    });

  const getComputer: ManagerComputeClientShape["getComputer"] = (boxId) =>
    Effect.gen(function* () {
      const res = yield* requestJson({ method: "GET", path: `/api/v1/boxes/${boxId}` });
      if (res.status === 404) {
        return Option.none();
      }
      if (!res.ok) {
        const err = extractErrorPayload(res.body);
        return yield* new ManagerComputeApiError({
          status: res.status,
          ...(err.code ? { code: err.code } : {}),
          detail: err.message ?? `Failed to fetch computer ${boxId} (HTTP ${res.status}).`,
        });
      }
      const normalized = normalizeVmSummary(res.body);
      return normalized ? Option.some(normalized) : Option.none();
    });

  const createComputer: ManagerComputeClientShape["createComputer"] = (
    input: CreateComputerRequest,
  ) =>
    Effect.gen(function* () {
      const path = input.mode === "instant" ? "/api/v1/sandboxes" : "/api/v1/boxes";
      const res = yield* requestJson({
        method: "POST",
        path,
        body: {
          mode: input.mode,
          ...(input.name ? { name: input.name } : {}),
          ram_mb: input.ram_mb,
          vcpu: input.vcpu,
          network_exit: input.network_exit,
          bot_protected: input.bot_protected,
          ...(input.image ? { image: input.image } : {}),
          ...(input.expires_in_s ? { expires_in_s: input.expires_in_s } : {}),
        },
      });
      if (!res.ok) {
        const err = extractErrorPayload(res.body);
        return yield* new ManagerComputeApiError({
          status: res.status,
          ...(err.code ? { code: err.code } : {}),
          detail: err.message ?? `Failed to create ${input.mode} VM (HTTP ${res.status}).`,
        });
      }
      const normalized = normalizeVmSummary(res.body);
      if (!normalized) {
        return yield* new ManagerComputeApiError({
          detail: "Compute API returned an unrecognized VM payload.",
        });
      }
      return normalized;
    });

  const execComputer: ManagerComputeClientShape["execComputer"] = (input: ExecComputerRequest) =>
    Effect.gen(function* () {
      const res = yield* requestJson({
        method: "POST",
        path: `/api/v1/boxes/${input.boxId}/exec`,
        body: {
          command: input.command,
          ...(input.reason ? { reason: input.reason } : {}),
          human_confirmed: input.humanConfirmed,
        },
      });
      if (res.status === 403) {
        const err = extractErrorPayload(res.body);
        if (
          err.code === BOT_PROTECTED_CONFIRMATION_CODE ||
          err.message?.includes(BOT_PROTECTED_CONFIRMATION_CODE)
        ) {
          return yield* new ManagerBotProtectedError({
            code: BOT_PROTECTED_CONFIRMATION_CODE,
            boxId: input.boxId,
            ...(err.message ? { detail: err.message } : {}),
          });
        }
      }
      if (!res.ok) {
        const err = extractErrorPayload(res.body);
        return yield* new ManagerComputeApiError({
          status: res.status,
          ...(err.code ? { code: err.code } : {}),
          detail:
            err.message ?? `Command execution failed on box ${input.boxId} (HTTP ${res.status}).`,
        });
      }
      const record = (res.body && typeof res.body === "object" ? res.body : {}) as Record<
        string,
        unknown
      >;
      return yield* Schema.decodeUnknownEffect(ManagerComputerExecResult)({
        box_id: typeof record.box_id === "number" ? record.box_id : input.boxId,
        exit_code: typeof record.exit_code === "number" ? record.exit_code : 0,
        stdout: typeof record.stdout === "string" ? record.stdout : "",
        stderr: typeof record.stderr === "string" ? record.stderr : "",
      }).pipe(
        Effect.mapError(
          (cause) =>
            new ManagerComputeApiError({
              detail: `Invalid exec payload: ${cause.message}`,
            }),
        ),
      );
    });

  return {
    getPoolState,
    listComputers,
    getComputer,
    createComputer,
    execComputer,
  } satisfies ManagerComputeClientShape;
});

export const ManagerComputeClientLive = Layer.effect(
  ManagerComputeClient,
  makeManagerComputeClient,
);
