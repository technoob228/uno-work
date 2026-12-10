import type { EnvironmentId, ServerConfig } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { APP_BASE_NAME, APP_VERSION } from "./branding";
import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";
import {
  evaluateHandProtocolCompatibility,
  normalizeHandProtocol,
  shouldSuppressVersionMismatchBanner,
} from "./uno2/handProtocol";

export interface VersionMismatch {
  readonly clientVersion: string;
  readonly serverVersion: string;
  readonly hint: string;
  readonly protocolIncompatible?: boolean;
  readonly handProtocol?: string | null;
}

export const VERSION_MISMATCH_DISMISSALS_STORAGE_KEY = "t3code:version-mismatch-dismissals:v1";

const VersionMismatchDismissalsSchema = Schema.Struct({
  keys: Schema.Array(Schema.String),
});

type VersionMismatchDismissals = typeof VersionMismatchDismissalsSchema.Type;

function normalizeVersion(version: string | null | undefined): string | null {
  const trimmed = version?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

export function resolveVersionMismatch(
  serverVersion: string | null | undefined,
): VersionMismatch | null {
  const normalizedClientVersion = normalizeVersion(APP_VERSION);
  const normalizedServerVersion = normalizeVersion(serverVersion);
  if (
    !normalizedClientVersion ||
    !normalizedServerVersion ||
    normalizedClientVersion === normalizedServerVersion
  ) {
    return null;
  }

  return {
    clientVersion: normalizedClientVersion,
    serverVersion: normalizedServerVersion,
    hint: `Version mismatch. Try syncing the client and server to the same ${APP_BASE_NAME} version.`,
  };
}

export interface ResolveVersionMismatchOptions {
  /**
   * When true (Uno Work 2.0 cloud bot / thin-hand mode), minor/patch client vs
   * daemon version differences do not trigger warnings unless the negotiated
   * hand protocol itself is incompatible.
   */
  readonly decoupledClientServer?: boolean | undefined;
}

export function resolveServerConfigVersionMismatch(
  serverConfig: Pick<ServerConfig, "environment"> | null | undefined,
  options?: ResolveVersionMismatchOptions,
): VersionMismatch | null {
  const env = serverConfig?.environment;
  if (!env) return null;

  const handProtocol = normalizeHandProtocol(env.handProtocol);
  if (handProtocol !== null) {
    const compat = evaluateHandProtocolCompatibility({
      handProtocol,
      serverVersion: env.serverVersion,
      clientVersion: APP_VERSION,
      cloudBotMode: options?.decoupledClientServer,
    });
    if (compat.compatible) {
      return null;
    }
    return {
      clientVersion: normalizeVersion(APP_VERSION) ?? APP_VERSION,
      serverVersion: normalizeVersion(env.serverVersion) ?? env.serverVersion,
      hint: compat.warning ?? `Incompatible hand protocol (${handProtocol}).`,
      protocolIncompatible: true,
      handProtocol,
    };
  }

  if (
    shouldSuppressVersionMismatchBanner({
      handProtocol: null,
      cloudBotMode: options?.decoupledClientServer,
    })
  ) {
    return null;
  }

  return resolveVersionMismatch(env.serverVersion);
}

export function buildVersionMismatchDismissalKey(
  environmentId: EnvironmentId,
  mismatch: Pick<VersionMismatch, "clientVersion" | "serverVersion">,
): string {
  return `${environmentId}:${mismatch.clientVersion}:${mismatch.serverVersion}`;
}

function readVersionMismatchDismissals(): VersionMismatchDismissals {
  try {
    return (
      getLocalStorageItem(
        VERSION_MISMATCH_DISMISSALS_STORAGE_KEY,
        VersionMismatchDismissalsSchema,
      ) ?? { keys: [] }
    );
  } catch {
    return { keys: [] };
  }
}

function writeVersionMismatchDismissals(document: VersionMismatchDismissals): void {
  try {
    setLocalStorageItem(
      VERSION_MISMATCH_DISMISSALS_STORAGE_KEY,
      document,
      VersionMismatchDismissalsSchema,
    );
  } catch {
    // Dismissal state is best-effort UI state; a storage failure should not block the banner.
  }
}

export function isVersionMismatchDismissed(dismissalKey: string | null | undefined): boolean {
  if (!dismissalKey) {
    return false;
  }
  return readVersionMismatchDismissals().keys.includes(dismissalKey);
}

export function dismissVersionMismatch(dismissalKey: string | null | undefined): void {
  if (!dismissalKey) {
    return;
  }
  const document = readVersionMismatchDismissals();
  if (document.keys.includes(dismissalKey)) {
    return;
  }
  writeVersionMismatchDismissals({
    keys: [...document.keys, dismissalKey],
  });
}

export function appendVersionMismatchHint(
  message: string | null | undefined,
  mismatch: VersionMismatch | null | undefined,
): string | null {
  const normalizedMessage = normalizeVersion(message);
  if (!normalizedMessage) {
    return mismatch?.hint ?? null;
  }
  if (!mismatch) {
    return normalizedMessage;
  }
  return `${normalizedMessage} Hint: ${mismatch.hint}`;
}
