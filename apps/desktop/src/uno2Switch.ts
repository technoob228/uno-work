/**
 * Single desktop feature switch for Uno Work 2.0 (`uno2Enabled` in
 * `desktop-settings.json`, default `false`).
 *
 * When `false`, the desktop shell runs strictly as the release app: no Quick Bar
 * window, no global shortcuts, no macOS hotkey helper, no TTS voice service,
 * no macOS computer actions, no quit draft flush deferral, and no Chromium
 * autoplay/media permission overrides.
 *
 * @module uno2Switch
 */
import * as FS from "node:fs";
import * as Path from "node:path";

import type {
  DesktopUno2State,
  DesktopUnoAccountRequest,
  DesktopUnoAccountStatus,
} from "@t3tools/contracts";
import {
  isUno2BotsProbeEligible,
  isUno2ForceAllowedByEnv,
  UNO2_DESKTOP_BOTS_PROBE_PATH,
  UNO2_ELIGIBILITY_TTL_MS,
  UNO2_FIRST_ENABLE_QUERY_PARAM,
  type Uno2BotsProbeResponse,
} from "@t3tools/shared/uno2Eligibility";

import type { DesktopFlavor } from "./desktopFlavor.ts";
import {
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_CHANGED_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
} from "./uno2Channels.ts";

export const UNO2_ENABLED_SETTING_KEY = "uno2Enabled";
export const UNO2_HAS_EVER_BEEN_ENABLED_KEY = "uno2HasEverBeenEnabled";
export const UNO2_FIRST_ENABLE_PENDING_KEY = "uno2FirstEnablePending";
export const UNO2_ELIGIBILITY_GRANT_KEY = "uno2EligibilityGrant";

export {
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_CHANGED_CHANNEL,
  UNO2_ELIGIBILITY_TTL_MS,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_ENABLED_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
};

export type Uno2EnabledListener = (enabled: boolean) => void;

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
}

export interface Uno2SwitchController {
  readonly isUno2Enabled: () => boolean;
  readonly setUno2Enabled: (value: boolean) => boolean;
  readonly getState: () => DesktopUno2State;
  readonly acknowledgeFirstEnable: () => void;
  readonly getEligibilityGrant: () => PersistedUno2EligibilityGrant | null;
  readonly setEligibilityGrant: (grant: PersistedUno2EligibilityGrant | null) => void;
  readonly clearEligibilityGrant: () => void;
  readonly hasValidEligibilityGrant: (accountId: string | null, now?: number) => boolean;
  readonly hasNonExpiredEligibilityGrant: (now?: number) => boolean;
  readonly onUno2EnabledChange: (listener: Uno2EnabledListener) => () => void;
  readonly reload: () => boolean;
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
  if (!grant || !accountId) {
    return false;
  }
  if (grant.accountId !== accountId) {
    return false;
  }
  if (
    !Number.isFinite(grant.verifiedAt) ||
    !Number.isFinite(grant.expiresAt) ||
    grant.verifiedAt <= 0 ||
    grant.expiresAt <= grant.verifiedAt ||
    grant.expiresAt - grant.verifiedAt > UNO2_ELIGIBILITY_TTL_MS
  ) {
    return false;
  }
  return now < grant.expiresAt;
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
    return { enabled, hasEverBeenEnabled, firstEnablePending, eligibilityGrant };
  } catch {
    return DEFAULT_PERSISTED_UNO2_STATE;
  }
}

