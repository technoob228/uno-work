/**
 * Single desktop feature switch for Uno Work 2.0 (`uno2Enabled` in
 * `desktop-settings.json`, default `false`).
 *
 * When started in classic mode, the desktop shell runs strictly as the release app: no Quick Bar
 * window, no global shortcuts, no macOS hotkey helper, no TTS voice service,
 * no macOS computer actions, no quit draft flush deferral, and no Chromium
 * autoplay/media permission overrides.
 *
 * @module uno2Switch
 */
import * as FS from "node:fs";
import * as Path from "node:path";

import type { DesktopUno2State } from "@t3tools/contracts";
import {
  isJsonContentType,
  isUno2BotsProbeEligible,
  UNO2_ELIGIBILITY_TTL_MS,
  UNO2_FIRST_ENABLE_QUERY_PARAM,
  type Uno2BotsProbeResponse,
} from "@t3tools/shared/uno2Eligibility";

import type { DesktopFlavor } from "./desktopFlavor.ts";
export const UNO2_ENABLED_SETTING_KEY = "uno2Enabled";
export const UNO2_HAS_EVER_BEEN_ENABLED_KEY = "uno2HasEverBeenEnabled";
export const UNO2_FIRST_ENABLE_PENDING_KEY = "uno2FirstEnablePending";
export const UNO2_ELIGIBILITY_GRANT_KEY = "uno2EligibilityGrant";
export const UNO2_LAST_FAILURE_REASON_KEY = "uno2LastFailureReason";
export const UNO2_COLD_START_TIMEOUT_MS = 60_000;
const STABLE_WINDOW_MS = 15_000;
/** Shown in Settings while a session runs classic after 2.0 kept stopping. */
export const UNO2_KEPT_STOPPING_REASON =
  "Uno Work 2.0 stopped several times in a row, so Uno Work opened the classic version for now.";
export interface PersistedUno2EligibilityGrant {
  readonly accountId: string;
  readonly verifiedAt: number;
  readonly expiresAt: number;
}

export interface PersistedUno2State {
  readonly enabled: boolean;
  readonly hasEverBeenEnabled: boolean;
  readonly firstEnablePending: boolean;
  readonly eligibilityGrant: PersistedUno2EligibilityGrant | null;
  readonly lastFailureReason?: string | null;
}

export function parsePersistedUno2EligibilityGrant(
  raw: unknown,
): PersistedUno2EligibilityGrant | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const accountId = typeof rec.accountId === "string" ? rec.accountId.trim() : "";
  const verifiedAt = typeof rec.verifiedAt === "number" ? rec.verifiedAt : Number.NaN;
  const expiresAt = typeof rec.expiresAt === "number" ? rec.expiresAt : Number.NaN;
  if (
    !accountId ||
    !Number.isFinite(verifiedAt) ||
    !Number.isFinite(expiresAt) ||
    verifiedAt <= 0 ||
    expiresAt <= verifiedAt ||
    expiresAt - verifiedAt > UNO2_ELIGIBILITY_TTL_MS
  ) {
    return null;
  }
  return { accountId, verifiedAt, expiresAt };
}

export function createUno2EligibilityGrant(
  accountId: string,
  now: number = Date.now(),
): PersistedUno2EligibilityGrant {
  return {
    accountId,
    verifiedAt: now,
    expiresAt: now + UNO2_ELIGIBILITY_TTL_MS,
  };
}

export function isUno2EligibilityGrantValid(
  grant: PersistedUno2EligibilityGrant | null,
  accountId: string | null,
  now: number = Date.now(),
): boolean {
  return Boolean(
    accountId &&
    grant &&
    grant.accountId === accountId &&
    parsePersistedUno2EligibilityGrant(grant) &&
    grant.verifiedAt <= now &&
    now < grant.expiresAt,
  );
}

const DEFAULT_PERSISTED_UNO2_STATE: PersistedUno2State = {
  enabled: false,
  hasEverBeenEnabled: false,
  firstEnablePending: false,
  eligibilityGrant: null,
};

