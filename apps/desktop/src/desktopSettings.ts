import * as FS from "node:fs";
import * as Path from "node:path";
import type { DesktopServerExposureMode, DesktopUpdateChannel } from "@t3tools/contracts";

import { resolveDefaultDesktopUpdateChannel } from "./updateChannels.ts";

export interface DesktopSettings {
  readonly serverExposureMode: DesktopServerExposureMode;
  readonly tailscaleServeEnabled: boolean;
  readonly tailscaleServePort: number;
  readonly updateChannel: DesktopUpdateChannel;
  readonly updateChannelConfiguredByUser: boolean;
  /** Uno Work 2.0 opens its window before this computer's server is up. Off by default. */
  readonly windowFirst?: boolean;
}

export const DEFAULT_TAILSCALE_SERVE_PORT = 443;

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  serverExposureMode: "local-only",
  tailscaleServeEnabled: false,
  tailscaleServePort: DEFAULT_TAILSCALE_SERVE_PORT,
  updateChannel: "latest",
  updateChannelConfiguredByUser: false,
};

export function resolveDefaultDesktopSettings(appVersion: string): DesktopSettings {
  return {
    ...DEFAULT_DESKTOP_SETTINGS,
    updateChannel: resolveDefaultDesktopUpdateChannel(appVersion),
  };
}

export function setDesktopServerExposurePreference(
  settings: DesktopSettings,
  requestedMode: DesktopServerExposureMode,
): DesktopSettings {
  return settings.serverExposureMode === requestedMode
    ? settings
    : {
        ...settings,
        serverExposureMode: requestedMode,
      };
}

export function setDesktopTailscaleServePreference(
  settings: DesktopSettings,
  input: { readonly enabled: boolean; readonly port?: number },
): DesktopSettings {
  const port =
    input.port === undefined
      ? settings.tailscaleServePort
      : normalizeTailscaleServePort(input.port);
  return settings.tailscaleServeEnabled === input.enabled && settings.tailscaleServePort === port
    ? settings
    : {
        ...settings,
        tailscaleServeEnabled: input.enabled,
        tailscaleServePort: port,
      };
}

export function normalizeTailscaleServePort(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535
    ? value
    : DEFAULT_TAILSCALE_SERVE_PORT;
}

export function setDesktopUpdateChannelPreference(
  settings: DesktopSettings,
  requestedChannel: DesktopUpdateChannel,
): DesktopSettings {
  return {
    ...settings,
    updateChannel: requestedChannel,
    updateChannelConfiguredByUser: true,
  };
}

export function readDesktopSettings(settingsPath: string, appVersion: string): DesktopSettings {
  const defaultSettings = resolveDefaultDesktopSettings(appVersion);

  try {
    if (!FS.existsSync(settingsPath)) {
      return defaultSettings;
    }

    const raw = FS.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as {
      readonly serverExposureMode?: unknown;
      readonly tailscaleServeEnabled?: unknown;
      readonly tailscaleServePort?: unknown;
      readonly updateChannel?: unknown;
      readonly updateChannelConfiguredByUser?: unknown;
      readonly windowFirst?: unknown;
    };
    const parsedUpdateChannel =
      parsed.updateChannel === "nightly" || parsed.updateChannel === "latest"
        ? parsed.updateChannel
        : null;
    const isLegacySettings = parsed.updateChannelConfiguredByUser === undefined;
    const updateChannelConfiguredByUser =
      parsed.updateChannelConfiguredByUser === true ||
      (isLegacySettings && parsedUpdateChannel === "nightly");

    return {
      serverExposureMode:
        parsed.serverExposureMode === "network-accessible" ? "network-accessible" : "local-only",
      tailscaleServeEnabled: parsed.tailscaleServeEnabled === true,
      tailscaleServePort: normalizeTailscaleServePort(parsed.tailscaleServePort),
      updateChannel:
        updateChannelConfiguredByUser && parsedUpdateChannel !== null
          ? parsedUpdateChannel
          : defaultSettings.updateChannel,
      updateChannelConfiguredByUser,
      ...(parsed.windowFirst === true ? { windowFirst: true } : {}),
    };
  } catch {
    return defaultSettings;
  }
}

export function writeDesktopSettings(settingsPath: string, settings: DesktopSettings): void {
  const directory = Path.dirname(settingsPath);
  const tempPath = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  let preservedUno2Fields: Record<string, unknown> = {};
  try {
    if (FS.existsSync(settingsPath)) {
      const parsed = JSON.parse(FS.readFileSync(settingsPath, "utf8")) as {
        readonly uno2Enabled?: unknown;
        readonly uno2HasEverBeenEnabled?: unknown;
        readonly uno2FirstEnablePending?: unknown;
        readonly uno2EligibilityGrant?: unknown;
        readonly uno2LastFailureReason?: unknown;
      };
      if (typeof parsed?.uno2Enabled === "boolean") {
        preservedUno2Fields.uno2Enabled = parsed.uno2Enabled;
      }
      if (typeof parsed?.uno2HasEverBeenEnabled === "boolean") {
        preservedUno2Fields.uno2HasEverBeenEnabled = parsed.uno2HasEverBeenEnabled;
      }
      if (typeof parsed?.uno2FirstEnablePending === "boolean") {
        preservedUno2Fields.uno2FirstEnablePending = parsed.uno2FirstEnablePending;
      }
      if (
        parsed?.uno2EligibilityGrant !== null &&
        typeof parsed?.uno2EligibilityGrant === "object" &&
        !Array.isArray(parsed?.uno2EligibilityGrant)
      ) {
        preservedUno2Fields.uno2EligibilityGrant = parsed.uno2EligibilityGrant;
      }
      if (
        typeof parsed?.uno2LastFailureReason === "string" &&
        parsed.uno2LastFailureReason.trim().length > 0
      ) {
        preservedUno2Fields.uno2LastFailureReason = parsed.uno2LastFailureReason;
      }
    }
  } catch {
    // ignore corrupt existing file
  }
  const payload =
    Object.keys(preservedUno2Fields).length === 0
      ? settings
      : { ...settings, ...preservedUno2Fields };
  FS.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, settingsPath);
}