export function readUno2EnabledFromFile(settingsPath: string): boolean {
  return readUno2StateFromFile(settingsPath).enabled;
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
  const directory = Path.dirname(settingsPath);
  const tempPath = `${settingsPath}.uno2.${process.pid}.${Date.now()}.tmp`;
  FS.mkdirSync(directory, { recursive: true });
  FS.writeFileSync(tempPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  FS.renameSync(tempPath, settingsPath);
}

export function writeUno2EnabledToFile(settingsPath: string, enabled: boolean): void {
  const prev = readUno2StateFromFile(settingsPath);
  const nextEnabled = Boolean(enabled);
  const isFirstEnable = nextEnabled && !prev.hasEverBeenEnabled;
  writeUno2StateToFile(settingsPath, {
    enabled: nextEnabled,
    hasEverBeenEnabled: prev.hasEverBeenEnabled || nextEnabled,
    firstEnablePending: isFirstEnable ? true : prev.firstEnablePending,
    eligibilityGrant: prev.eligibilityGrant,
  });
}

export function createUno2Switch(settingsPath: string): Uno2SwitchController {
  let state = readUno2StateFromFile(settingsPath);
  const listeners = new Set<Uno2EnabledListener>();

  const emit = (next: boolean): void => {
    for (const listener of listeners) {
      try {
        listener(next);
      } catch {
        // isolate subscriber errors
      }
    }
  };

  const setEligibilityGrant = (grant: PersistedUno2EligibilityGrant | null): void => {
    const normalized = grant ? parsePersistedUno2EligibilityGrant(grant) : null;
    if (
      state.eligibilityGrant?.accountId === normalized?.accountId &&
      state.eligibilityGrant?.verifiedAt === normalized?.verifiedAt &&
      state.eligibilityGrant?.expiresAt === normalized?.expiresAt
    ) {
      return;
    }
    state = { ...state, eligibilityGrant: normalized };
    writeUno2StateToFile(settingsPath, state);
  };

  return {
    isUno2Enabled: () => state.enabled,
    getState: () => ({
      enabled: state.enabled,
      firstEnablePending: state.firstEnablePending,
    }),
    setUno2Enabled: (value: boolean) => {
      const nextEnabled = Boolean(value);
      const isFirstEnable = nextEnabled && !state.hasEverBeenEnabled;
      const nextState: PersistedUno2State = {
        enabled: nextEnabled,
        hasEverBeenEnabled: state.hasEverBeenEnabled || nextEnabled,
        firstEnablePending: isFirstEnable ? true : state.firstEnablePending,
        eligibilityGrant: state.eligibilityGrant,
      };
      writeUno2StateToFile(settingsPath, nextState);
      const changed = nextState.enabled !== state.enabled;
      state = nextState;
      if (changed) {
        emit(nextState.enabled);
      }
      return state.enabled;
    },
    acknowledgeFirstEnable: () => {
      if (!state.firstEnablePending) return;
      state = { ...state, firstEnablePending: false };
      writeUno2StateToFile(settingsPath, state);
    },
    getEligibilityGrant: () => state.eligibilityGrant,
    setEligibilityGrant,
    clearEligibilityGrant: () => setEligibilityGrant(null),
    hasValidEligibilityGrant: (accountId: string | null, now?: number) =>
      isUno2EligibilityGrantValid(state.eligibilityGrant, accountId, now),
    hasNonExpiredEligibilityGrant: (now: number = Date.now()) =>
      state.eligibilityGrant !== null &&
      isUno2EligibilityGrantValid(state.eligibilityGrant, state.eligibilityGrant.accountId, now),
    onUno2EnabledChange: (listener: Uno2EnabledListener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reload: () => {
      const next = readUno2StateFromFile(settingsPath);
      const changed = next.enabled !== state.enabled;
      state = next;
      if (changed) {
        emit(next.enabled);
      }
      return state.enabled;
    },
  };
}

let defaultSwitch: Uno2SwitchController | null = null;

export function configureUno2Switch(settingsPath: string): Uno2SwitchController {
  defaultSwitch = createUno2Switch(settingsPath);
  return defaultSwitch;
}

export function isUno2Enabled(): boolean {
  return defaultSwitch?.isUno2Enabled() ?? false;
}

export function setUno2Enabled(value: boolean): boolean {
  if (!defaultSwitch) {
    throw new Error("Uno 2.0 switch has not been configured with a desktop settings path.");
  }
  return defaultSwitch.setUno2Enabled(value);
}

export function onUno2EnabledChange(listener: Uno2EnabledListener): () => void {
  if (!defaultSwitch) {
    throw new Error("Uno 2.0 switch has not been configured with a desktop settings path.");
  }
  return defaultSwitch.onUno2EnabledChange(listener);
}

/**
 * Window title overrides (e.g. "Uno Work 2.0 — test") are strictly limited to
 * development or stage builds and must never trigger in a normal release build.
 */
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
  readonly uno2Enabled?: boolean;
  readonly backendHttpUrl: string;
  readonly devServerUrl?: string | undefined;
  readonly devServerUrl2?: string | undefined;
}): string | null {
  if (input.uno2Enabled === false) {
    return null;
  }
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

export interface Uno2EligibilityResult {
  readonly eligible: boolean;
  readonly transient: boolean;
  readonly explicitDenial?: boolean;
  readonly stale?: boolean;
  readonly accountId?: string | null;
}

export interface Uno2EligibilityCheckOptions {
  readonly bypassCache?: boolean;
}

export interface Uno2EligibilityCheckerDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Fail-closed defaults: packaged release ignores `UNO_WORK_ALLOW_UNO2`. */
  readonly isPackaged?: boolean;
  readonly flavor?: DesktopFlavor;
  readonly getAccountStatus: () => DesktopUnoAccountStatus;
  readonly getAccountId?: () => string | null;
  readonly probeBotsHealth?: () => Promise<Uno2BotsProbeResponse>;
  readonly requestAccount?: (input: DesktopUnoAccountRequest) => Promise<Uno2BotsProbeResponse>;
  readonly hasUno2Bundle?: () => boolean;
  readonly onGrantVerified?: (grant: PersistedUno2EligibilityGrant) => void;
  readonly onExplicitDenial?: () => void;
  readonly now?: () => number;
}

