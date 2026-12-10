/**
 * Client for 1-command computer pairing tokens (`POST /api/v1/computers/pairing-token`).
 *
 * Calls the Uno backend via explicit base URL or `accountRequest` (work-proxy /
 * desktop bridge) and returns `{ token, expires_at, hand_protocol, command, cli_command }`.
 * Falls back gracefully to a local preview payload when offline or before the
 * backend endpoint is reachable.
 *
 * @module uno2/pairingTokenClient
 */
import { accountRequest, accountTransport } from "../account/unoAccount";
import { buildThinConnectCommand, HAND_PROTOCOL_V1, normalizeHandProtocol } from "./handProtocol";
import type { ComputerHandKind } from "./types";

const DEFAULT_PAIRING_TTL_MS = 15 * 60_000;

export interface PairingTokenRequest {
  readonly name?: string | undefined;
  readonly kind?: ComputerHandKind | undefined;
  readonly harness_host?: boolean | undefined;
  readonly hand_protocol?: string | undefined;
}

export interface PairingTokenPayload {
  readonly token: string;
  readonly expires_at: string;
  readonly hand_protocol: string;
  readonly command: string;
  readonly cli_command: string;
}

export interface PairingTokenResult extends PairingTokenPayload {
  readonly source: "live" | "preview";
}

export interface RequestPairingTokenOptions {
  readonly baseUrl?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly useAccountRequest?: boolean | undefined;
  readonly fallbackToPreview?: boolean | undefined;
  readonly nowMs?: number | undefined;
}

function generatePreviewToken(): string {
  const randomPart = Math.random().toString(36).slice(2, 10);
  return `uno_pair_${randomPart || "preview01"}`;
}

export function buildLocalPairingTokenPreview(
  input: PairingTokenRequest = {},
  nowMs: number = Date.now(),
): PairingTokenResult {
  const token = generatePreviewToken();
  const handProtocol = normalizeHandProtocol(input.hand_protocol) ?? HAND_PROTOCOL_V1;
  const expiresAt = new Date(nowMs + DEFAULT_PAIRING_TTL_MS).toISOString();

  return {
    token,
    expires_at: expiresAt,
    hand_protocol: handProtocol,
    command: buildThinConnectCommand({
      name: input.name,
      token,
      mode: "curl",
      harnessHost: input.harness_host,
    }),
    cli_command: buildThinConnectCommand({
      name: input.name,
      token,
      mode: "cli",
      harnessHost: input.harness_host,
    }),
    source: "preview",
  };
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function unwrapPairingRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const nested = record.pairing ?? record.data;
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    return nested as Record<string, unknown>;
  }
  return record;
}

export function normalizePairingTokenResponse(
  raw: unknown,
  input: PairingTokenRequest = {},
  nowMs: number = Date.now(),
): PairingTokenPayload | null {
  const record = unwrapPairingRecord(raw);
  if (!record) return null;

  const token = asNonEmptyString(record.token);
  if (!token) return null;

  const handProtocol =
    normalizeHandProtocol(asNonEmptyString(record.hand_protocol)) ??
    normalizeHandProtocol(input.hand_protocol) ??
    HAND_PROTOCOL_V1;
  const expiresAt =
    asNonEmptyString(record.expires_at) ?? new Date(nowMs + DEFAULT_PAIRING_TTL_MS).toISOString();
  const command =
    asNonEmptyString(record.command) ??
    buildThinConnectCommand({
      name: input.name,
      token,
      mode: "curl",
      harnessHost: input.harness_host,
    });
  const cliCommand =
    asNonEmptyString(record.cli_command) ??
    buildThinConnectCommand({
      name: input.name,
      token,
      mode: "cli",
      harnessHost: input.harness_host,
    });

  return {
    token,
    expires_at: expiresAt,
    hand_protocol: handProtocol,
    command,
    cli_command: cliCommand,
  };
}

function resolvePairingApiBaseUrl(explicit?: string | null): string | null {
  if (explicit !== undefined) {
    const trimmed = explicit?.trim() ?? "";
    return trimmed ? trimmed.replace(/\/+$/, "") : null;
  }
  const env = import.meta.env as Record<string, string | undefined> | undefined;
  const configured = env?.VITE_UNO_API_URL?.trim() || env?.VITE_AI_SOURCES_URL?.trim() || "";
  return configured ? configured.replace(/\/+$/, "") : null;
}

export async function requestComputerPairingToken(
  input: PairingTokenRequest = {},
  options: RequestPairingTokenOptions = {},
): Promise<PairingTokenResult> {
  const nowMs = options.nowMs ?? Date.now();
  const fallbackToPreview = options.fallbackToPreview ?? true;
  const useAccount = options.useAccountRequest ?? true;
  const baseUrl = resolvePairingApiBaseUrl(options.baseUrl);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const payload = {
    name: input.name?.trim() || "my-vps",
    kind: input.kind ?? "vps",
    harness_host: input.harness_host === true,
    hand_protocol: normalizeHandProtocol(input.hand_protocol) ?? HAND_PROTOCOL_V1,
  };

  try {
    let raw: unknown = null;

    if (baseUrl) {
      const response = await fetchImpl(`${baseUrl}/api/v1/computers/pairing-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        if (fallbackToPreview) {
          return buildLocalPairingTokenPreview(input, nowMs);
        }
        const detail = await response.text().catch(() => "");
        throw new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`);
      }
      raw = await response.json();
    } else if (useAccount && accountTransport() !== "none") {
      raw = await accountRequest("POST", "/api/v1/computers/pairing-token", payload);
    } else if (fallbackToPreview) {
      return buildLocalPairingTokenPreview(input, nowMs);
    } else {
      throw new Error("Pairing token endpoint недоступен: войдите в аккаунт Uno.");
    }

    const parsed = normalizePairingTokenResponse(raw, input, nowMs);
    if (!parsed) {
      if (fallbackToPreview) {
        return buildLocalPairingTokenPreview(input, nowMs);
      }
      throw new Error("Некорректный ответ POST /api/v1/computers/pairing-token.");
    }

    return {
      ...parsed,
      source: "live",
    };
  } catch (error) {
    if (fallbackToPreview) {
      return buildLocalPairingTokenPreview(input, nowMs);
    }
    throw error;
  }
}
