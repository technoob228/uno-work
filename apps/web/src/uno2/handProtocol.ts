/**
 * Thin Compute Hand protocol (`hand_protocol_v1`) compatibility and 1-command
 * connection helpers (CONTRACTS.md §3).
 *
 * Core invariant: Uno Work 2.0 UI updates independently of connected VPS/Mac
 * hands. Client-vs-server release version drift (e.g. client 0.0.205 vs VPS
 * 0.0.198 or `uno-connect`) MUST NOT trigger "update Uno Work on server"
 * banners. Warnings appear ONLY when the negotiated `hand_protocol` itself is
 * incompatible.
 *
 * @module uno2/handProtocol
 */
import type { MachineStatus } from "../plainLanguage";
import type { ComputerHandStatus } from "./types";

export const HAND_PROTOCOL_V1 = "hand_protocol_v1" as const;

export const SUPPORTED_HAND_PROTOCOLS: ReadonlyArray<string> = [HAND_PROTOCOL_V1];

export interface ParsedHandProtocol {
  readonly raw: string;
  readonly major: number;
}

const HAND_PROTOCOL_PATTERN = /^hand_protocol_v(\d+)$/i;

export function normalizeHandProtocol(protocol: string | null | undefined): string | null {
  const trimmed = protocol?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function parseHandProtocol(protocol: string | null | undefined): ParsedHandProtocol | null {
  const normalized = normalizeHandProtocol(protocol);
  if (!normalized) return null;
  const match = HAND_PROTOCOL_PATTERN.exec(normalized);
  if (!match) return null;
  const major = Number(match[1]);
  if (!Number.isInteger(major) || major < 0) return null;
  return { raw: normalized, major };
}

export function isHandProtocolCompatible(protocol: string | null | undefined): boolean {
  const normalized = normalizeHandProtocol(protocol);
  if (!normalized) return false;
  return SUPPORTED_HAND_PROTOCOLS.includes(normalized);
}

export type HandCompatibilityStatus = "compatible" | "incompatible" | "legacy";

export interface HandCompatibilityResult {
  readonly status: HandCompatibilityStatus;
  readonly compatible: boolean;
  /** True only when a real protocol mismatch requires updating the hand/client. */
  readonly requiresUpdate: boolean;
  readonly protocol: string | null;
  readonly badgeLabel: string;
  readonly warning: string | null;
}

export function evaluateHandProtocolCompatibility(input: {
  readonly handProtocol?: string | null | undefined;
  readonly serverVersion?: string | null | undefined;
  readonly clientVersion?: string | null | undefined;
  /** True when Uno Work 2.0 cloud bot / decoupled mode is active. */
  readonly cloudBotMode?: boolean | undefined;
}): HandCompatibilityResult {
  const normalized = normalizeHandProtocol(input.handProtocol);

  if (normalized !== null) {
    if (isHandProtocolCompatible(normalized)) {
      return {
        status: "compatible",
        compatible: true,
        requiresUpdate: false,
        protocol: normalized,
        badgeLabel: normalized,
        warning: null,
      };
    }

    const parsed = parseHandProtocol(normalized);
    const direction =
      parsed && parsed.major > 1
        ? "Обновите клиент Uno Work: узел использует более новую версию протокола."
        : "Обновите агент uno-connect на этом компьютере: протокол несовместим.";

    return {
      status: "incompatible",
      compatible: false,
      requiresUpdate: true,
      protocol: normalized,
      badgeLabel: `${normalized} (несовместим)`,
      warning: `Несовместимый протокол ${normalized} (клиент поддерживает ${HAND_PROTOCOL_V1}). ${direction}`,
    };
  }

  // No hand_protocol reported (older daemon or cloud box before thin-connect).
  // In Uno Work 2.0 cloud bot mode we do NOT demand exact client-release parity
  // on every minor web bump — only real protocol incompatibility warns.
  if (input.cloudBotMode) {
    return {
      status: "legacy",
      compatible: true,
      requiresUpdate: false,
      protocol: null,
      badgeLabel: input.serverVersion ? `legacy · ${input.serverVersion}` : "legacy",
      warning: null,
    };
  }

  return {
    status: "legacy",
    compatible: true,
    requiresUpdate: false,
    protocol: null,
    badgeLabel: input.serverVersion ? `v${input.serverVersion}` : "legacy",
    warning: null,
  };
}

/**
 * Whether a client/server version banner should be suppressed because the
 * machine speaks a compatible thin hand protocol or runs under Uno Work 2.0
 * cloud bot decoupling.
 */
export function shouldSuppressVersionMismatchBanner(input: {
  readonly handProtocol?: string | null | undefined;
  readonly cloudBotMode?: boolean | undefined;
}): boolean {
  const normalized = normalizeHandProtocol(input.handProtocol);
  if (normalized !== null) {
    return isHandProtocolCompatible(normalized);
  }
  return input.cloudBotMode === true;
}

export function normalizeComputerHandStatus(
  status: MachineStatus | ComputerHandStatus,
): ComputerHandStatus {
  if (status === "online") return "online";
  if (status === "idle" || status === "sleeping") return "idle";
  return "offline";
}

export interface ThinConnectCommandOptions {
  readonly name?: string | undefined;
  readonly token?: string | undefined;
  readonly mode?: "cli" | "curl" | undefined;
  readonly harnessHost?: boolean | undefined;
}

function shellQuoteArg(value: string): string {
  const clean = value.replaceAll(/[^A-Za-z0-9._:@/-]/g, "-").replaceAll(/^-+|-+$/g, "");
  return clean || "my-computer";
}

export function buildThinConnectCommand(options: ThinConnectCommandOptions = {}): string {
  const safeName = shellQuoteArg(options.name?.trim() || "my-vps");
  const token = shellQuoteArg(options.token?.trim() || "uno_pair_live_token");
  const harnessFlag = options.harnessHost ? " --role harness-host --no-local-exec" : "";

  if (options.mode === "cli") {
    return `uno connect --name ${safeName} --protocol ${HAND_PROTOCOL_V1} --token ${token}${harnessFlag}`;
  }

  return `curl -fsSL https://get.uno.place/connect.sh | sh -s -- --name ${safeName} --protocol ${HAND_PROTOCOL_V1} --token ${token}${harnessFlag}`;
}