export interface Uno2EligibilityChecker {
  readonly check: (options?: Uno2EligibilityCheckOptions) => Promise<boolean>;
  readonly checkDetailed: (options?: Uno2EligibilityCheckOptions) => Promise<Uno2EligibilityResult>;
  readonly reset: () => void;
}

function deriveFallbackAccountId(status: DesktopUnoAccountStatus): string | null {
  if (!status.signedIn) return null;
  const email = status.email?.trim().toLowerCase();
  return email ? `email:${email}` : null;
}

/**
 * Checks whether the signed-in Uno account is explicitly allowed into Uno Work
 * 2.0 by the console (`GET /api/v1/work/bots/health` answers HTTP 200 JSON
 * `{ ok: true }`), bound to the account ID and guarded by a generation counter
 * so responses arriving after sign-out or account switch are discarded.
 */
export function createUno2EligibilityChecker(
  deps: Uno2EligibilityCheckerDeps,
): Uno2EligibilityChecker {
  let generation = 0;
  let cached: { readonly accountId: string; readonly eligible: boolean } | null = null;
  let inFlight: {
    readonly generation: number;
    readonly accountId: string;
    readonly promise: Promise<Uno2EligibilityResult>;
  } | null = null;

  const nowFn = deps.now ?? (() => Date.now());
  const isPackaged = deps.isPackaged ?? true;
  const flavor = deps.flavor ?? "release";
  const resolveAccountId = (status: DesktopUnoAccountStatus): string | null => {
    if (!status.signedIn) return null;
    if (deps.getAccountId) {
      return deps.getAccountId();
    }
    return deriveFallbackAccountId(status);
  };

  const checkDetailed = async (
    options?: Uno2EligibilityCheckOptions,
  ): Promise<Uno2EligibilityResult> => {
    if (deps.hasUno2Bundle && !deps.hasUno2Bundle()) {
      return { eligible: false, transient: false };
    }
    if (isUno2ForceAllowedByEnv(deps.env, { isPackaged, flavor })) {
      return { eligible: true, transient: false };
    }
    const status = deps.getAccountStatus();
    const accountId = resolveAccountId(status);
    if (!status.signedIn || !accountId) {
      cached = null;
      return { eligible: false, transient: false, explicitDenial: true, accountId: null };
    }
    if (cached !== null && cached.accountId !== accountId) {
      cached = null;
    }
    if (!options?.bypassCache && cached !== null && cached.accountId === accountId) {
      return {
        eligible: cached.eligible,
        transient: false,
        ...(cached.eligible ? {} : { explicitDenial: true }),
        accountId,
      };
    }
    if (
      !options?.bypassCache &&
      inFlight !== null &&
      inFlight.generation === generation &&
      inFlight.accountId === accountId
    ) {
      return inFlight.promise;
    }

    const myGeneration = generation;
    const myAccountId = accountId;
    const probe: Promise<Uno2EligibilityResult> = (async () => {
      try {
        const response = deps.probeBotsHealth
          ? await deps.probeBotsHealth()
          : await deps.requestAccount!({
              method: "GET",
              path: UNO2_DESKTOP_BOTS_PROBE_PATH,
            });
        const currentStatus = deps.getAccountStatus();
        const currentAccountId = resolveAccountId(currentStatus);
        if (
          myGeneration !== generation ||
          !currentStatus.signedIn ||
          currentAccountId !== myAccountId
        ) {
          return { eligible: false, transient: false, stale: true, accountId: myAccountId };
        }

        const eligible = isUno2BotsProbeEligible({
          status: response.status,
          body: response.body,
          contentType: response.contentType,
        });
        const explicitDenial =
          response.status === 401 || response.status === 403 || response.status === 404;

        if (eligible) {
          cached = { accountId: myAccountId, eligible: true };
          deps.onGrantVerified?.(createUno2EligibilityGrant(myAccountId, nowFn()));
          return { eligible: true, transient: false, accountId: myAccountId };
        }
        if (explicitDenial) {
          cached = { accountId: myAccountId, eligible: false };
          deps.onExplicitDenial?.();
          return {
            eligible: false,
            transient: false,
            explicitDenial: true,
            accountId: myAccountId,
          };
        }
        return {
          eligible: false,
          transient: true,
          explicitDenial: false,
          accountId: myAccountId,
        };
      } catch {
        const currentStatus = deps.getAccountStatus();
        const currentAccountId = resolveAccountId(currentStatus);
        if (
          myGeneration !== generation ||
          !currentStatus.signedIn ||
          currentAccountId !== myAccountId
        ) {
          return { eligible: false, transient: false, stale: true, accountId: currentAccountId };
        }
        return {
          eligible: false,
          transient: true,
          explicitDenial: false,
          accountId: myAccountId,
        };
      }
    })().finally(() => {
      if (inFlight?.promise === probe) {
        inFlight = null;
      }
    });
    if (!options?.bypassCache) {
      inFlight = { generation: myGeneration, accountId: myAccountId, promise: probe };
    }
    return probe;
  };

  return {
    checkDetailed,
    check: async (options?: Uno2EligibilityCheckOptions) => (await checkDetailed(options)).eligible,
    reset: () => {
      generation += 1;
      cached = null;
      inFlight = null;
    },
  };
}