export function readUno2StateFromFile(settingsPath: string): PersistedUno2State {
  try {
    if (!FS.existsSync(settingsPath)) {
      return DEFAULT_PERSISTED_UNO2_STATE;
    }
    const raw = FS.readFileSync(settingsPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (parsed === null || typeof parsed !== "object") {
      return DEFAULT_PERSISTED_UNO2_STATE;
    }
    const enabled = parsed[UNO2_ENABLED_SETTING_KEY] === true;
    const hasEverBeenEnabled = parsed[UNO2_HAS_EVER_BEEN_ENABLED_KEY] === true || enabled;
    const firstEnablePending = parsed[UNO2_FIRST_ENABLE_PENDING_KEY] === true;
    const eligibilityGrant = parsePersistedUno2EligibilityGrant(parsed[UNO2_ELIGIBILITY_GRANT_KEY]);
    const rawReason = parsed[UNO2_LAST_FAILURE_REASON_KEY];
    const lastFailureReason =
      typeof rawReason === "string" && rawReason.trim().length > 0 ? rawReason.trim() : null;
    return {
      enabled,
      hasEverBeenEnabled,
      firstEnablePending,
      eligibilityGrant,
      ...(lastFailureReason ? { lastFailureReason } : {}),
    };
  } catch {
    return DEFAULT_PERSISTED_UNO2_STATE;
  }
}

export function writeUno2StateToFile(settingsPath: string, state: PersistedUno2State): void {
  let existing: Record<string, unknown> = {};
  try {
    if (FS.existsSync(settingsPath)) {
      const parsed = JSON.parse(FS.readFileSync(settingsPath, "utf8")) as unknown;
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        existing = { ...(parsed as Record<string, unknown>) };
      }
    }
  } catch {
    existing = {};
  }

  const next: Record<string, unknown> = {
    ...existing,
    [UNO2_ENABLED_SETTING_KEY]: Boolean(state.enabled),
    [UNO2_HAS_EVER_BEEN_ENABLED_KEY]: Boolean(state.hasEverBeenEnabled),
    [UNO2_FIRST_ENABLE_PENDING_KEY]: Boolean(state.firstEnablePending),
  };
  if (state.eligibilityGrant) {
    next[UNO2_ELIGIBILITY_GRANT_KEY] = state.eligibilityGrant;
  } else {
    delete next[UNO2_ELIGIBILITY_GRANT_KEY];
  }
  const normalizedReason =
    typeof state.lastFailureReason === "string" && state.lastFailureReason.trim().length > 0
      ? state.lastFailureReason.trim()
      : null;
  if (normalizedReason) {
    next[UNO2_LAST_FAILURE_REASON_KEY] = normalizedReason;
  } else {
    delete next[UNO2_LAST_FAILURE_REASON_KEY];
  }
  const directory = Path.dirname(settingsPath);
  const tempPath = `${settingsPath}.uno2.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  FS.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, settingsPath);
}

export function resolveUno2DisplayNameOverride(input: {
  readonly isDevelopment: boolean;
  readonly flavor: DesktopFlavor;
  readonly envTitle: string | undefined;
}): string | undefined {
  if (!input.isDevelopment && input.flavor !== "stage") {
    return undefined;
  }
  const trimmed = input.envTitle?.trim();
  return trimmed ? trimmed : undefined;
}

export interface DesktopStaticDirs {
  readonly classic: string | null;
  readonly uno2: string | null;
}

/**
 * Resolves the child backend entry script for the active mode:
 * - `uno2Enabled === false`: exact release server (`apps/server/dist/bin.mjs`)
 * - `uno2Enabled === true`: isolated Uno Work 2.0 server (`apps/server2/dist/bin.mjs`)
 */
export function resolveDesktopBackendEntry(appRoot: string, uno2Enabled: boolean): string {
  return Path.join(appRoot, uno2Enabled ? "apps/server2/dist/bin.mjs" : "apps/server/dist/bin.mjs");
}

/**
 * Resolves both bundled UI static directories (release `apps/server/dist/client`
 * and Uno 2.0 `apps/server2/dist/client`) under the desktop app root, falling
 * back to monorepo `apps/web/dist` and `apps/web2/dist` in unpackaged runs.
 */
export function resolveDesktopStaticDirs(appRoot: string): DesktopStaticDirs {
  const pickFirstExisting = (candidates: ReadonlyArray<string>): string | null => {
    for (const candidate of candidates) {
      if (FS.existsSync(Path.join(candidate, "index.html"))) {
        return candidate;
      }
    }
    return null;
  };
  return {
    classic: pickFirstExisting([
      Path.join(appRoot, "apps/server/dist/client"),
      Path.join(appRoot, "apps/web/dist"),
    ]),
    uno2: pickFirstExisting([
      Path.join(appRoot, "apps/server2/dist/client"),
      Path.join(appRoot, "apps/web2/dist"),
    ]),
  };
}

/**
 * Selects which static root directory serves a desktop `t3://` protocol request:
 * follows the active running server (`classic` vs `uno2`), while keeping
 * `/assets/` vs `/assets2/` pinned to their own bundles.
 */
export function selectDesktopStaticRoot(input: {
  readonly requestUrl: string;
  readonly uno2Enabled: boolean;
  readonly classicRoot: string;
  readonly uno2Root: string | null;
}): string | null {
  try {
    const url = new URL(input.requestUrl);
    if (url.pathname.startsWith("/assets2/")) {
      return input.uno2Root;
    }
    if (url.pathname.startsWith("/assets/")) {
      return input.classicRoot;
    }
  } catch {
    // malformed URL falls back to active server state
  }
  return input.uno2Enabled && input.uno2Root ? input.uno2Root : input.classicRoot;
}

/**
 * Computes the URL that Electron's main BrowserWindow loads.
 *
 * In packaged mode the desktop starts the matching server (`apps/server` or
 * `apps/server2`), so the window simply loads `backendHttpUrl` (only appending
 * `?uno2First=1` while the first-enable transition marker is pending).
 */
export function resolveDesktopMainWindowUrl(input: {
  readonly isDevelopment: boolean;
  readonly uno2Enabled: boolean;
  readonly firstEnablePending: boolean;
  readonly backendHttpUrl: string;
  readonly devServerUrl?: string | undefined;
  readonly devServerUrl2?: string | undefined;
}): string {
  if (input.isDevelopment) {
    const base =
      input.uno2Enabled && input.devServerUrl2?.trim()
        ? input.devServerUrl2.trim()
        : (input.devServerUrl ?? "");
    if (!input.uno2Enabled || !input.firstEnablePending || !base) {
      return base;
    }
    try {
      const url = new URL(base);
      url.searchParams.set(UNO2_FIRST_ENABLE_QUERY_PARAM, "1");
      return url.toString();
    } catch {
      return base;
    }
  }

  if (!input.uno2Enabled || !input.firstEnablePending) {
    return input.backendHttpUrl;
  }

  try {
    const url = new URL(input.backendHttpUrl);
    url.searchParams.set(UNO2_FIRST_ENABLE_QUERY_PARAM, "1");
    return url.toString();
  } catch {
    return input.backendHttpUrl;
  }
}

/**
 * Computes the base URL for the Quick Bar (`#/summon`) window: served directly
 * by `apps/server2`, and available only when Uno Work 2.0 is enabled.
 */
export function resolveDesktopSummonBaseUrl(input: {
  readonly isDevelopment: boolean;
  readonly backendHttpUrl: string;
  readonly devServerUrl?: string | undefined;
  readonly devServerUrl2?: string | undefined;
}): string | null {
  if (input.isDevelopment) {
    const candidate = input.devServerUrl2?.trim() || input.devServerUrl?.trim() || "";
    return candidate || null;
  }
  return input.backendHttpUrl || null;
}

export interface Uno2SetEnabledSenderCheckInput {
  readonly senderWebContentsId: number | null;
  readonly senderDestroyed: boolean;
  readonly senderFrameIsMainFrame: boolean;
  readonly senderFrameHasParent: boolean;
  readonly mainWindowWebContentsId: number | null;
  readonly mainWindowDestroyed: boolean;
  readonly isSummonWindow: boolean;
}

/**
 * Authorizes an IPC call to toggle Uno Work 2.0 strictly for the top frame of
 * the main application window (rejecting subframes/iframes, webviews, popups,
 * and Quick Bar summon windows).
 */
export function isMainWindowTopFrameSender(input: Uno2SetEnabledSenderCheckInput): boolean {
  if (input.senderDestroyed || input.mainWindowDestroyed) {
    return false;
  }
  if (input.isSummonWindow) {
    return false;
  }
  if (
    input.senderWebContentsId === null ||
    input.mainWindowWebContentsId === null ||
    input.senderWebContentsId !== input.mainWindowWebContentsId
  ) {
    return false;
  }
  if (!input.senderFrameIsMainFrame || input.senderFrameHasParent) {
    return false;
  }
  return true;
}

export function chooseUno2AtStartup(input: {
  state: PersistedUno2State;
  accountId: string | null;
  now: number;
  hasServer: boolean;
  unfinished: boolean;
  safe: boolean;
}): boolean {
  return (
    input.state.enabled &&
    !input.safe &&
    !input.unfinished &&
    input.hasServer &&
    isUno2EligibilityGrantValid(input.state.eligibilityGrant, input.accountId, input.now)
  );
}

const revocationReasons = {
  "signed-out": "You signed out of Uno Work.",
  changed: "You switched Uno Work accounts.",
  denied: "Uno Work 2.0 is not available for this account.",
};

export function createUno2Switch(deps: {
  settingsPath: string;
  safe: boolean;
  /**
   * This session runs classic because the 2.0 server kept stopping while it
   * worked. Unlike `safe`, the saved choice stays: the next launch is 2.0.
   */
  fallback?: boolean;
  accountId: () => string | null;
  hasServer: () => boolean;
  forceAllowed: () => boolean;
  probe: () => Promise<Uno2BotsProbeResponse>;
  onRevoked: (reason: string) => void;
}) {
  const marker = Path.join(Path.dirname(deps.settingsPath), "uno2-starting");
  let state = readUno2StateFromFile(deps.settingsPath);
  const unfinished = FS.existsSync(marker);
  const running = chooseUno2AtStartup({
    state,
    safe: deps.safe || deps.fallback === true,
    unfinished,
    now: Date.now(),
    accountId: state.enabled ? deps.accountId() : null,
    hasServer: state.enabled && deps.hasServer(),
  });
  let generation = 0;
  let revoked = false;
  const persist = (next: PersistedUno2State) => {
    writeUno2StateToFile(deps.settingsPath, next);
    state = next;
  };
  let stableTimer: ReturnType<typeof setTimeout> | undefined;
  let marked = false;
  const removeMarker = () => {
    FS.rmSync(marker, { force: true });
    marked = false;
  };
  const reset = (reason: string | null) => {
    clearTimeout(stableTimer);
    generation++;
    state = { ...state, enabled: false, eligibilityGrant: null, lastFailureReason: reason };
    try {
      persist(state);
      removeMarker();
    } catch (error) {
      console.warn("[desktop] could not persist Uno 2.0 reset", error);
    }
  };
  // A crash while 2.0 worked is not a reason to turn 2.0 off.
  const fellBack = !running && deps.fallback === true && state.enabled && !unfinished;
  if (!running && !fellBack && (state.enabled || unfinished)) {
    reset(
      state.lastFailureReason ??
        (unfinished
          ? "The previous Uno Work 2.0 launch did not finish."
          : deps.safe
            ? "Started in safe mode."
            : "Uno Work 2.0 needs a new access check or an updated installation."),
    );
  }

  const revoke = (cause: keyof typeof revocationReasons) => {
    if (revoked) return;
    revoked = running;
    const reason = revocationReasons[cause];
    if (running) deps.onRevoked(reason);
    reset(running ? reason : null);
  };
  const check = async () => {
    if (revoked || !deps.hasServer()) return null;
    const id = deps.accountId();
    if (!id) return null;
    const version = generation;
    if (!deps.forceAllowed()) {
      const response = await deps.probe().catch(() => null);
      if (!response || version !== generation || id !== deps.accountId()) return null;
      // The console masks both missing proxy configuration and unlisted accounts as 404.
      if (
        (response.status === 401 || response.status === 403) &&
        isJsonContentType(response.contentType) &&
        response.body !== null &&
        typeof response.body === "object" &&
        !Array.isArray(response.body)
      ) {
        revoke("denied");
        return null;
      }
      if (!isUno2BotsProbeEligible(response)) return null;
    }
    return createUno2EligibilityGrant(id);
  };
  const getState = (): DesktopUno2State => ({
    enabled: state.enabled,
    restartRequired: state.enabled !== running,
    lastError: state.lastFailureReason ?? null,
  });
  return {
    running,
    /** This session is classic only because 2.0 kept stopping; 2.0 stays on. */
    fellBack,
    getState,
    firstEnablePending: () => running && state.firstEnablePending,
    acknowledgeFirstEnable() {
      if (running && state.firstEnablePending) persist({ ...state, firstEnablePending: false });
    },
    launchPending: () => marked,
    beginLaunch() {
      FS.writeFileSync(marker, "", { flag: "wx", mode: 0o600 });
      marked = true;
    },
    windowReady(onFailure: () => void) {
      clearTimeout(stableTimer);
      stableTimer = setTimeout(() => {
        try {
          removeMarker();
        } catch {
          onFailure();
          return;
        }
        // 2.0 is up again: the note about the earlier fallback is history.
        if (state.lastFailureReason) {
          try {
            persist({ ...state, lastFailureReason: null });
          } catch (error) {
            console.warn("[desktop] could not clear the Uno 2.0 failure note", error);
          }
        }
      }, STABLE_WINDOW_MS);
    },
    cleanExit() {
      clearTimeout(stableTimer);
      if (!marked) return;
      try {
        removeMarker();
      } catch (error) {
        console.warn("[desktop] could not remove Uno 2.0 startup marker", error);
      }
    },
    fail(reason: string) {
      revoked = true;
      reset(reason);
    },
    /**
     * Classic for the rest of this session only: the saved choice and access
     * stay, the reason is kept for Settings and the notice.
     */
    fallBackForSession(reason: string) {
      revoked = true;
      clearTimeout(stableTimer);
      generation++;
      try {
        persist({ ...state, lastFailureReason: reason });
        removeMarker();
      } catch (error) {
        console.warn("[desktop] could not save the Uno 2.0 fallback note", error);
      }
    },
    revoke,
    eligible: async () => Boolean(await check()),
    async verify() {
      const version = generation;
      const grant = await check();
      if (grant && version === generation && state.enabled) {
        try {
          persist({ ...state, eligibilityGrant: grant });
        } catch (error) {
          console.warn("[desktop] could not refresh Uno 2.0 access", error);
        }
      }
    },
    async setEnabled(enabled: boolean) {
      const version = ++generation;
      const grant = enabled ? await check() : null;
      if (
        revoked ||
        version !== generation ||
        (enabled && (!grant || grant.accountId !== deps.accountId()))
      ) {
        throw new Error("Could not confirm Uno Work 2.0 access.");
      }
      persist({
        enabled,
        eligibilityGrant: grant,
        lastFailureReason: null,
        hasEverBeenEnabled: state.hasEverBeenEnabled || enabled,
        firstEnablePending: state.firstEnablePending || (enabled && !state.hasEverBeenEnabled),
      });
      return getState();
    },
  };
}