export interface Uno2SummonLifecycle {
  readonly warmUp: () => void;
  readonly onAppFocus: () => void;
  readonly dispose: () => void;
}

export interface Uno2RuntimeGateDeps<TSummon extends Uno2SummonLifecycle> {
  readonly switchController: Uno2SwitchController;
  readonly createSummonController: () => TSummon;
  readonly applyAutoplaySwitch: () => void;
  readonly setMediaPermissionHandlers: (enabled: boolean) => void;
  readonly flushUnsavedDrafts: () => Promise<void>;
  readonly notifyWindowsSwitchChanged?: (enabled: boolean) => void;
  readonly onRuntimeStateChange?: (enabled: boolean) => void;
  readonly deferSummonWarmUpOnSwitch?: boolean;
  readonly getBackendThreadpoolSize?: () => string;
  /** Optional cold-start guard checked before `reconcileBeforeStartup()` runs. */
  readonly canEnableBeforeReconcile?: () => boolean;
}

export interface Uno2RuntimeGate<TSummon extends Uno2SummonLifecycle> {
  readonly isEnabled: () => boolean;
  readonly setEnabled: (value: boolean) => boolean;
  readonly getState: () => DesktopUno2State;
  readonly acknowledgeFirstEnable: () => void;
  readonly getEligibilityGrant: () => PersistedUno2EligibilityGrant | null;
  readonly setEligibilityGrant: (grant: PersistedUno2EligibilityGrant | null) => void;
  readonly clearEligibilityGrant: () => void;
  readonly hasValidEligibilityGrant: (accountId: string | null, now?: number) => boolean;
  readonly applyEarlyStartupSwitches: () => void;
  readonly configureSessionPermissions: () => void;
  readonly resolveBackendEnv: () => Record<string, string>;
  readonly onMainWindowCreated: () => void;
  readonly warmUpSummonIfEnabled: () => void;
  readonly getSummonController: () => TSummon | null;
  readonly getActiveSummonController: () => TSummon | null;
  readonly onAppFocus: () => void;
  readonly shouldFlushDraftsOnQuit: () => boolean;
  readonly flushUnsavedDraftsIfEnabled: () => Promise<void>;
  readonly dispose: () => void;
}

/**
 * Coordinates every autonomous Uno Work 2.0 desktop capability behind the
 * single `Uno2SwitchController`.
 *
 * When `isUno2Enabled()` is `false`:
 * - no summon controller / Quick Bar window / global shortcuts / hotkey helper
 *   / TTS voice service / macOS computer actions are ever created or warmed up;
 * - no autoplay CLI switch or custom media permission handlers are installed;
 * - no quit draft flush deferral or UV_THREADPOOL_SIZE override is applied.
 */
export function createUno2RuntimeGate<TSummon extends Uno2SummonLifecycle>(
  deps: Uno2RuntimeGateDeps<TSummon>,
): Uno2RuntimeGate<TSummon> {
  let summonController: TSummon | null = null;
  let mainWindowReady = false;
  let sessionConfigured = false;
  let disposed = false;

  const ensureSummonController = (): TSummon | null => {
    if (disposed || !deps.switchController.isUno2Enabled()) {
      return null;
    }
    summonController ??= deps.createSummonController();
    return summonController;
  };

  const disposeSummonController = (): void => {
    if (!summonController) return;
    const current = summonController;
    summonController = null;
    current.dispose();
  };

  const unsubscribe = deps.switchController.onUno2EnabledChange((enabled) => {
    if (disposed) return;
    if (enabled) {
      deps.onRuntimeStateChange?.(true);
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(true);
      }
      if (mainWindowReady && !deps.deferSummonWarmUpOnSwitch) {
        ensureSummonController()?.warmUp();
      }
    } else {
      disposeSummonController();
      if (sessionConfigured) {
        deps.setMediaPermissionHandlers(false);
      }
      deps.onRuntimeStateChange?.(false);
    }
    deps.notifyWindowsSwitchChanged?.(enabled);
  });

  const canEnableBeforeReconcile = (): boolean =>
    deps.canEnableBeforeReconcile ? deps.canEnableBeforeReconcile() : true;

  return {
    isEnabled: () => deps.switchController.isUno2Enabled(),
    setEnabled: (value: boolean) => deps.switchController.setUno2Enabled(value),
    getState: () => deps.switchController.getState(),
    acknowledgeFirstEnable: () => deps.switchController.acknowledgeFirstEnable(),
    getEligibilityGrant: () => deps.switchController.getEligibilityGrant(),
    setEligibilityGrant: (grant: PersistedUno2EligibilityGrant | null) =>
      deps.switchController.setEligibilityGrant(grant),
    clearEligibilityGrant: () => deps.switchController.clearEligibilityGrant(),
    hasValidEligibilityGrant: (accountId: string | null, now?: number) =>
      deps.switchController.hasValidEligibilityGrant(accountId, now),
    applyEarlyStartupSwitches: () => {
      if (!deps.switchController.isUno2Enabled() || !canEnableBeforeReconcile()) return;
      deps.applyAutoplaySwitch();
    },
    configureSessionPermissions: () => {
      sessionConfigured = true;
      if (!deps.switchController.isUno2Enabled() || !canEnableBeforeReconcile()) return;
      deps.setMediaPermissionHandlers(true);
    },
    resolveBackendEnv: () => {
      if (!deps.switchController.isUno2Enabled()) return {};
      return {
        UV_THREADPOOL_SIZE: deps.getBackendThreadpoolSize?.() ?? "16",
      };
    },
    onMainWindowCreated: () => {
      mainWindowReady = true;
      if (!deps.switchController.isUno2Enabled()) return;
      ensureSummonController()?.warmUp();
    },
    warmUpSummonIfEnabled: () => {
      if (disposed || !mainWindowReady || !deps.switchController.isUno2Enabled()) return;
      ensureSummonController()?.warmUp();
    },
    getSummonController: () => ensureSummonController(),
    getActiveSummonController: () => summonController,
    onAppFocus: () => {
      if (!deps.switchController.isUno2Enabled()) return;
      summonController?.onAppFocus();
    },
    shouldFlushDraftsOnQuit: () => deps.switchController.isUno2Enabled(),
    flushUnsavedDraftsIfEnabled: async () => {
      if (!deps.switchController.isUno2Enabled()) return;
      await deps.flushUnsavedDrafts();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      disposeSummonController();
    },
  };
}

export interface Uno2BackendSwitcherDeps {
  readonly runtime: Pick<
    Uno2RuntimeGate<Uno2SummonLifecycle>,
    | "isEnabled"
    | "setEnabled"
    | "warmUpSummonIfEnabled"
    | "getEligibilityGrant"
    | "setEligibilityGrant"
    | "clearEligibilityGrant"
    | "hasValidEligibilityGrant"
  >;
  readonly eligibility: Uno2EligibilityChecker;
  readonly isForceAllowed: () => boolean;
  readonly isSignedIn: () => boolean;
  readonly getAccountId: () => string | null;
  readonly hasUno2Server: () => boolean;
  readonly stopBackendAndWaitForExit: () => Promise<void>;
  readonly startBackend: () => void;
  readonly waitForBackendReady: () => Promise<void>;
  readonly reloadMainWindow: () => void;
  readonly notifySwitchChanged: (enabled: boolean) => void;
  readonly now?: () => number;
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
}

export interface Uno2BackendSwitcher {
  readonly setEnabled: (nextEnabled: boolean) => Promise<boolean>;
  readonly reconcileBeforeStartup: () => boolean;
  readonly verifyAfterStartup: () => Promise<void>;
  readonly cancelPendingChecks: () => void;
  readonly handleAccountChanged: (input: {
    readonly signedIn: boolean;
    readonly accountChanged: boolean;
  }) => Promise<void>;
}

/**
 * Coordinates switching between the release server (`apps/server`) and the
 * isolated Uno Work 2.0 server (`apps/server2`) in the main process, enforcing
 * account-bound console eligibility (with 7-day grant expiry and generation
 * guards) and rolling back cleanly if `server2` fails to start.
 */
export function createUno2BackendSwitcher(deps: Uno2BackendSwitcherDeps): Uno2BackendSwitcher {
  let generation = 0;
  let switchInFlight: Promise<boolean> | null = null;
  const nowFn = deps.now ?? (() => Date.now());

  const cancelPendingChecks = (): void => {
    generation += 1;
    deps.eligibility.reset();
  };

  const performSwitch = async (nextEnabled: boolean): Promise<boolean> => {
    if (nextEnabled) {
      const startGeneration = generation;
      const forceAllowed = deps.isForceAllowed();
      const startAccountId = forceAllowed ? null : deps.getAccountId();

      if (!deps.hasUno2Server()) {
        deps.log?.("[desktop] refusing Uno 2.0 enable: server2 bundle is missing");
        return false;
      }
      if (!forceAllowed && (!deps.isSignedIn() || !startAccountId)) {
        deps.log?.("[desktop] refusing Uno 2.0 enable: account is not signed in");
        return false;
      }

      const result = await deps.eligibility.checkDetailed({ bypassCache: true });
      if (
        startGeneration !== generation ||
        result.stale === true ||
        (!forceAllowed && (!deps.isSignedIn() || deps.getAccountId() !== startAccountId))
      ) {
        deps.log?.("[desktop] aborting Uno 2.0 enable: account changed during eligibility check");
        return false;
      }
      if (!result.eligible) {
        deps.log?.("[desktop] refusing Uno 2.0 enable: account is not eligible");
        return false;
      }
      if (!forceAllowed && startAccountId) {
        deps.runtime.setEligibilityGrant(createUno2EligibilityGrant(startAccountId, nowFn()));
      }
      if (deps.runtime.isEnabled()) {
        return true;
      }

      await deps.stopBackendAndWaitForExit();
      if (
        startGeneration !== generation ||
        (!forceAllowed && (!deps.isSignedIn() || deps.getAccountId() !== startAccountId))
      ) {
        deps.log?.("[desktop] aborting Uno 2.0 enable after backend stop: account changed");
        deps.startBackend();
        await deps.waitForBackendReady().catch(() => undefined);
        deps.notifySwitchChanged(false);
        return false;
      }

      deps.runtime.setEnabled(true);
      deps.startBackend();
      try {
        await deps.waitForBackendReady();
      } catch (error) {
        deps.log?.("[desktop] server2 failed to become ready; rolling back to classic server", {
          error: error instanceof Error ? error.message : String(error),
        });
        deps.runtime.setEnabled(false);
        await deps.stopBackendAndWaitForExit();
        deps.startBackend();
        await deps.waitForBackendReady().catch(() => undefined);
        deps.notifySwitchChanged(false);
        deps.reloadMainWindow();
        return false;
      }

      if (
        startGeneration !== generation ||
        (!forceAllowed && (!deps.isSignedIn() || deps.getAccountId() !== startAccountId))
      ) {
        deps.log?.("[desktop] rolling back Uno 2.0 after boot: account changed mid-switch");
        deps.runtime.setEnabled(false);
        await deps.stopBackendAndWaitForExit();
        deps.startBackend();
        await deps.waitForBackendReady().catch(() => undefined);
        deps.notifySwitchChanged(false);
        deps.reloadMainWindow();
        return false;
      }

      deps.runtime.warmUpSummonIfEnabled();
      deps.notifySwitchChanged(true);
      deps.reloadMainWindow();
      return true;
    }

    if (!deps.runtime.isEnabled()) {
      return false;
    }
    // Tear down Uno 2.0 runtime (summon, hotkeys, 2.0 IPC) before stopping server2.
    deps.runtime.setEnabled(false);
    await deps.stopBackendAndWaitForExit();
    deps.startBackend();
    await deps.waitForBackendReady().catch((error) => {
      deps.log?.("[desktop] classic server readiness warning after disabling Uno 2.0", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    deps.notifySwitchChanged(false);
    deps.reloadMainWindow();
    return false;
  };

  const setEnabled = (nextEnabled: boolean): Promise<boolean> => {
    if (switchInFlight) {
      return switchInFlight.then(() => setEnabled(nextEnabled));
    }
    const job = performSwitch(nextEnabled).finally(() => {
      if (switchInFlight === job) {
        switchInFlight = null;
      }
    });
    switchInFlight = job;
    return job;
  };

  return {
    setEnabled,
    cancelPendingChecks,
    reconcileBeforeStartup: () => {
      const forceAllowed = deps.isForceAllowed();
      const signedIn = deps.isSignedIn();
      const accountId = signedIn ? deps.getAccountId() : null;
      const grant = deps.runtime.getEligibilityGrant();
      const grantValid = isUno2EligibilityGrantValid(grant, accountId, nowFn());

      if (!forceAllowed && grant !== null && !grantValid) {
        deps.runtime.clearEligibilityGrant();
      }

      if (!deps.runtime.isEnabled()) {
        return false;
      }
      if (!deps.hasUno2Server()) {
        deps.log?.("[desktop] resetting Uno 2.0 on startup: server2 bundle is missing");
        deps.runtime.setEnabled(false);
        return false;
      }
      if (forceAllowed) {
        return true;
      }
      if (!signedIn || !accountId) {
        deps.log?.("[desktop] resetting Uno 2.0 on startup: account is signed out");
        deps.runtime.clearEligibilityGrant();
        deps.runtime.setEnabled(false);
        return false;
      }
      if (!grantValid) {
        deps.log?.(
          "[desktop] resetting Uno 2.0 on startup: eligibility grant missing, expired, or for another account",
        );
        deps.runtime.clearEligibilityGrant();
        deps.runtime.setEnabled(false);
        return false;
      }
      return true;
    },
    verifyAfterStartup: async () => {
      if (!deps.runtime.isEnabled() || deps.isForceAllowed()) {
        return;
      }
      const startGeneration = generation;
      const startAccountId = deps.getAccountId();
      if (!deps.isSignedIn() || !startAccountId) {
        deps.runtime.clearEligibilityGrant();
        await setEnabled(false);
        return;
      }
      if (!deps.runtime.hasValidEligibilityGrant(startAccountId, nowFn())) {
        deps.runtime.clearEligibilityGrant();
        await setEnabled(false);
        return;
      }
      const result = await deps.eligibility.checkDetailed({ bypassCache: true });
      if (startGeneration !== generation || result.stale === true) {
        return;
      }
      if (result.eligible) {
        deps.runtime.setEligibilityGrant(createUno2EligibilityGrant(startAccountId, nowFn()));
        return;
      }
      if (result.explicitDenial || !result.transient) {
        deps.log?.("[desktop] resetting Uno 2.0 after startup: account is not eligible");
        deps.runtime.clearEligibilityGrant();
        await setEnabled(false);
      }
    },
    handleAccountChanged: async (input) => {
      cancelPendingChecks();
      if (!input.signedIn || input.accountChanged) {
        deps.runtime.clearEligibilityGrant();
        if (deps.runtime.isEnabled()) {
          deps.log?.("[desktop] resetting Uno 2.0 after account change/sign-out", input);
          await setEnabled(false);
        } else {
          deps.notifySwitchChanged(false);
        }
        return;
      }
      if (!deps.runtime.isEnabled() || deps.isForceAllowed()) {
        return;
      }
      const startGeneration = generation;
      const startAccountId = deps.getAccountId();
      const result = await deps.eligibility.checkDetailed({ bypassCache: true });
      if (startGeneration !== generation || result.stale === true) {
        return;
      }
      if (result.eligible && startAccountId) {
        deps.runtime.setEligibilityGrant(createUno2EligibilityGrant(startAccountId, nowFn()));
        return;
      }
      if (result.explicitDenial || !result.transient) {
        deps.log?.("[desktop] resetting Uno 2.0: signed-in account is not eligible");
        deps.runtime.clearEligibilityGrant();
        await setEnabled(false);
      }
    },
  };
}
