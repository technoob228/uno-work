for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code !== "EPIPE") throw err;
  });
}

import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
} from "electron";
import type { MenuItemConstructorOptions, OpenDialogOptions } from "electron";
import type {
  ClientSettings,
  DesktopTheme,
  DesktopAppBranding,
  DesktopServerExposureMode,
  DesktopServerExposureState,
  DesktopSummonState,
  DesktopUpdateChannel,
  PersistedSavedEnvironmentRecord,
  DesktopUpdateActionResult,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
  BrowserClearDataInput,
} from "@t3tools/contracts";
import { autoUpdater } from "electron-updater";

import type { ContextMenuItem } from "@t3tools/contracts";
import { RotatingFileSink } from "@t3tools/shared/logging";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";
import { SUPPORT_EMAIL } from "@t3tools/shared/supportDraft";
import { parsePersistedServerObservabilitySettings } from "@t3tools/shared/serverSettings";
import { isUno2ForceAllowedByEnv } from "@t3tools/shared/uno2Eligibility";
import type { RemoteT3RunnerOptions } from "@t3tools/ssh/tunnel";
import { sendUno2Bootstrap, recoverUno2ServerExit, recoverUno2Startup } from "./uno2Bootstrap.ts";
import { noteDesktopRestart } from "./restartIntent.ts";
import {
  createModeRestart,
  createUno2ServerRecovery,
  restartPort,
  stopDesktopChild,
  resolveModeRestartPort,
  UNO2_FALLBACK_ARG,
  UNO2_SERVER_RESTART_LIMIT,
} from "./uno2Restart.ts";
import {
  type DesktopSettings,
  DEFAULT_DESKTOP_SETTINGS,
  readDesktopSettings,
  setDesktopServerExposurePreference,
  setDesktopTailscaleServePreference,
  setDesktopUpdateChannelPreference,
  writeDesktopSettings,
} from "./desktopSettings.ts";
import {
  readClientSettings,
  readSavedEnvironmentRegistry,
  readSavedEnvironmentSecret,
  removeSavedEnvironmentSecret,
  writeClientSettings,
  writeSavedEnvironmentRegistry,
  writeSavedEnvironmentSecret,
} from "./clientPersistence.ts";
import {
  deleteBrowserCredential,
  listBrowserCredentials,
  revealBrowserCredentialPassword,
  saveBrowserCredential,
} from "./browserCredentials.ts";
import { isBackendReadinessAborted, waitForHttpReady } from "./backendReadiness.ts";
import { showDesktopConfirmDialog } from "./confirmDialog.ts";
import {
  activateUiChoice,
  checkForUiUpdate,
  consumeUiSafeModeRequest,
  fallBackToBuiltinUi,
  prepareUiForLaunch,
  requestUiSafeModeOnNextLaunch,
  UI_FIRST_MOUNT_TIMEOUT_MS,
  UI_MOUNT_TIMEOUT_MS,
  UI_MOUNTED_PROBE,
  UI_UPDATE_INTERVAL_MS,
  UI_UPDATED_EVENT_SCRIPT,
  uiOtaEnabled,
  uiOtaRoot,
} from "./uiOta/desktop.ts";
import {
  markUiVersionBad,
  pageIsFromUiDir,
  readUiOtaState,
  recordUiLoad,
  writeUiOtaState,
  type UiRootChoice,
} from "./uiOta/cache.ts";
import {
  resolveDesktopCoreAdvertisedEndpoints,
  resolveDesktopServerExposure,
} from "./serverExposure.ts";
import { DesktopSshEnvironmentBridge, resolveRemoteT3CliPackageSpec } from "./sshEnvironment.ts";
import { createStageLocalSecretCodec } from "./stageLocalVault.ts";
import { syncShellEnvironment } from "./syncShellEnvironment.ts";
import { waitForBackendStartupReady } from "./backendStartupReadiness.ts";
import {
  fetchLatestUnoCodeReleaseVersion,
  getDefaultBinaryPath as getUnoCodeBinaryPath,
  getDefaultInstallDir as getUnoCodeInstallDir,
  installUnoCode,
  needsInstallOrUpgrade,
  readUnoCodeVersion,
  UnoCodeInstallError,
  type InstallProgressEvent,
  type UnoCodeInstallErrorCode,
} from "./unoCodeInstaller.ts";
import { getAutoUpdateDisabledReason, shouldBroadcastDownloadProgress } from "./updateState.ts";
import { doesVersionMatchDesktopUpdateChannel } from "./updateChannels.ts";
import { ServerListeningDetector } from "./serverListeningDetector.ts";
import {
  createInitialDesktopUpdateState,
  reduceDesktopUpdateStateOnCheckFailure,
  reduceDesktopUpdateStateOnCheckStart,
  reduceDesktopUpdateStateOnDownloadComplete,
  reduceDesktopUpdateStateOnDownloadFailure,
  reduceDesktopUpdateStateOnDownloadProgress,
  reduceDesktopUpdateStateOnDownloadStart,
  reduceDesktopUpdateStateOnInstallFailure,
  reduceDesktopUpdateStateOnNoUpdate,
  reduceDesktopUpdateStateOnUpdateAvailable,
} from "./updateMachine.ts";
import { isArm64HostRunningIntelBuild, resolveDesktopRuntimeInfo } from "./runtimeArch.ts";
import { resolveDesktopAppBranding } from "./appBranding.ts";
import { createPageToolsMain, isPageToolsPartition } from "./pageTools/pageToolsMain.ts";
import { createBrowserProxy, type BrowserProxy } from "./browserProxy.ts";
import {
  DESKTOP_FLAVOR_ENV,
  isAutoUpdateAllowedForFlavor,
  resolveDesktopFlavor,
  resolveDesktopIdentity,
  resolveFlavorBackendEnv,
  resolveUserDataPath as resolveFlavorUserDataPath,
} from "./desktopFlavor.ts";
import { UNO_CONSOLE_URL, UnoAccountService } from "./unoAccount.ts";
import { handleDriveShareFileIpc, nodeInspectFile, nodeUploadFile } from "./driveShareFile.ts";
import {
  type ConnectHelperDeps,
  installConnectHelper,
  readConnectHelperState,
} from "./connectHelperInstaller.ts";
import { defaultSkillsFolder, readLocalSkillsFolder } from "./localSkillsFolder.ts";
import {
  decideMainWindowNavigation,
  isAllowedWebviewUrl,
  isBuiltinPdfViewerFrameUrl,
  isGuestPermissionAllowedByDefault,
  isTrustedAppUrl,
  resolveTrustedOrigins,
  toHttpUrl,
} from "./navigationGuard.ts";
import {
  createUserActivationTracker,
  decideGuestWindowOpen,
  popupWindowOptions,
  withoutFedCm,
} from "./browserPopups.ts";
import { resolveTailscaleAdvertisedEndpoints } from "./tailscaleEndpointProvider.ts";
import {
  normalizeSummonShortcutsConfig,
  readSummonShortcutsConfig,
  writeSummonShortcutsConfig,
} from "./summonShortcuts.ts";
import { readRegisteredProjectRoots } from "./summonProjectRoot.ts";
import {
  createSummonController,
  SUMMON_APP_COMMAND_RESULT_CHANNEL,
  type SummonController,
} from "./summonWindow.ts";
import {
  flushWindowsBeforeQuit,
  isLiveFlushableWindow,
  QUIT_DRAFT_FLUSH_TIMEOUT_MS,
} from "./quitDraftFlush.ts";
import { UNO2_RUNTIME_IPC_HANDLE_CHANNELS, UNO2_RUNTIME_IPC_ON_CHANNELS } from "./uno2Channels.ts";
import {
  createUno2Switch,
  isMainWindowTopFrameSender,
  resolveDesktopBackendEntry,
  resolveDesktopMainWindowUrl,
  resolveDesktopStaticDirs,
  resolveDesktopSummonBaseUrl,
  resolveUno2DisplayNameOverride,
  selectDesktopStaticRoot,
  UNO2_COLD_START_TIMEOUT_MS,
  UNO2_KEPT_STOPPING_REASON,
} from "./uno2Switch.ts";
import {
  HANDS_CHECK_CHANNEL,
  HANDS_GET_STATE_CHANNEL,
  HANDS_OPEN_CLASSIC_CHANNEL,
  HANDS_RETRY_CHANNEL,
  HANDS_STATE_CHANNEL,
  UNO2_ACK_FIRST_ENABLE_CHANNEL,
  UNO2_GET_ELIGIBILITY_CHANNEL,
  UNO2_GET_STATE_CHANNEL,
  UNO2_RESTART_CHANNEL,
  UNO2_SET_ENABLED_CHANNEL,
  WINDOW_FIRST_PAGE_ARG,
} from "./uno2Channels.ts";
import { DEFAULT_DESKTOP_BACKEND_PORT, resolveDesktopBackendPort } from "./backendPort.ts";
import { carryWindowStorage, UNSENT_MESSAGES_KEYS } from "./windowFirst/carryStorage.ts";
import { HANDS_REASON } from "./windowFirst/hands.ts";
import { openWindowFirst, type WindowFirst } from "./windowFirst/index.ts";
import { withStoragePlaces } from "./windowFirst/storagePlaces.ts";

syncShellEnvironment();

function handleStdIoError(error: NodeJS.ErrnoException): void {
  if (error.code === "EPIPE") {
    return;
  }
  throw error;
}

function installStdIoBrokenPipeGuards(): void {
  process.stdout.on("error", handleStdIoError);
  process.stderr.on("error", handleStdIoError);
}

installStdIoBrokenPipeGuards();

const RENDERER_RECOVERY_RELOAD_DELAY_MS = 500;
const RENDERER_RECOVERY_MAX_ATTEMPTS = 3;
const RENDERER_RECOVERY_WINDOW_MS = 60_000;
const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
const READ_SKILLS_FOLDER_CHANNEL = "desktop:read-skills-folder";
const CONFIRM_CHANNEL = "desktop:confirm";
const SET_THEME_CHANNEL = "desktop:set-theme";
const SET_BADGE_COUNT_CHANNEL = "desktop:set-badge-count";
const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
const FOCUS_WINDOW_CHANNEL = "desktop:focus-window";
const MENU_ACTION_CHANNEL = "desktop:menu-action";
const WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:window-fullscreen-state";
const WINDOW_FULLSCREEN_GET_STATE_CHANNEL = "desktop:window-fullscreen-get-state";
const UPDATE_STATE_CHANNEL = "desktop:update-state";
const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
const UPDATE_SET_CHANNEL_CHANNEL = "desktop:update-set-channel";
const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
const UPDATE_CHECK_CHANNEL = "desktop:update-check";
const UNO_CODE_STATE_CHANNEL = "desktop:uno-code-state";
const UNO_CODE_GET_STATE_CHANNEL = "desktop:uno-code-get-state";
const UNO_CODE_RETRY_INSTALL_CHANNEL = "desktop:uno-code-retry-install";
const GET_APP_BRANDING_CHANNEL = "desktop:get-app-branding";
const GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL = "desktop:get-local-environment-bootstrap";
const GET_CLIENT_SETTINGS_CHANNEL = "desktop:get-client-settings";
const SET_CLIENT_SETTINGS_CHANNEL = "desktop:set-client-settings";
const GET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL = "desktop:get-saved-environment-registry";
const SET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL = "desktop:set-saved-environment-registry";
const GET_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:get-saved-environment-secret";
const SET_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:set-saved-environment-secret";
const REMOVE_SAVED_ENVIRONMENT_SECRET_CHANNEL = "desktop:remove-saved-environment-secret";
const GET_SERVER_EXPOSURE_STATE_CHANNEL = "desktop:get-server-exposure-state";
const SET_SERVER_EXPOSURE_MODE_CHANNEL = "desktop:set-server-exposure-mode";
const SET_TAILSCALE_SERVE_ENABLED_CHANNEL = "desktop:set-tailscale-serve-enabled";
const GET_ADVERTISED_ENDPOINTS_CHANNEL = "desktop:get-advertised-endpoints";
const BROWSER_CREDENTIALS_LIST_CHANNEL = "desktop:browser-credentials-list";
const BROWSER_CREDENTIALS_SAVE_CHANNEL = "desktop:browser-credentials-save";
const BROWSER_CREDENTIALS_DELETE_CHANNEL = "desktop:browser-credentials-delete";
const BROWSER_CREDENTIALS_REVEAL_CHANNEL = "desktop:browser-credentials-reveal";
const BROWSER_CLEAR_DATA_CHANNEL = "desktop:browser-clear-data";
const BROWSER_OPEN_URL_CHANNEL = "desktop:browser-open-url";
const PROMPT_LINK_CHANNEL = "desktop:prompt-link";
const PROMPT_LINK_TAKE_CHANNEL = "desktop:prompt-link-take";
const UNO_ACCOUNT_STATUS_CHANNEL = "desktop:uno-account-status";
const UNO_ACCOUNT_SIGN_IN_CHANNEL = "desktop:uno-account-sign-in";
const UNO_ACCOUNT_SIGN_OUT_CHANNEL = "desktop:uno-account-sign-out";
const UNO_ACCOUNT_REQUEST_CHANNEL = "desktop:uno-account-request";
const UNO_ACCOUNT_STREAM_START_CHANNEL = "desktop:uno-account-stream-start";
const UNO_ACCOUNT_STREAM_EVENT_CHANNEL = "desktop:uno-account-stream-event";
const UNO_DRIVE_SHARE_FILE_CHANNEL = "desktop:uno-drive-share-file";
const CONNECT_HELPER_STATE_CHANNEL = "desktop:connect-helper-state";
const CONNECT_HELPER_INSTALL_CHANNEL = "desktop:connect-helper-install";
const SUMMON_GET_STATE_CHANNEL = "desktop:summon-get-state";
const SUMMON_SET_SHORTCUTS_CHANNEL = "desktop:summon-set-shortcuts";
const SUMMON_OPEN_CHANNEL = "desktop:summon-open";
const SUMMON_HIDE_CHANNEL = "desktop:summon-hide";
const SUMMON_RESIZE_CHANNEL = "desktop:summon-resize";
const SUMMON_SET_PINNED_CHANNEL = "desktop:summon-set-pinned";
const SUMMON_SET_LISTENING_CHANNEL = "desktop:summon-set-listening";
const SUMMON_OPEN_IN_MAIN_CHANNEL = "desktop:summon-open-in-main";
const SUMMON_SHOW_VISUAL_IN_MAIN_CHANNEL = "desktop:summon-show-visual-in-main";
const SUMMON_RUN_APP_COMMAND_CHANNEL = "desktop:summon-run-app-command";
const SUMMON_CLEAR_ANNOTATIONS_CHANNEL = "desktop:summon-clear-annotations";
const SUMMON_OPEN_SETTINGS_CHANNEL = "desktop:summon-open-settings";
const SUMMON_NOTIFY_BOT_UPDATED_CHANNEL = "desktop:summon-notify-bot-updated";
const SUMMON_CAPTURE_SCREEN_CHANNEL = "desktop:summon-capture-screen";
const SUMMON_OPEN_PERMISSION_SETTINGS_CHANNEL = "desktop:summon-open-permission-settings";
const SUMMON_GET_FRONTMOST_APP_CHANNEL = "desktop:summon-get-frontmost-app";
const SUMMON_SET_PROJECT_ROOT_CHANNEL = "desktop:summon-set-project-root";
const SUMMON_EXECUTE_COMPUTER_ACTION_CHANNEL = "desktop:summon-execute-computer-action";
const SUMMON_CANCEL_COMPUTER_ACTION_CHANNEL = "desktop:summon-cancel-computer-action";
const SUMMON_SPEAK_CHANNEL = "desktop:summon-speak";
const SUMMON_SPEAK_STREAM_START_CHANNEL = "desktop:summon-speak-stream-start";
const SUMMON_SPEAK_STREAM_DELTA_CHANNEL = "desktop:summon-speak-stream-delta";
const SUMMON_SPEAK_STREAM_FINISH_CHANNEL = "desktop:summon-speak-stream-finish";
const SUMMON_STOP_SPEAKING_CHANNEL = "desktop:summon-stop-speaking";
const SUMMON_LOG_TELEMETRY_CHANNEL = "desktop:summon-log-telemetry";
const SUMMON_REPORT_READY_METRIC_CHANNEL = "desktop:summon-report-ready-metric";
const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
// "Uno Work Stage" (16.10) next to the release app: its own data home,
// Chromium profile and ids (desktopFlavor.ts). Read before anything touches
// a path. Packaged: the app's own package.json; dev: the repo root's.
const DESKTOP_FLAVOR = resolveDesktopFlavor({
  isPackaged: app.isPackaged,
  envValue: process.env[DESKTOP_FLAVOR_ENV],
  packageJsonRaw: (() => {
    try {
      return FS.readFileSync(
        Path.join(
          app.isPackaged ? app.getAppPath() : Path.resolve(__dirname, "../../.."),
          "package.json",
        ),
        "utf8",
      );
    } catch {
      return null;
    }
  })(),
});
const DESKTOP_IDENTITY = resolveDesktopIdentity({
  flavor: DESKTOP_FLAVOR,
  isDevelopment,
  homeDir: OS.homedir(),
  t3codeHome: process.env.T3CODE_HOME,
});
const BASE_DIR = DESKTOP_IDENTITY.baseDir;
const STATE_DIR = Path.join(BASE_DIR, "userdata");
const BACKEND_STATE_DB_PATH = Path.join(
  BASE_DIR,
  isDevelopment ? "dev" : "userdata",
  "state.sqlite",
);
const DESKTOP_SETTINGS_PATH = Path.join(STATE_DIR, "desktop-settings.json");
// Interface over the air (src/uiOta). The 2.0 daemon serves <ui-ota>/current;
// the shell points it at a verified cached UI or the built-in one, checks for
// a newer signed version at content-ready and every 10 minutes, and watches
// that an unproven version mounts (two failed loads → back to built-in).
const UI_OTA_ROOT = uiOtaRoot(STATE_DIR);
const uiSafeMode = consumeUiSafeModeRequest(UI_OTA_ROOT, process.argv);
let uiChoice: UiRootChoice | null = null;
let uiPending: UiRootChoice | null = null;
let uiBuiltinDir: string | null = null;
let uiUpdateTimer: ReturnType<typeof setInterval> | undefined;
let uiIdleTimer: ReturnType<typeof setInterval> | undefined;
let uiUpdateInFlight = false;
let uiMountGeneration = 0;
let uiLoadsSinceLaunch = 0;
const uiRecentlyFailed = new Map<string, number>();
const UI_IDLE_RELOAD_SECONDS = 180;
const uiLog = (message: string, details?: Record<string, unknown>) =>
  console.info(message, details ?? {});

function uiRuntimeEnv() {
  // The 2.0 daemon ships inside this app, so its version is the app's.
  return { shellVersion: app.getVersion(), serverVersion: app.getVersion() };
}

/** Called right before the 2.0 daemon starts: the dir it serves the UI from. */
function chooseUiForBackend(): string | undefined {
  uiChoice = null;
  uiPending = null;
  uiLoadsSinceLaunch = 0;
  if (!uiOtaEnabled({ isPackaged: app.isPackaged })) return undefined;
  uiBuiltinDir = resolveDesktopStaticDirs(resolveAppRoot()).uno2;
  if (!uiBuiltinDir) return undefined;
  const prepared = prepareUiForLaunch({
    root: UI_OTA_ROOT,
    builtinDir: uiBuiltinDir,
    env: uiRuntimeEnv(),
    safeMode: uiSafeMode,
    log: uiLog,
  });
  if (!prepared) return undefined;
  uiChoice = prepared.choice;
  return prepared.staticDir;
}

function runUiUpdateCheck(): void {
  const current = uiPending ?? uiChoice;
  const request = unoAccount?.uiManifestRequest();
  if (!current || uiSafeMode || !request || uiUpdateInFlight) return;
  uiUpdateInFlight = true;
  void checkForUiUpdate({
    root: UI_OTA_ROOT,
    current,
    env: uiRuntimeEnv(),
    manifestUrl: request.url,
    authToken: request.token,
    blobUrl: (sha256) => unoAccount.uiBlobUrl(sha256),
    fetch: (url, init) => net.fetch(url, init),
    log: uiLog,
    recentlyFailed: uiRecentlyFailed,
  })
    .then((next) => {
      if (!next) return;
      uiPending = next;
      const win = getNonSummonWindow();
      if (win && !win.isDestroyed()) {
        void win.webContents.executeJavaScript(UI_UPDATED_EVENT_SCRIPT, true).catch(() => {});
      }
    })
    .finally(() => {
      uiUpdateInFlight = false;
    });
}

/**
 * A main-window document load is starting: a downloaded version waiting for
 * a reload goes live now (never under an open page, whose old chunks would 404).
 */
function onUiMainFrameNavigation(): void {
  if (!uiPending) return;
  const next = uiPending;
  uiPending = null;
  try {
    activateUiChoice(UI_OTA_ROOT, next);
    uiChoice = next;
    uiLoadsSinceLaunch = 0;
    uiLog("[ui-ota] switched to the new interface", { serial: next.serial });
  } catch (error) {
    console.warn("[ui-ota] switch failed, staying on the current interface", {
      error: String(error),
    });
  }
}

/** After a load of the main window: did the real app shell mount? One check per window. */
function watchUiMount(window: BrowserWindow): void {
  const choice = uiChoice;
  if (!choice || choice.source !== "cache") return;
  const generation = ++uiMountGeneration;
  const timeoutMs = uiLoadsSinceLaunch === 0 ? UI_FIRST_MOUNT_TIMEOUT_MS : UI_MOUNT_TIMEOUT_MS;
  uiLoadsSinceLaunch += 1;
  let startedAt = performance.now();
  const alive = () =>
    !window.isDestroyed() && generation === uiMountGeneration && uiChoice?.serial === choice.serial;
  const poll = () => {
    if (!alive()) return;
    void window.webContents
      .executeJavaScript(UI_MOUNTED_PROBE, true)
      .catch(() => null)
      .then((entrySrc: unknown) => {
        if (!alive()) return;
        if (typeof entrySrc === "string") {
          if (pageIsFromUiDir(choice.dir, entrySrc)) {
            recordUiLoad(UI_OTA_ROOT, choice.serial, true);
          } else {
            // Another build answered (daemon fallback): proves nothing.
            console.warn("[ui-ota] the page is not from the chosen interface", {
              serial: choice.serial,
              entrySrc,
            });
          }
          return;
        }
        // The page says "mounted" only with the server there: a slow server is not a bad interface.
        if (windowFirst && windowFirst.hands.state().status !== "ready") {
          startedAt = performance.now();
        }
        if (performance.now() - startedAt < timeoutMs) {
          setTimeout(poll, 500);
          return;
        }
        const verdict = recordUiLoad(UI_OTA_ROOT, choice.serial, false);
        console.warn("[ui-ota] interface did not mount in time", {
          serial: choice.serial,
          verdict,
        });
        if (verdict === "bad" && uiBuiltinDir) {
          uiPending = null;
          uiChoice = fallBackToBuiltinUi(UI_OTA_ROOT, uiBuiltinDir, uiLog);
        }
        if (verdict === "bad" || verdict === "retry") window.webContents.reload();
      });
  };
  setTimeout(poll, 500);
}

function onUiContentReady(): void {
  if (!uiChoice || uiSafeMode || uiUpdateTimer) return;
  // Laptop sleep is not a failed load: drop any running mount check.
  powerMonitor.on("suspend", () => {
    uiMountGeneration += 1;
  });
  runUiUpdateCheck();
  uiUpdateTimer = setInterval(runUiUpdateCheck, UI_UPDATE_INTERVAL_MS);
  uiUpdateTimer.unref?.();
  // A new interface waits and nobody is at the computer: save drafts, reload.
  uiIdleTimer = setInterval(() => {
    if (!uiPending) return;
    const win = getNonSummonWindow();
    if (!win || win.isDestroyed() || win.isFocused()) return;
    if (powerMonitor.getSystemIdleTime() < UI_IDLE_RELOAD_SECONDS) return;
    void flushWindowsBeforeQuit({
      windows: [win],
      ipcMain,
      timeoutMs: QUIT_DRAFT_FLUSH_TIMEOUT_MS,
      isTrustedSender: (event) => isTrustedIpcSender(event as Electron.IpcMainEvent),
    })
      .catch(() => {})
      .then(() => {
        if (!win.isDestroyed() && uiPending) win.webContents.reload();
      });
  }, 60_000);
  uiIdleTimer.unref?.();
}

function restartInUiSafeMode(): void {
  requestUiSafeModeOnNextLaunch(UI_OTA_ROOT);
  app.relaunch();
  app.quit();
}

function withUiSafeModeFlag(url: string): string {
  if (!uiSafeMode || !url || !uiOtaEnabled({ isPackaged: app.isPackaged })) return url;
  try {
    const next = new URL(url);
    next.searchParams.set("uiSafe", "1");
    return next.toString();
  } catch {
    return url;
  }
}

function resolveMainWindowTargetUrl(): string {
  return withUiSafeModeFlag(resolveMainWindowTargetUrlBase());
}

function resolveMainWindowTargetUrlBase(): string {
  return resolveDesktopMainWindowUrl({
    isDevelopment,
    uno2Enabled: uno2Switch.running,
    firstEnablePending: uno2Switch.firstEnablePending(),
    backendHttpUrl,
    devServerUrl: isDevelopment ? resolveDesktopDevServerUrl() : undefined,
    devServerUrl2: process.env.VITE_DEV_SERVER_URL_2?.trim(),
  });
}

let uno2Switch: ReturnType<typeof createUno2Switch>;
let unoAccount: UnoAccountService;
let signingOut: Promise<unknown> | undefined;
let uno2Lifetime: AbortController | undefined;
let launchTimer: ReturnType<typeof setTimeout> | undefined;
let summon: SummonController | null = null;
function getSummonController(): SummonController | null {
  if (!uno2Lifetime || isQuitting) return null;
  return (summon ??= createSummonController({
    preloadPath: Path.join(__dirname, "preload.cjs"),
    getPageArguments: () => (windowFirst ? [WINDOW_FIRST_PAGE_ARG] : []),
    getAppBaseUrl: () =>
      resolveDesktopSummonBaseUrl({
        isDevelopment,
        backendHttpUrl,
        devServerUrl: isDevelopment ? resolveDesktopDevServerUrl() : undefined,
        devServerUrl2: process.env.VITE_DEV_SERVER_URL_2?.trim(),
      }),
    getMainWindow: () => getNonSummonWindow(),
    // Like the update state, "the Quick Bar was shown" goes to every app window.
    listMainWindows: () => BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()),
    revealMainWindow: (win) => revealWindow(win),
    openSettingsInMainWindow: (section) => {
      dispatchMenuAction(section === "keyboard" ? "open-settings:keyboard" : "open-settings");
    },
    getAppDisplayName: () => APP_DISPLAY_NAME,
    isQuitting: () => isQuitting || modeRestart.closing(),
    getInitialConfig: () => readSummonShortcutsConfig(SUMMON_SHORTCUTS_PATH),
    persistConfig: (next) => writeSummonShortcutsConfig(SUMMON_SHORTCUTS_PATH, next),
    appBaseDir: __dirname,
    isLocalBotsMode: () =>
      DESKTOP_FLAVOR === "stage" && Boolean(process.env.UNO_WORK_LOCAL_BOTS_URL?.trim()),
    disableGlobalHotkeys: isDevelopment && process.env.UNO_WORK_DEV_NO_GLOBAL_HOTKEYS === "1",
    listRegisteredProjectRoots: () => readRegisteredProjectRoots(BACKEND_STATE_DB_PATH),
    log: (message, details) => console.info(message, details ?? {}),
  }));
}

function disableUno2(): void {
  clearTimeout(launchTimer);
  launchTimer = undefined;
  const lifetime = uno2Lifetime;
  uno2Lifetime = undefined;
  lifetime?.abort();
  for (const channel of UNO2_RUNTIME_IPC_HANDLE_CHANNELS) ipcMain.removeHandler(channel);
  for (const channel of UNO2_RUNTIME_IPC_ON_CHANNELS) ipcMain.removeAllListeners(channel);
  applyUno2MediaPermissionHandlers(false);
  windowFirst?.hands.dispose();
  summon?.dispose();
  summon = null;
}

const modeRestart = createModeRestart();
function restartForMode(safe: boolean, fallback = false): void {
  if (isQuitting || !modeRestart.request(process.argv.slice(1), backendPort, safe, fallback))
    return;
  app.quit();
}

function cancelModeRestart(): void {
  if (modeRestart.closing()) quitDraftFlushCompleted = false;
  modeRestart.cancel();
}

function finishCleanLaunch(): void {
  if (!uno2Lifetime) return;
  clearTimeout(launchTimer);
  launchTimer = undefined;
  uno2Switch.cleanExit();
}

function failUno2Launch(reason: string): void {
  if (isQuitting || !uno2Lifetime) return;
  if (rescueUno2LaunchFromCachedUi(reason)) return;
  recoverUno2Startup(reason, uno2Switch, disableUno2, restartForMode);
}

/**
 * The 2.0 server stopped on its own. Until 21.12 one exit at any time turned
 * 2.0 off for good and quietly reopened classic. Now: start it again (the
 * window reconnects); only when it keeps stopping, fall back — for this session
 * if 2.0 had been working (the choice stays on), as before if it never came up.
 */
let uno2ServerRecovery = createUno2ServerRecovery();
function handleUno2ServerExit(reason: string, child: ChildProcess.ChildProcess): void {
  if (isQuitting || !uno2Lifetime) return;
  const decision = uno2ServerRecovery.unexpectedExit(Date.now());
  if (decision.kind === "fallback") {
    writeDesktopLogHeader(`Uno Work 2.0 server kept stopping; giving up on 2.0 reason=${reason}`);
  }
  const hands = windowFirst?.hands;
  if (hands && decision.kind === "fallback") {
    // The window is open and says so; the person decides (try again, classic).
    hands.down(HANDS_REASON.keepsStopping);
    return;
  }
  recoverUno2ServerExit(reason, decision, uno2Switch.launchPending(), {
    restart: (delayMs, attempt) => {
      hands?.restarting(attempt, reason);
      writeDesktopLogHeader(
        `Uno Work 2.0 server stopped (${reason}); restart ${attempt}/${UNO2_SERVER_RESTART_LIMIT} in ${delayMs}ms`,
      );
      // The old process may still hold the port (its pipe failed, not the process).
      expectedBackendExitChildren.add(child);
      void stopDesktopChild(child).then(() => {
        if (isQuitting || !uno2Lifetime || backendProcess || restartTimer) return;
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (uno2Lifetime) startUno2Backend();
        }, delayMs);
      });
    },
    failLaunch: failUno2Launch,
    fallBackForSession: openClassicForSession,
  });
}

function openClassicForSession(): void {
  uno2Switch.fallBackForSession(UNO2_KEPT_STOPPING_REASON);
  disableUno2();
  restartForMode(false, true);
}

/**
 * "Window first" (src/windowFirst): the shell keeps the port, opens the window
 * at once and hands connections to the server when it is up. Null (the
 * default): the window waits for the server, as ever.
 */
let windowFirst: WindowFirst | null = null;
let carryingDrafts = false;

/** The browser keeps drafts per port: another port, and they would seem gone. */
async function carryDraftsToPort(port: number, mayStay: boolean): Promise<number> {
  carryingDrafts = true;
  try {
    return await withStoragePlaces(session.defaultSession, (places) =>
      carryWindowStorage({
        places,
        recordPath: Path.join(STATE_DIR, "window-storage.json"),
        port,
        usualPort: DEFAULT_DESKTOP_BACKEND_PORT,
        toSend: UNSENT_MESSAGES_KEYS,
        canUse: async (candidate) =>
          mayStay &&
          (await resolveDesktopBackendPort({
            host: DESKTOP_LOOPBACK_HOST,
            requiredHosts: DESKTOP_REQUIRED_PORT_PROBE_HOSTS,
            startPort: candidate,
            maxPort: candidate,
          }).then(
            () => true,
            () => false,
          )),
        log: uiLog,
      }),
    );
  } catch (error) {
    uiLog("[window-storage] not carried", { port, error: String(error) });
    return port;
  } finally {
    carryingDrafts = false;
  }
}

async function startWindowFirst(): Promise<void> {
  if (isDevelopment || !desktopSettings.windowFirst) return;
  const builtinDir = resolveDesktopStaticDirs(resolveAppRoot()).uno2;
  if (!builtinDir) return;
  windowFirst = await openWindowFirst({
    port: backendPort,
    host: backendBindHost,
    uiStaticDir: chooseUiForBackend(),
    bundleDir: () => uiChoice?.dir ?? builtinDir,
    stopHanging: (reason) => {
      writeDesktopLogHeader(`Uno Work 2.0 server hangs; stopping it reason=${reason}`);
      // Its exit is reported by sendUno2Bootstrap and handled as any other.
      if (backendProcess) void stopDesktopChild(backendProcess);
    },
    publish: (state) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(HANDS_STATE_CHANNEL, state);
      }
      const win = getNonSummonWindow();
      if (state.status === "ready") {
        if (win) confirmUno2Launch(win);
        return;
      }
      if (!uno2LaunchConfirmed) {
        clearTimeout(launchTimer);
        launchTimer = undefined;
      }
      if (state.status === "down" && win) void showHandsDownIfPageCannot(win);
    },
    log: uiLog,
  });
}

/** The page has its own screen for this; a dead interface has none. */
async function showHandsDownIfPageCannot(window: BrowserWindow): Promise<void> {
  const pageTells = await window.webContents
    .executeJavaScript(`document.documentElement.dataset.unoInterface === "1"`, true)
    .catch(() => false);
  const state = windowFirst?.hands.state();
  if (pageTells || state?.status !== "down" || window.isDestroyed() || isQuitting) return;
  const { response } = await dialog.showMessageBox(window, {
    type: "warning",
    message: "Uno Work could not start",
    detail: `${state.reason ?? ""} Your chats and files are safe.`.trim(),
    buttons: ["Try again", "Open classic"],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 0) await retryWindowFirstServer();
  else openClassicForSession();
}

async function retryWindowFirstServer(): Promise<void> {
  const hands = windowFirst?.hands;
  if (!hands || isQuitting || !uno2Lifetime || hands.state().status !== "down") return;
  uno2ServerRecovery = createUno2ServerRecovery();
  hands.retrying();
  // Still there but silent: end it first, two servers must not share one database.
  const last = backendProcess;
  const gone = await stopBackendAndWaitForExit();
  if (isQuitting || !uno2Lifetime) return;
  if (gone) {
    startUno2Backend();
    return;
  }
  // The next try has to wait for it too.
  backendProcess = last;
  hands.down(HANDS_REASON.stillClosing);
}

/** 2.0 is really there: the interface is up (and, with "window first", so is the server). */
let uno2LaunchConfirmed = false;
function confirmUno2Launch(window: BrowserWindow): void {
  if (uno2LaunchConfirmed || !uno2Lifetime) return;
  if (windowFirst) {
    if (windowFirst.hands.state().status !== "ready") return;
    // From here on it is the interface that is late, not the server.
    launchTimer ??= setTimeout(
      () => failUno2Launch(UNO2_TOO_SLOW_REASON),
      UNO2_COLD_START_TIMEOUT_MS,
    );
  }
  if (!launchTimer) return;
  const mounted = windowFirst
    ? `document.documentElement.dataset.unoMounted === "1"`
    : `Boolean(document.querySelector("#root")?.childElementCount &&
            (${isDevelopment} || document.querySelector('script[src*="/assets2/"]')))`;
  const over = () => {
    // Closed before it was up (macOS): nothing is late. The next window asks again.
    if (windowFirst && launchTimer && window.isDestroyed()) {
      clearTimeout(launchTimer);
      launchTimer = undefined;
    }
    return !launchTimer || window.isDestroyed() || isQuitting;
  };
  const checkContent = async () => {
    if (over()) return;
    const ready = await window.webContents.executeJavaScript(mounted).catch(() => false);
    if (over()) return;
    if (!ready) {
      setTimeout(() => void checkContent(), 200).unref();
      return;
    }
    uno2LaunchConfirmed = true;
    // The page has just noted which computer this is, for the next start. The
    // browser writes that down when it finds the time, a crash may come first.
    if (windowFirst) window.webContents.session.flushStorageData();
    uno2Switch.windowReady(() =>
      failUno2Launch("Could not finish saving Uno Work 2.0 startup state."),
    );
    clearTimeout(launchTimer);
    launchTimer = undefined;
    try {
      getSummonController()?.warmUp();
    } catch {
      failUno2Launch("The Uno Work 2.0 Quick Bar could not start.");
    }
  };
  void checkContent();
}

/** Classic opened because 2.0 kept stopping: say so, once, and offer 2.0 again. */
let uno2FallbackNoticeShown = false;
function showUno2FallbackNotice(window: BrowserWindow): void {
  if (uno2FallbackNoticeShown || !uno2Switch.fellBack) return;
  uno2FallbackNoticeShown = true;
  void dialog
    .showMessageBox(window, {
      type: "warning",
      message: "Uno Work 2.0 stopped, so the classic version is open",
      detail:
        "It stopped several times in a row and could not start again. Your chats and files are safe. Uno Work 2.0 is still on and opens the next time you start Uno Work.",
      buttons: ["Open Uno Work 2.0 again", "Keep classic for now"],
      defaultId: 1,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) restartForMode(false);
    })
    .catch(() => undefined);
}
// Shown from here, not from the classic window-open path, which must stay
// byte-identical to the release (uno2ReleaseParity.test.ts).
app.on("browser-window-created", (_event, window) => {
  if (!uno2Switch.fellBack || uno2FallbackNoticeShown) return;
  window.once("ready-to-show", () => {
    if (window === mainWindow) showUno2FallbackNotice(window);
  });
});

/**
 * 2.0 did not open although the daemon served a page of a downloaded
 * interface: blame the interface first, not 2.0. An unproven version is marked bad; either way
 * this launch goes back to the built-in UI and gets one more cold-start
 * window before the usual fallback to classic mode.
 */
let uiLaunchRescued = false;
const UNO2_TOO_SLOW_REASON = "Uno Work 2.0 took too long to open.";
function rescueUno2LaunchFromCachedUi(reason: string): boolean {
  const choice = uiChoice;
  if (
    reason !== UNO2_TOO_SLOW_REASON ||
    uiLaunchRescued ||
    !launchTimer ||
    !choice ||
    choice.source !== "cache" ||
    !uiBuiltinDir ||
    // No page came from the daemon yet: a slow daemon, not this interface.
    uiLoadsSinceLaunch === 0
  ) {
    return false;
  }
  uiLaunchRescued = true;
  try {
    const state = readUiOtaState(UI_OTA_ROOT);
    if (!(state.proven ?? []).includes(choice.serial)) {
      const { failStreak: _f, ...rest } = markUiVersionBad(state, choice.serial);
      writeUiOtaState(UI_OTA_ROOT, rest);
    }
    uiPending = null;
    uiMountGeneration += 1;
    uiChoice = fallBackToBuiltinUi(UI_OTA_ROOT, uiBuiltinDir, uiLog);
  } catch (error) {
    console.warn("[ui-ota] rescue failed", { error: String(error) });
    return false;
  }
  console.warn(
    "[ui-ota] 2.0 did not open on a downloaded interface; retrying on the built-in one",
    {
      serial: choice.serial,
      reason,
    },
  );
  clearTimeout(launchTimer);
  launchTimer = setTimeout(() => failUno2Launch(UNO2_TOO_SLOW_REASON), UNO2_COLD_START_TIMEOUT_MS);
  const win = getNonSummonWindow();
  if (win && !win.isDestroyed()) win.webContents.reload();
  return true;
}

const CLIENT_SETTINGS_PATH = Path.join(STATE_DIR, "client-settings.json");
const SAVED_ENVIRONMENT_REGISTRY_PATH = Path.join(STATE_DIR, "saved-environments.json");
const BROWSER_CREDENTIALS_PATH = Path.join(STATE_DIR, "browser-credentials.json");
const SUMMON_SHORTCUTS_PATH = Path.join(STATE_DIR, "summon-shortcuts.json");
// Encrypted with safeStorage (macOS Keychain), or 0600 local vault in stage no-keychain mode.
const UNO_ACCOUNT_PATH = Path.join(STATE_DIR, "uno-account.bin");
const USE_STAGE_LOCAL_VAULT =
  DESKTOP_FLAVOR === "stage" && process.env.UNO_WORK_STAGE_NO_KEYCHAIN === "1";
const stageLocalSecretCodec = USE_STAGE_LOCAL_VAULT
  ? createStageLocalSecretCodec(Path.join(STATE_DIR, "stage-vault.key"))
  : null;
if (USE_STAGE_LOCAL_VAULT) {
  app.commandLine.appendSwitch("use-mock-keychain");
}
const DESKTOP_SCHEME = "t3";
const ROOT_DIR = Path.resolve(__dirname, "../../..");
// Dev-only SSH launcher override. Set this to an absolute path on the SSH host
// for a built server entry, for example:
// "/Users/julius/Development/Work/codething-mvp/apps/server/dist/bin.mjs"
const DEV_REMOTE_T3_SERVER_ENTRY_PATH =
  process.env.T3CODE_DEV_REMOTE_T3_SERVER_ENTRY_PATH?.trim() ?? "";
const DEV_REMOTE_DEBUGGING_PORT_ENV = "UNO_WORK_ELECTRON_REMOTE_DEBUGGING_PORT";
const DEFAULT_DEV_REMOTE_DEBUGGING_PORT = 9223;
const desktopAppBranding: DesktopAppBranding = resolveDesktopAppBranding({
  isDevelopment,
  appVersion: app.getVersion(),
  flavor: DESKTOP_FLAVOR,
  displayNameOverride: resolveUno2DisplayNameOverride({
    isDevelopment,
    flavor: DESKTOP_FLAVOR,
    envTitle: process.env.UNO_WORK_WINDOW_TITLE,
  }),
});
const APP_DISPLAY_NAME = desktopAppBranding.displayName;
const APP_USER_MODEL_ID = DESKTOP_IDENTITY.appUserModelId;
const LINUX_DESKTOP_ENTRY_NAME = DESKTOP_IDENTITY.linuxDesktopEntryName;
const LINUX_WM_CLASS = DESKTOP_IDENTITY.linuxWmClass;
const COMMIT_HASH_PATTERN = /^[0-9a-f]{7,40}$/i;
const COMMIT_HASH_DISPLAY_LENGTH = 12;
const LOG_DIR = Path.join(STATE_DIR, "logs");
const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
const LOG_FILE_MAX_FILES = 10;
const APP_RUN_ID = Crypto.randomBytes(6).toString("hex");
const SERVER_SETTINGS_PATH = Path.join(STATE_DIR, "settings.json");
const AUTO_UPDATE_STARTUP_DELAY_MS = 15_000;
const AUTO_UPDATE_POLL_INTERVAL_MS = 4 * 60 * 60 * 1000;

function resolvePickFolderDefaultPath(rawOptions: unknown): string | undefined {
  if (typeof rawOptions !== "object" || rawOptions === null) {
    return undefined;
  }

  const { initialPath } = rawOptions as { initialPath?: unknown };
  if (typeof initialPath !== "string") {
    return undefined;
  }

  const trimmedPath = initialPath.trim();
  if (trimmedPath.length === 0) {
    return undefined;
  }

  if (trimmedPath === "~") {
    return OS.homedir();
  }

  if (trimmedPath.startsWith("~/") || trimmedPath.startsWith("~\\")) {
    return Path.join(OS.homedir(), trimmedPath.slice(2));
  }

  return Path.resolve(trimmedPath);
}
const DESKTOP_LOOPBACK_HOST = "127.0.0.1";
const DESKTOP_REQUIRED_PORT_PROBE_HOSTS = ["0.0.0.0", "::"] as const;
const TITLEBAR_HEIGHT = 40;
const TITLEBAR_COLOR = "#01000000"; // #00000000 does not work correctly on Linux
const TITLEBAR_LIGHT_SYMBOL_COLOR = "#1f2937";
const TITLEBAR_DARK_SYMBOL_COLOR = "#f8fafc";

function normalizeContextMenuItems(source: readonly ContextMenuItem[]): ContextMenuItem[] {
  const normalizedItems: ContextMenuItem[] = [];

  for (const sourceItem of source) {
    if (typeof sourceItem.id !== "string" || typeof sourceItem.label !== "string") {
      continue;
    }

    const normalizedItem: ContextMenuItem = {
      id: sourceItem.id,
      label: sourceItem.label,
      destructive: sourceItem.destructive === true,
      disabled: sourceItem.disabled === true,
    };

    if (sourceItem.children) {
      const normalizedChildren = normalizeContextMenuItems(sourceItem.children);
      if (normalizedChildren.length === 0) {
        continue;
      }
      normalizedItem.children = normalizedChildren;
    }

    normalizedItems.push(normalizedItem);
  }

  return normalizedItems;
}

type WindowTitleBarOptions = Pick<
  BrowserWindowConstructorOptions,
  "titleBarOverlay" | "titleBarStyle" | "trafficLightPosition"
>;

type DesktopUpdateErrorContext = DesktopUpdateState["errorContext"];
type LinuxDesktopNamedApp = Electron.App & {
  setDesktopName?: (desktopName: string) => void;
};

let mainWindow: BrowserWindow | null = null;
let backendProcess: ChildProcess.ChildProcess | null = null;
let backendPort = 0;
let backendBindHost = DESKTOP_LOOPBACK_HOST;
let backendBootstrapToken = "";
let backendHttpUrl = "";
let backendWsUrl = "";
let backendEndpointUrl: string | null = null;
let backendAdvertisedHost: string | null = null;
let backendReadinessAbortController: AbortController | null = null;
let backendInitialWindowOpenInFlight: Promise<void> | null = null;
let backendListeningDetector: ServerListeningDetector | null = null;
let restartAttempt = 0;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let isQuitting = false;
let quitDraftFlushCompleted = false;
let quitDraftFlushInFlight: Promise<void> | null = null;
let desktopProtocolRegistered = false;
let aboutCommitHashCache: string | null | undefined;
let desktopLogSink: RotatingFileSink | null = null;
let backendLogSink: RotatingFileSink | null = null;
let restoreStdIoCapture: (() => void) | null = null;
let backendObservabilitySettings = readPersistedBackendObservabilitySettings();
let desktopSettings = readDesktopSettings(DESKTOP_SETTINGS_PATH, app.getVersion());
let desktopServerExposureMode: DesktopServerExposureMode = desktopSettings.serverExposureMode;

let destructiveMenuIconCache: Electron.NativeImage | null | undefined;
const expectedBackendExitChildren = new WeakSet<ChildProcess.ChildProcess>();
const desktopRuntimeInfo = resolveDesktopRuntimeInfo({
  platform: process.platform,
  processArch: process.arch,
  runningUnderArm64Translation: app.runningUnderARM64Translation === true,
});
const initialUpdateState = (): DesktopUpdateState =>
  createInitialDesktopUpdateState(
    app.getVersion(),
    desktopRuntimeInfo,
    desktopSettings.updateChannel,
  );

function logTimestamp(): string {
  return new Date().toISOString();
}

function logScope(scope: string): string {
  return `${scope} run=${APP_RUN_ID}`;
}

function sanitizeLogValue(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function readPersistedBackendObservabilitySettings(): {
  readonly otlpTracesUrl: string | undefined;
  readonly otlpMetricsUrl: string | undefined;
} {
  try {
    if (!FS.existsSync(SERVER_SETTINGS_PATH)) {
      return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
    }
    return parsePersistedServerObservabilitySettings(FS.readFileSync(SERVER_SETTINGS_PATH, "utf8"));
  } catch (error) {
    console.warn("[desktop] failed to read persisted backend observability settings", error);
    return { otlpTracesUrl: undefined, otlpMetricsUrl: undefined };
  }
}

function resolveConfiguredDesktopBackendPort(rawPort: string | undefined): number | undefined {
  if (!rawPort) {
    return undefined;
  }

  const parsedPort = Number.parseInt(rawPort, 10);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535) {
    return undefined;
  }

  return parsedPort;
}

function resolveDesktopDevServerUrl(): string {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
  if (!devServerUrl) {
    throw new Error("VITE_DEV_SERVER_URL is required in desktop development.");
  }

  return devServerUrl;
}

function resolveDevRemoteDebuggingPort(rawPort: string | undefined): number | null {
  const trimmedPort = rawPort?.trim();
  if (!trimmedPort) {
    return DEFAULT_DEV_REMOTE_DEBUGGING_PORT;
  }

  if (trimmedPort === "0" || trimmedPort === "false" || trimmedPort === "off") {
    return null;
  }

  const parsedPort = Number.parseInt(trimmedPort, 10);
  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65_535) {
    console.warn(
      `[desktop] ignoring invalid ${DEV_REMOTE_DEBUGGING_PORT_ENV}=${JSON.stringify(trimmedPort)}`,
    );
    return DEFAULT_DEV_REMOTE_DEBUGGING_PORT;
  }

  return parsedPort;
}

function configureDevRemoteDebugging(): void {
  if (!isDevelopment) return;

  const port = resolveDevRemoteDebuggingPort(process.env[DEV_REMOTE_DEBUGGING_PORT_ENV]);
  if (port === null) return;

  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  app.commandLine.appendSwitch("remote-debugging-port", String(port));
  console.info("[desktop] dev remote debugging enabled", {
    url: `http://127.0.0.1:${port}`,
    env: DEV_REMOTE_DEBUGGING_PORT_ENV,
  });
}

function backendChildEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (uno2Switch.running) env.UV_THREADPOOL_SIZE ??= "16";
  delete env.T3CODE_PORT;
  delete env.T3CODE_MODE;
  delete env.T3CODE_NO_BROWSER;
  delete env.T3CODE_HOST;
  delete env.T3CODE_DESKTOP_WS_URL;
  delete env.T3CODE_DESKTOP_LAN_ACCESS;
  delete env.T3CODE_DESKTOP_LAN_HOST;
  delete env.T3CODE_DESKTOP_HTTPS_ENDPOINTS;
  delete env.T3CODE_TAILSCALE_SERVE;
  delete env.T3CODE_TAILSCALE_SERVE_PORT;

  // Hand the backend a path to the bundled MCP bridges shipped with the
  // Electron app. UnoDriver inlines these into OPENCODE_CONFIG_CONTENT so
  // uno-code can spawn them as stdio MCP servers when the user is signed
  // in. process.execPath inside Electron points at the Electron binary;
  // when paired with ELECTRON_RUN_AS_NODE=1 (set in UnoDriver) it acts as
  // a Node interpreter for the bundled `.mjs` script.
  const unoSearchScript = resolveResourcePath(Path.join("mcp", "uno-search.mjs"));
  if (unoSearchScript) {
    env.UNO_MCP_SEARCH_SCRIPT = unoSearchScript;
    env.UNO_MCP_NODE_BIN = process.execPath;
  }

  // Uno Work Stage: its daemon keeps to its own apps / assistants / harness
  // folders (not the person's ~/.uno/apps, ~/UnoWork/Assistants, ~/.unowork)
  // and says it is on the stage channel. The release app adds nothing.
  Object.assign(env, resolveFlavorBackendEnv({ flavor: DESKTOP_FLAVOR, baseDir: BASE_DIR, env }));

  return env;
}

function getDesktopServerExposureState(): DesktopServerExposureState {
  return {
    mode: desktopServerExposureMode,
    endpointUrl: backendEndpointUrl,
    advertisedHost: backendAdvertisedHost,
    tailscaleServeEnabled: desktopSettings.tailscaleServeEnabled,
    tailscaleServePort: desktopSettings.tailscaleServePort,
  };
}

async function getDesktopAdvertisedEndpoints() {
  const exposure = resolveDesktopServerExposure({
    mode: desktopServerExposureMode,
    port: backendPort,
    networkInterfaces: OS.networkInterfaces(),
    ...(backendAdvertisedHost ? { advertisedHostOverride: backendAdvertisedHost } : {}),
  });
  const coreEndpoints = resolveDesktopCoreAdvertisedEndpoints({
    port: backendPort,
    exposure,
    customHttpsEndpointUrls: resolveCustomHttpsEndpointUrls(),
  });
  const tailscaleEndpoints = await resolveTailscaleAdvertisedEndpoints({
    port: backendPort,
    serveEnabled: desktopSettings.tailscaleServeEnabled,
    servePort: desktopSettings.tailscaleServePort,
    networkInterfaces: OS.networkInterfaces(),
  });
  return [...coreEndpoints, ...tailscaleEndpoints];
}

function getDesktopSecretStorage() {
  if (stageLocalSecretCodec) {
    return stageLocalSecretCodec;
  }
  return {
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encryptString: (value: string) => safeStorage.encryptString(value),
    decryptString: (value: Buffer) => safeStorage.decryptString(value),
  } as const;
}

function resolveAdvertisedHostOverride(): string | undefined {
  const override = process.env.T3CODE_DESKTOP_LAN_HOST?.trim();
  return override && override.length > 0 ? override : undefined;
}

function resolveCustomHttpsEndpointUrls(): readonly string[] {
  return (process.env.T3CODE_DESKTOP_HTTPS_ENDPOINTS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

async function applyDesktopServerExposureMode(
  mode: DesktopServerExposureMode,
  options?: {
    readonly persist?: boolean;
    readonly rejectIfUnavailable?: boolean;
  },
): Promise<DesktopServerExposureState> {
  const advertisedHostOverride = resolveAdvertisedHostOverride();
  const requestedMode = mode;
  let exposure = resolveDesktopServerExposure({
    mode,
    port: backendPort,
    networkInterfaces: OS.networkInterfaces(),
    ...(advertisedHostOverride ? { advertisedHostOverride } : {}),
  });

  if (requestedMode === "network-accessible" && exposure.endpointUrl === null) {
    if (options?.rejectIfUnavailable) {
      throw new Error("No reachable network address is available for this desktop right now.");
    }
    exposure = resolveDesktopServerExposure({
      mode: "local-only",
      port: backendPort,
      networkInterfaces: OS.networkInterfaces(),
      ...(advertisedHostOverride ? { advertisedHostOverride } : {}),
    });
  }

  desktopServerExposureMode = exposure.mode;
  desktopSettings = setDesktopServerExposurePreference(desktopSettings, requestedMode);
  backendBindHost = exposure.bindHost;
  backendHttpUrl = exposure.localHttpUrl;
  backendWsUrl = exposure.localWsUrl;
  backendEndpointUrl = exposure.endpointUrl;
  backendAdvertisedHost = exposure.advertisedHost;

  if (options?.persist) {
    writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopSettings);
  }

  return getDesktopServerExposureState();
}

async function applyDesktopTailscaleServeEnabled(
  nextSettings: DesktopSettings,
): Promise<DesktopServerExposureState> {
  desktopSettings = nextSettings;
  writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopSettings);
  relaunchDesktopApp(
    desktopSettings.tailscaleServeEnabled ? "tailscale-serve-enabled" : "tailscale-serve-disabled",
  );
  return getDesktopServerExposureState();
}

function relaunchDesktopApp(reason: string): void {
  writeDesktopLogHeader(`desktop relaunch requested reason=${reason}`);
  setImmediate(() => {
    cancelModeRestart();
    finishCleanLaunch();
    isQuitting = true;
    clearUpdatePollTimer();
    cancelBackendReadinessWait();
    noteDesktopRestart(STATE_DIR);
    void stopBackendAndWaitForExit()
      .catch((error) => {
        writeDesktopLogHeader(
          `desktop relaunch backend shutdown warning message=${formatErrorMessage(error)}`,
        );
      })
      .then(() => desktopSshEnvironmentBridge.dispose().catch(() => undefined))
      .finally(() => {
        restoreStdIoCapture?.();
        if (isDevelopment) {
          app.exit(75);
          return;
        }
        app.relaunch({
          execPath: process.execPath,
          // A classic session after 2.0 kept stopping ends here: the next start is 2.0 again.
          args: process.argv.slice(1).filter((arg) => arg !== UNO2_FALLBACK_ARG),
        });
        app.exit(0);
      });
  });
}

function writeDesktopLogHeader(message: string): void {
  if (!desktopLogSink) return;
  desktopLogSink.write(`[${logTimestamp()}] [${logScope("desktop")}] ${message}\n`);
}

function writeBackendSessionBoundary(phase: "START" | "END", details: string): void {
  if (!backendLogSink) return;
  const normalizedDetails = sanitizeLogValue(details);
  backendLogSink.write(
    `[${logTimestamp()}] ---- APP SESSION ${phase} run=${APP_RUN_ID} ${normalizedDetails} ----\n`,
  );
}

function formatErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function getSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || rawUrl.length === 0) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return null;
  }

  // Fix Work's letter opens in the person's mail app, addressed to support only.
  if (parsedUrl.protocol === "mailto:" && parsedUrl.pathname === SUPPORT_EMAIL) {
    return parsedUrl.toString();
  }

  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    return null;
  }

  return parsedUrl.toString();
}

function getSafeTheme(rawTheme: unknown): DesktopTheme | null {
  if (rawTheme === "light" || rawTheme === "dark" || rawTheme === "system") {
    return rawTheme;
  }

  return null;
}

async function waitForBackendHttpReady(
  baseUrl: string,
  options?: Parameters<typeof waitForHttpReady>[1],
): Promise<void> {
  cancelBackendReadinessWait();
  const controller = new AbortController();
  backendReadinessAbortController = controller;

  try {
    await waitForHttpReady(baseUrl, {
      ...options,
      signal: controller.signal,
    });
  } finally {
    if (backendReadinessAbortController === controller) {
      backendReadinessAbortController = null;
    }
  }
}

function cancelBackendReadinessWait(): void {
  backendReadinessAbortController?.abort();
  backendReadinessAbortController = null;
}

async function waitForBackendWindowReady(baseUrl: string): Promise<"listening" | "http"> {
  return await waitForBackendStartupReady({
    listeningPromise: backendListeningDetector?.promise ?? null,
    waitForHttpReady: () =>
      waitForBackendHttpReady(baseUrl, {
        path: "/.well-known/t3/environment",
        timeoutMs: 60_000,
      }),
    cancelHttpWait: cancelBackendReadinessWait,
  });
}

function ensureInitialBackendWindowOpen(): void {
  const existingWindow = mainWindow ?? BrowserWindow.getAllWindows()[0] ?? null;
  if (existingWindow !== null || backendInitialWindowOpenInFlight !== null) {
    return;
  }

  const nextOpen = waitForBackendWindowReady(backendHttpUrl)
    .then((source) => {
      writeDesktopLogHeader(`bootstrap backend ready source=${source}`);
      if (mainWindow ?? BrowserWindow.getAllWindows()[0]) {
        return;
      }
      mainWindow = createWindow();
      writeDesktopLogHeader("bootstrap main window created");
    })
    .catch((error) => {
      if (isBackendReadinessAborted(error)) {
        return;
      }
      writeDesktopLogHeader(
        `bootstrap backend readiness warning message=${formatErrorMessage(error)}`,
      );
      console.warn("[desktop] backend readiness check timed out during packaged bootstrap", error);
    })
    .finally(() => {
      if (backendInitialWindowOpenInFlight === nextOpen) {
        backendInitialWindowOpenInFlight = null;
      }
    });

  backendInitialWindowOpenInFlight = nextOpen;
}

function getNonSummonWindow(): BrowserWindow | null {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const activeSummon = summon;
  return (
    BrowserWindow.getAllWindows().find(
      (win) => !win.isDestroyed() && !(activeSummon?.isSummonWindow(win) ?? false),
    ) ?? null
  );
}

function writeDesktopStreamChunk(
  streamName: "stdout" | "stderr",
  chunk: unknown,
  encoding: BufferEncoding | undefined,
): void {
  if (!desktopLogSink) return;
  const buffer = Buffer.isBuffer(chunk)
    ? chunk
    : Buffer.from(String(chunk), typeof chunk === "string" ? encoding : undefined);
  desktopLogSink.write(`[${logTimestamp()}] [${logScope(streamName)}] `);
  desktopLogSink.write(buffer);
  if (buffer.length === 0 || buffer[buffer.length - 1] !== 0x0a) {
    desktopLogSink.write("\n");
  }
}

function installStdIoCapture(): void {
  if (!app.isPackaged || desktopLogSink === null || restoreStdIoCapture !== null) {
    return;
  }

  const originalStdoutWrite = process.stdout.write.bind(process.stdout);
  const originalStderrWrite = process.stderr.write.bind(process.stderr);

  const patchWrite =
    (streamName: "stdout" | "stderr", originalWrite: typeof process.stdout.write) =>
    (
      chunk: string | Uint8Array,
      encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void),
      callback?: (error?: Error | null) => void,
    ): boolean => {
      const encoding = typeof encodingOrCallback === "string" ? encodingOrCallback : undefined;
      writeDesktopStreamChunk(streamName, chunk, encoding);
      if (typeof encodingOrCallback === "function") {
        return originalWrite(chunk, encodingOrCallback);
      }
      if (callback !== undefined) {
        return originalWrite(chunk, encoding, callback);
      }
      if (encoding !== undefined) {
        return originalWrite(chunk, encoding);
      }
      return originalWrite(chunk);
    };

  process.stdout.write = patchWrite("stdout", originalStdoutWrite);
  process.stderr.write = patchWrite("stderr", originalStderrWrite);

  restoreStdIoCapture = () => {
    process.stdout.write = originalStdoutWrite;
    process.stderr.write = originalStderrWrite;
    restoreStdIoCapture = null;
  };
}

function initializePackagedLogging(): void {
  if (!app.isPackaged) return;
  try {
    desktopLogSink = new RotatingFileSink({
      filePath: Path.join(LOG_DIR, "desktop-main.log"),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
    });
    backendLogSink = new RotatingFileSink({
      filePath: Path.join(LOG_DIR, "server-child.log"),
      maxBytes: LOG_FILE_MAX_BYTES,
      maxFiles: LOG_FILE_MAX_FILES,
    });
    installStdIoCapture();
    writeDesktopLogHeader(`runtime log capture enabled logDir=${LOG_DIR}`);
  } catch (error) {
    // Logging setup should never block app startup.
    console.error("[desktop] failed to initialize packaged logging", error);
  }
}

function captureBackendOutput(child: ChildProcess.ChildProcess): void {
  const attachStream = (stream: NodeJS.ReadableStream | null | undefined): void => {
    stream?.on("data", (chunk: unknown) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      backendLogSink?.write(buffer);
      backendListeningDetector?.push(buffer);
    });
  };

  attachStream(child.stdout);
  attachStream(child.stderr);
}

initializePackagedLogging();

if (process.platform === "linux") {
  app.commandLine.appendSwitch("class", LINUX_WM_CLASS);
}

function getDestructiveMenuIcon(): Electron.NativeImage | undefined {
  if (process.platform !== "darwin") return undefined;
  if (destructiveMenuIconCache !== undefined) {
    return destructiveMenuIconCache ?? undefined;
  }
  try {
    const icon = nativeImage.createFromNamedImage("trash").resize({
      width: 14,
      height: 14,
    });
    if (icon.isEmpty()) {
      destructiveMenuIconCache = null;
      return undefined;
    }
    icon.setTemplateImage(true);
    destructiveMenuIconCache = icon;
    return icon;
  } catch {
    destructiveMenuIconCache = null;
    return undefined;
  }
}
let updatePollTimer: ReturnType<typeof setInterval> | null = null;
let updateStartupTimer: ReturnType<typeof setTimeout> | null = null;
let updateCheckInFlight = false;
let updateDownloadInFlight = false;
let updateInstallInFlight = false;
let updaterConfigured = false;
let updateState: DesktopUpdateState = initialUpdateState();

type UnoCodeInstallState =
  | { readonly status: "idle" }
  | {
      readonly status: "installing";
      readonly phase: InstallProgressEvent["phase"];
      readonly percent?: number;
      readonly message?: string;
    }
  | { readonly status: "installed"; readonly binaryPath: string; readonly version: string }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly code?: string;
      readonly willRetry?: boolean;
      readonly nextRetryAt?: number;
    };

let unoCodeState: UnoCodeInstallState = { status: "idle" };
let unoCodeInstallInFlight = false;
// Exponential backoff retry for transient install failures (no network, GitHub
// hiccup). Mirrors the backend restart backoff (`scheduleBackendRestart`).
let unoCodeRetryTimer: ReturnType<typeof setTimeout> | null = null;
let unoCodeRetryAttempt = 0;
const UNO_CODE_RETRY_BASE_MS = 30_000;
const UNO_CODE_RETRY_MAX_MS = 30 * 60_000;

// Error codes worth retrying automatically: a binary may appear once the
// network recovers or GitHub stops rate-limiting. "Permanent" codes
// (unsupported-platform, asset-missing) stay failed until a manual retry.
const UNO_CODE_TRANSIENT_ERROR_CODES = new Set<UnoCodeInstallErrorCode>([
  "release-fetch-failed",
  "release-not-published",
  "download-failed",
  "extract-failed",
  "verify-failed",
]);

function isTransientUnoCodeError(code: string | undefined): boolean {
  return code !== undefined && UNO_CODE_TRANSIENT_ERROR_CODES.has(code as UnoCodeInstallErrorCode);
}

const desktopSshEnvironmentBridge = new DesktopSshEnvironmentBridge({
  getMainWindow: () => mainWindow,
  resolveCliRunner: (): RemoteT3RunnerOptions => {
    if (isDevelopment && DEV_REMOTE_T3_SERVER_ENTRY_PATH.length > 0) {
      return { nodeScriptPath: DEV_REMOTE_T3_SERVER_ENTRY_PATH };
    }
    return {
      packageSpec: resolveRemoteT3CliPackageSpec({
        appVersion: app.getVersion(),
        updateChannel: desktopSettings.updateChannel,
        isDevelopment,
      }),
    };
  },
});

function resolveUpdaterErrorContext(): DesktopUpdateErrorContext {
  if (updateInstallInFlight) return "install";
  if (updateDownloadInFlight) return "download";
  if (updateCheckInFlight) return "check";
  return updateState.errorContext;
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: DESKTOP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

function resolveAppRoot(): string {
  if (!app.isPackaged) {
    return ROOT_DIR;
  }
  return app.getAppPath();
}

/** Read the baked-in app-update.yml config (if applicable). */
function readAppUpdateYml(): Record<string, string> | null {
  try {
    // electron-updater reads from process.resourcesPath in packaged builds,
    // or dev-app-update.yml via app.getAppPath() in dev.
    const ymlPath = app.isPackaged
      ? Path.join(process.resourcesPath, "app-update.yml")
      : Path.join(app.getAppPath(), "dev-app-update.yml");
    const raw = FS.readFileSync(ymlPath, "utf-8");
    // The YAML is simple key-value pairs — avoid pulling in a YAML parser by
    // doing a line-based parse (fields: provider, owner, repo, releaseType, …).
    const entries: Record<string, string> = {};
    for (const line of raw.split("\n")) {
      const match = line.match(/^(\w+):\s*(.+)$/);
      if (match?.[1] && match[2]) entries[match[1]] = match[2].trim();
    }
    return entries.provider ? entries : null;
  } catch {
    return null;
  }
}

function normalizeCommitHash(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!COMMIT_HASH_PATTERN.test(trimmed)) {
    return null;
  }
  return trimmed.slice(0, COMMIT_HASH_DISPLAY_LENGTH).toLowerCase();
}

function resolveEmbeddedCommitHash(): string | null {
  const packageJsonPath = Path.join(resolveAppRoot(), "package.json");
  if (!FS.existsSync(packageJsonPath)) {
    return null;
  }

  try {
    const raw = FS.readFileSync(packageJsonPath, "utf8");
    const parsed = JSON.parse(raw) as { t3codeCommitHash?: unknown };
    return normalizeCommitHash(parsed.t3codeCommitHash);
  } catch {
    return null;
  }
}

function resolveAboutCommitHash(): string | null {
  if (aboutCommitHashCache !== undefined) {
    return aboutCommitHashCache;
  }

  const envCommitHash = normalizeCommitHash(process.env.T3CODE_COMMIT_HASH);
  if (envCommitHash) {
    aboutCommitHashCache = envCommitHash;
    return aboutCommitHashCache;
  }

  // Only packaged builds are required to expose commit metadata.
  if (!app.isPackaged) {
    aboutCommitHashCache = null;
    return aboutCommitHashCache;
  }

  aboutCommitHashCache = resolveEmbeddedCommitHash();

  return aboutCommitHashCache;
}

function resolveBackendEntry(uno2Enabled = uno2Switch.running): string {
  return resolveDesktopBackendEntry(resolveAppRoot(), uno2Enabled);
}

function resolveBackendCwd(): string {
  if (!app.isPackaged) {
    return resolveAppRoot();
  }
  return OS.homedir();
}

function resolveDesktopStaticDir(): string | null {
  const appRoot = resolveAppRoot();
  const candidates = [
    Path.join(appRoot, "apps/server/dist/client"),
    Path.join(appRoot, "apps/web/dist"),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(Path.join(candidate, "index.html"))) {
      return candidate;
    }
  }

  return null;
}

function resolveDesktopStaticPath(staticRoot: string, requestUrl: string): string {
  const url = new URL(requestUrl);
  const rawPath = decodeURIComponent(url.pathname);
  const normalizedPath = Path.posix.normalize(rawPath).replace(/^\/+/, "");
  if (normalizedPath.includes("..")) {
    return Path.join(staticRoot, "index.html");
  }

  const requestedPath = normalizedPath.length > 0 ? normalizedPath : "index.html";
  const resolvedPath = Path.join(staticRoot, requestedPath);

  if (Path.extname(resolvedPath)) {
    return resolvedPath;
  }

  const nestedIndex = Path.join(resolvedPath, "index.html");
  if (FS.existsSync(nestedIndex)) {
    return nestedIndex;
  }

  return Path.join(staticRoot, "index.html");
}

function isStaticAssetRequest(requestUrl: string): boolean {
  try {
    const url = new URL(requestUrl);
    return Path.extname(url.pathname).length > 0;
  } catch {
    return false;
  }
}

function handleFatalStartupError(stage: string, error: unknown): void {
  const message = formatErrorMessage(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  writeDesktopLogHeader(`fatal startup error stage=${stage} message=${message}`);
  console.error(`[desktop] fatal startup error (${stage})`, error);
  if (!isQuitting) {
    isQuitting = true;
    dialog.showErrorBox("Work failed to start", `Stage: ${stage}\n${message}${detail}`);
  }
  stopBackend();
  restoreStdIoCapture?.();
  app.quit();
}

function registerDesktopProtocol(): void {
  if (isDevelopment || desktopProtocolRegistered) return;

  const staticRoot = resolveDesktopStaticDir();
  if (!staticRoot) {
    throw new Error(
      "Desktop static bundle missing. Build apps/server (with bundled client) first.",
    );
  }

  const classicRootResolved = Path.resolve(staticRoot);
  const uno2Root = uno2Switch.running ? resolveDesktopStaticDirs(resolveAppRoot()).uno2 : null;
  const uno2RootResolved = uno2Root ? Path.resolve(uno2Root) : null;

  protocol.registerFileProtocol(DESKTOP_SCHEME, (request, callback) => {
    const selectedRoot = selectDesktopStaticRoot({
      requestUrl: request.url,
      uno2Enabled: uno2Switch.running,
      classicRoot: classicRootResolved,
      uno2Root: uno2RootResolved,
    });
    if (!selectedRoot) {
      callback({ error: -6 });
      return;
    }
    const rootPrefix = `${selectedRoot}${Path.sep}`;
    const fallbackIndex = Path.join(selectedRoot, "index.html");
    try {
      const candidate = resolveDesktopStaticPath(selectedRoot, request.url);
      const resolvedCandidate = Path.resolve(candidate);
      const isInRoot =
        resolvedCandidate === fallbackIndex || resolvedCandidate.startsWith(rootPrefix);
      const isAssetRequest = isStaticAssetRequest(request.url);

      if (!isInRoot || !FS.existsSync(resolvedCandidate)) {
        if (isAssetRequest) {
          callback({ error: -6 });
          return;
        }
        callback({ path: fallbackIndex });
        return;
      }

      callback({ path: resolvedCandidate });
    } catch {
      callback({ path: fallbackIndex });
    }
  });

  desktopProtocolRegistered = true;
}

function dispatchMenuAction(action: string): void {
  // No window yet, and nothing to open it with: it comes by itself in a moment.
  if (carryingDrafts) return;
  const existingWindow =
    BrowserWindow.getFocusedWindow() ?? mainWindow ?? BrowserWindow.getAllWindows()[0];
  const targetWindow = existingWindow ?? createWindow();
  if (!existingWindow) {
    mainWindow = targetWindow;
  }

  const send = () => {
    if (targetWindow.isDestroyed()) return;
    targetWindow.webContents.send(MENU_ACTION_CHANNEL, action);
    revealWindow(targetWindow);
  };

  if (targetWindow.webContents.isLoadingMainFrame()) {
    targetWindow.webContents.once("did-finish-load", send);
    return;
  }

  send();
}

function handleCheckForUpdatesMenuClick(): void {
  const hasUpdateFeedConfig =
    readAppUpdateYml() !== null || Boolean(process.env.T3CODE_DESKTOP_MOCK_UPDATES);
  const disabledReason = getAutoUpdateDisabledReason({
    isDevelopment,
    isPackaged: app.isPackaged,
    platform: process.platform,
    appImage: process.env.APPIMAGE,
    disabledByEnv: process.env.T3CODE_DISABLE_AUTO_UPDATE === "1",
    stageBuild: !isAutoUpdateAllowedForFlavor(DESKTOP_FLAVOR),
    hasUpdateFeedConfig,
  });
  if (disabledReason) {
    console.info("[desktop-updater] Manual update check requested, but updates are disabled.");
    void dialog.showMessageBox({
      type: "info",
      title: "Updates unavailable",
      message: "Automatic updates are not available right now.",
      detail: disabledReason,
      buttons: ["OK"],
    });
    return;
  }

  if (!BrowserWindow.getAllWindows().length && !carryingDrafts) {
    mainWindow = createWindow();
  }
  void checkForUpdatesFromMenu();
}

async function checkForUpdatesFromMenu(): Promise<void> {
  await checkForUpdates("menu");

  if (updateState.status === "up-to-date") {
    void dialog.showMessageBox({
      type: "info",
      title: "You're up to date!",
      message: `Work ${updateState.currentVersion} is currently the newest version available.`,
      buttons: ["OK"],
    });
  } else if (updateState.status === "error") {
    void dialog.showMessageBox({
      type: "warning",
      title: "Update check failed",
      message: "Could not check for updates.",
      detail: updateState.message ?? "An unknown error occurred. Please try again later.",
      buttons: ["OK"],
    });
  }
}

function configureApplicationMenu(): void {
  const template: MenuItemConstructorOptions[] = [];

  if (process.platform === "darwin") {
    template.push({
      label: app.name,
      submenu: [
        { role: "about" },
        {
          label: "Check for Updates...",
          click: () => handleCheckForUpdatesMenuClick(),
        },
        { type: "separator" },
        {
          label: "Settings...",
          accelerator: "CmdOrCtrl+,",
          click: () => dispatchMenuAction("open-settings"),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    });
  }

  template.push(
    {
      label: "File",
      submenu: [
        ...(process.platform === "darwin"
          ? []
          : [
              {
                label: "Settings...",
                accelerator: "CmdOrCtrl+,",
                click: () => dispatchMenuAction("open-settings"),
              },
              { type: "separator" as const },
            ]),
        { role: process.platform === "darwin" ? "close" : "quit" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn", accelerator: "CmdOrCtrl+=" },
        { role: "zoomIn", accelerator: "CmdOrCtrl+Plus", visible: false },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "Check for Updates...",
          click: () => handleCheckForUpdatesMenuClick(),
        },
        ...(uiOtaEnabled({ isPackaged: app.isPackaged })
          ? ([
              { type: "separator" },
              { label: "Restart in Safe Mode", click: () => restartInUiSafeMode() },
            ] satisfies Electron.MenuItemConstructorOptions[])
          : []),
      ],
    },
  );

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function resolveResourcePath(fileName: string): string | null {
  const candidates = [
    Path.join(__dirname, "../resources", fileName),
    Path.join(__dirname, "../prod-resources", fileName),
    Path.join(process.resourcesPath, "resources", fileName),
    Path.join(process.resourcesPath, fileName),
  ];

  for (const candidate of candidates) {
    if (FS.existsSync(candidate)) {
      return candidate;
    }
  }

  return null;
}

function resolveIconPath(ext: "ico" | "icns" | "png"): string | null {
  if (
    (isDevelopment || DESKTOP_FLAVOR === "stage") &&
    process.platform === "darwin" &&
    ext === "png"
  ) {
    const developmentDockIconPath = Path.join(
      ROOT_DIR,
      "assets",
      "dev",
      "blueprint-macos-1024.png",
    );
    if (FS.existsSync(developmentDockIconPath)) {
      return developmentDockIconPath;
    }
  }

  return resolveResourcePath(`icon.${ext}`);
}

/**
 * Resolve the Electron userData directory path.
 *
 * Electron derives the default userData path from `productName` in
 * package.json, which currently produces directories with spaces and
 * parentheses (e.g. `~/.config/T3 Code (Alpha)` on Linux). This is
 * unfriendly for shell usage and violates Linux naming conventions.
 *
 * We override it to a clean lowercase name (`t3code`). If the legacy
 * directory already exists we keep using it so existing users don't
 * lose their Chromium profile data (localStorage, cookies, sessions).
 */
function resolveUserDataPath(): string {
  // A dev test copy (voice acceptance, 18.12) keeps its own Chromium profile.
  const devProfile = isDevelopment ? process.env.UNO_WORK_DEV_USER_DATA_DIR?.trim() : undefined;
  if (devProfile) return devProfile;
  const appDataBase =
    process.platform === "win32"
      ? process.env.APPDATA || Path.join(OS.homedir(), "AppData", "Roaming")
      : process.platform === "darwin"
        ? Path.join(OS.homedir(), "Library", "Application Support")
        : process.env.XDG_CONFIG_HOME || Path.join(OS.homedir(), ".config");

  // The stage never adopts the legacy profile (desktopFlavor.ts).
  return resolveFlavorUserDataPath({
    appDataBase,
    identity: DESKTOP_IDENTITY,
    exists: (path) => FS.existsSync(path),
  });
}

function configureAppIdentity(): void {
  app.setName(APP_DISPLAY_NAME);
  const commitHash = resolveAboutCommitHash();
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    version: commitHash ?? "unknown",
  });

  if (process.platform === "win32") {
    app.setAppUserModelId(APP_USER_MODEL_ID);
  }

  if (process.platform === "linux") {
    (app as LinuxDesktopNamedApp).setDesktopName?.(LINUX_DESKTOP_ENTRY_NAME);
  }

  if (process.platform === "darwin" && app.dock) {
    const iconPath = resolveIconPath("png");
    if (iconPath) {
      app.dock.setIcon(iconPath);
    }
  }
}

function clearUpdatePollTimer(): void {
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer);
    updateStartupTimer = null;
  }
  if (updatePollTimer) {
    clearInterval(updatePollTimer);
    updatePollTimer = null;
  }
}

function revealWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }

  if (window.isMinimized()) {
    window.restore();
  }

  // The window booted unthrottled (createWindow); once shown, a hidden or
  // minimized window goes back to being cheap. Idempotent on later reveals.
  window.webContents.setBackgroundThrottling(true);

  if (!window.isVisible()) {
    window.show();
  }

  if (process.platform === "darwin") {
    app.focus({ steal: true });
  }

  window.focus();
}

function emitUpdateState(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    window.webContents.send(UPDATE_STATE_CHANNEL, updateState);
  }
}

function setUpdateState(patch: Partial<DesktopUpdateState>): void {
  updateState = { ...updateState, ...patch };
  emitUpdateState();
}

function emitUnoCodeState(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    window.webContents.send(UNO_CODE_STATE_CHANNEL, unoCodeState);
  }
}

function setUnoCodeState(next: UnoCodeInstallState): void {
  unoCodeState = next;
  emitUnoCodeState();
}

function clearUnoCodeRetryTimer(): void {
  if (unoCodeRetryTimer) {
    clearTimeout(unoCodeRetryTimer);
    unoCodeRetryTimer = null;
  }
}

function scheduleUnoCodeRetry(): void {
  if (isQuitting || unoCodeRetryTimer || unoCodeInstallInFlight) return;
  const delayMs = Math.min(
    UNO_CODE_RETRY_BASE_MS * 2 ** unoCodeRetryAttempt,
    UNO_CODE_RETRY_MAX_MS,
  );
  unoCodeRetryAttempt += 1;
  const nextRetryAt = Date.now() + delayMs;
  // Annotate the failed state so the renderer can show "retrying automatically…"
  // instead of a dead end.
  if (unoCodeState.status === "failed") {
    setUnoCodeState({ ...unoCodeState, willRetry: true, nextRetryAt });
  }
  writeDesktopLogHeader(
    `uno-code install retry scheduled in ${delayMs}ms attempt=${unoCodeRetryAttempt}`,
  );
  unoCodeRetryTimer = setTimeout(() => {
    unoCodeRetryTimer = null;
    void ensureUnoCodeInstalled();
  }, delayMs);
  unoCodeRetryTimer.unref();
}

/**
 * Kick an immediate retry when we're parked in a transient failure and an
 * external signal suggests it may now succeed (network came back, user focused
 * the window). Cheap and idempotent.
 */
function retryUnoCodeIfTransientlyFailed(trigger: string): void {
  if (unoCodeInstallInFlight) return;
  if (unoCodeState.status !== "failed" || !isTransientUnoCodeError(unoCodeState.code)) return;
  if (!net.isOnline()) return;
  writeDesktopLogHeader(`uno-code install retry triggered by ${trigger}`);
  clearUnoCodeRetryTimer();
  unoCodeRetryAttempt = 0;
  void ensureUnoCodeInstalled();
}

async function ensureUnoCodeInstalled(): Promise<void> {
  if (unoCodeInstallInFlight) return;
  clearUnoCodeRetryTimer();
  const binaryPath = getUnoCodeBinaryPath(BASE_DIR);

  // Resolve the upgrade target: numeric version of the latest GitHub release.
  // When offline we keep `targetVersion` undefined so `needsInstallOrUpgrade`
  // falls back to the pinned minimum — an already-good binary is then reported
  // as installed rather than failing just because GitHub is unreachable.
  let targetVersion: string | undefined;
  let releaseLookupError: unknown;
  try {
    targetVersion = (await fetchLatestUnoCodeReleaseVersion()) ?? undefined;
  } catch (cause) {
    releaseLookupError = cause;
  }

  const decision = await needsInstallOrUpgrade(binaryPath, targetVersion);
  if (!decision.install) {
    const version =
      decision.installedVersion ?? (await readUnoCodeVersion(binaryPath)) ?? "unknown";
    unoCodeRetryAttempt = 0;
    setUnoCodeState({ status: "installed", binaryPath, version });
    return;
  }

  // We must (re)install but couldn't even resolve the release — that's a
  // transient network/API failure. Surface it and schedule a backoff retry.
  if (releaseLookupError) {
    const error =
      releaseLookupError instanceof Error ? releaseLookupError.message : String(releaseLookupError);
    const code =
      releaseLookupError instanceof UnoCodeInstallError ? releaseLookupError.code : undefined;
    setUnoCodeState({ status: "failed", error, ...(code ? { code } : {}) });
    writeDesktopLogHeader(`uno-code release lookup failed: ${error}`);
    if (isTransientUnoCodeError(code) || code === undefined) scheduleUnoCodeRetry();
    return;
  }

  unoCodeInstallInFlight = true;
  setUnoCodeState({ status: "installing", phase: "fetching-release" });
  let retryAfterFailure = false;
  try {
    const result = await installUnoCode({
      installDir: getUnoCodeInstallDir(BASE_DIR),
      onProgress: (event) => {
        setUnoCodeState({
          status: "installing",
          phase: event.phase,
          ...(event.percent !== undefined ? { percent: event.percent } : {}),
          ...(event.message !== undefined ? { message: event.message } : {}),
        });
      },
    });
    unoCodeRetryAttempt = 0;
    setUnoCodeState({
      status: "installed",
      binaryPath: result.binaryPath,
      version: result.version,
    });
    writeDesktopLogHeader(`uno-code installed version=${result.version} path=${result.binaryPath}`);
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    const code = cause instanceof UnoCodeInstallError ? cause.code : undefined;
    setUnoCodeState({ status: "failed", error, ...(code ? { code } : {}) });
    writeDesktopLogHeader(`uno-code install failed: ${error}`);
    retryAfterFailure = isTransientUnoCodeError(code) || code === undefined;
  } finally {
    unoCodeInstallInFlight = false;
  }
  // Schedule after the finally so the in-flight guard is already cleared.
  if (retryAfterFailure) scheduleUnoCodeRetry();
}

function createBaseUpdateState(
  channel: DesktopUpdateChannel,
  enabled: boolean,
): DesktopUpdateState {
  return {
    ...createInitialDesktopUpdateState(app.getVersion(), desktopRuntimeInfo, channel),
    enabled,
    status: enabled ? "idle" : "disabled",
  };
}

function applyAutoUpdaterChannel(channel: DesktopUpdateChannel): void {
  autoUpdater.channel = channel;
  autoUpdater.allowPrerelease = channel === "nightly";
  autoUpdater.allowDowngrade = channel === "nightly";
  console.info(
    `[desktop-updater] Using update channel '${channel}' (allowPrerelease=${channel === "nightly"}, allowDowngrade=${channel === "nightly"}).`,
  );
}

function shouldEnableAutoUpdates(): boolean {
  const hasUpdateFeedConfig =
    readAppUpdateYml() !== null || Boolean(process.env.T3CODE_DESKTOP_MOCK_UPDATES);
  return (
    getAutoUpdateDisabledReason({
      isDevelopment,
      isPackaged: app.isPackaged,
      platform: process.platform,
      appImage: process.env.APPIMAGE,
      disabledByEnv: process.env.T3CODE_DISABLE_AUTO_UPDATE === "1",
      stageBuild: !isAutoUpdateAllowedForFlavor(DESKTOP_FLAVOR),
      hasUpdateFeedConfig,
    }) === null
  );
}

async function checkForUpdates(reason: string): Promise<boolean> {
  if (isQuitting || !updaterConfigured || updateCheckInFlight) return false;
  if (updateState.status === "downloading" || updateState.status === "downloaded") {
    console.info(
      `[desktop-updater] Skipping update check (${reason}) while status=${updateState.status}.`,
    );
    return false;
  }
  updateCheckInFlight = true;
  setUpdateState(reduceDesktopUpdateStateOnCheckStart(updateState, new Date().toISOString()));
  console.info(`[desktop-updater] Checking for updates (${reason})...`);

  try {
    await autoUpdater.checkForUpdates();
    return true;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setUpdateState(
      reduceDesktopUpdateStateOnCheckFailure(updateState, message, new Date().toISOString()),
    );
    console.error(`[desktop-updater] Failed to check for updates: ${message}`);
    return true;
  } finally {
    updateCheckInFlight = false;
  }
}

async function downloadAvailableUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (!updaterConfigured || updateDownloadInFlight || updateState.status !== "available") {
    return { accepted: false, completed: false };
  }
  updateDownloadInFlight = true;
  setUpdateState(reduceDesktopUpdateStateOnDownloadStart(updateState));
  autoUpdater.disableDifferentialDownload = isArm64HostRunningIntelBuild(desktopRuntimeInfo);
  console.info("[desktop-updater] Downloading update...");

  try {
    await autoUpdater.downloadUpdate();
    return { accepted: true, completed: true };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    setUpdateState(reduceDesktopUpdateStateOnDownloadFailure(updateState, message));
    console.error(`[desktop-updater] Failed to download update: ${message}`);
    return { accepted: true, completed: false };
  } finally {
    updateDownloadInFlight = false;
  }
}

async function installDownloadedUpdate(): Promise<{
  accepted: boolean;
  completed: boolean;
}> {
  if (isQuitting || !updaterConfigured || updateState.status !== "downloaded") {
    return { accepted: false, completed: false };
  }

  cancelModeRestart();
  finishCleanLaunch();
  isQuitting = true;
  updateInstallInFlight = true;
  clearUpdatePollTimer();
  try {
    if (uno2Switch.running) await flushUnsavedDraftsBeforeQuit();
    noteDesktopRestart(STATE_DIR);
    await stopBackendAndWaitForExit();
    // Destroy all windows before launching the NSIS installer to avoid the installer finding live windows it needs to close.
    for (const win of BrowserWindow.getAllWindows()) {
      win.destroy();
    }
    // `quitAndInstall()` only starts the handoff to the updater. The actual
    // install may still fail asynchronously, so keep the action incomplete
    // until we either quit or receive an updater error.
    autoUpdater.quitAndInstall(true, true);
    return { accepted: true, completed: false };
  } catch (error: unknown) {
    const message = formatErrorMessage(error);
    updateInstallInFlight = false;
    isQuitting = false;
    setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
    console.error(`[desktop-updater] Failed to install update: ${message}`);
    return { accepted: true, completed: false };
  }
}

function configureAutoUpdater(): void {
  const githubToken =
    process.env.T3CODE_DESKTOP_UPDATE_GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim() || "";
  if (githubToken) {
    // When a token is provided, re-configure the feed with `private: true` so
    // electron-updater uses the GitHub API (api.github.com) instead of the
    // public Atom feed (github.com/…/releases.atom) which rejects Bearer auth.
    const appUpdateYml = readAppUpdateYml();
    if (appUpdateYml?.provider === "github") {
      autoUpdater.setFeedURL({
        ...appUpdateYml,
        provider: "github" as const,
        private: true,
        token: githubToken,
      });
    }
  }

  if (process.env.T3CODE_DESKTOP_MOCK_UPDATES) {
    autoUpdater.setFeedURL({
      provider: "generic",
      url: `http://localhost:${process.env.T3CODE_DESKTOP_MOCK_UPDATE_SERVER_PORT ?? 3000}`,
    });
  }

  const enabled = shouldEnableAutoUpdates();
  setUpdateState(createBaseUpdateState(desktopSettings.updateChannel, enabled));
  if (!enabled) {
    return;
  }
  updaterConfigured = true;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  applyAutoUpdaterChannel(desktopSettings.updateChannel);
  autoUpdater.disableDifferentialDownload = isArm64HostRunningIntelBuild(desktopRuntimeInfo);
  let lastLoggedDownloadMilestone = -1;

  if (isArm64HostRunningIntelBuild(desktopRuntimeInfo)) {
    console.info(
      "[desktop-updater] Apple Silicon host detected while running Intel build; updates will switch to arm64 packages.",
    );
  }

  autoUpdater.on("checking-for-update", () => {
    console.info("[desktop-updater] Looking for updates...");
  });
  autoUpdater.on("update-available", (info) => {
    if (!doesVersionMatchDesktopUpdateChannel(info.version, updateState.channel)) {
      console.info(
        `[desktop-updater] Ignoring ${info.version} because it does not match the selected '${updateState.channel}' channel.`,
      );
      setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
      lastLoggedDownloadMilestone = -1;
      return;
    }

    setUpdateState(
      reduceDesktopUpdateStateOnUpdateAvailable(
        updateState,
        info.version,
        new Date().toISOString(),
      ),
    );
    lastLoggedDownloadMilestone = -1;
    console.info(`[desktop-updater] Update available: ${info.version}`);
  });
  autoUpdater.on("update-not-available", () => {
    setUpdateState(reduceDesktopUpdateStateOnNoUpdate(updateState, new Date().toISOString()));
    lastLoggedDownloadMilestone = -1;
    console.info("[desktop-updater] No updates available.");
  });
  autoUpdater.on("error", (error) => {
    const message = formatErrorMessage(error);
    if (updateInstallInFlight) {
      updateInstallInFlight = false;
      isQuitting = false;
      setUpdateState(reduceDesktopUpdateStateOnInstallFailure(updateState, message));
      console.error(`[desktop-updater] Updater error: ${message}`);
      return;
    }
    if (!updateCheckInFlight && !updateDownloadInFlight) {
      setUpdateState({
        status: "error",
        message,
        checkedAt: new Date().toISOString(),
        downloadPercent: null,
        errorContext: resolveUpdaterErrorContext(),
        canRetry: updateState.availableVersion !== null || updateState.downloadedVersion !== null,
      });
    }
    console.error(`[desktop-updater] Updater error: ${message}`);
  });
  autoUpdater.on("download-progress", (progress) => {
    const percent = Math.floor(progress.percent);
    if (
      shouldBroadcastDownloadProgress(updateState, progress.percent) ||
      updateState.message !== null
    ) {
      setUpdateState(reduceDesktopUpdateStateOnDownloadProgress(updateState, progress.percent));
    }
    const milestone = percent - (percent % 10);
    if (milestone > lastLoggedDownloadMilestone) {
      lastLoggedDownloadMilestone = milestone;
      console.info(`[desktop-updater] Download progress: ${percent}%`);
    }
  });
  autoUpdater.on("update-downloaded", (info) => {
    setUpdateState(reduceDesktopUpdateStateOnDownloadComplete(updateState, info.version));
    console.info(`[desktop-updater] Update downloaded: ${info.version}`);
  });

  clearUpdatePollTimer();

  updateStartupTimer = setTimeout(() => {
    updateStartupTimer = null;
    void checkForUpdates("startup");
  }, AUTO_UPDATE_STARTUP_DELAY_MS);
  updateStartupTimer.unref();

  updatePollTimer = setInterval(() => {
    void checkForUpdates("poll");
  }, AUTO_UPDATE_POLL_INTERVAL_MS);
  updatePollTimer.unref();
}
function scheduleBackendRestart(reason: string): void {
  if (isQuitting || restartTimer) return;
  const delayMs = Math.min(500 * 2 ** restartAttempt, 10_000);
  restartAttempt += 1;
  console.error(`[desktop] backend exited unexpectedly (${reason}); restarting in ${delayMs}ms`);

  restartTimer = setTimeout(() => {
    restartTimer = null;
    startBackend();
  }, delayMs);
}

// The classic startup below is kept verbatim from 0.0.213. Only the 2.0
// process needs a guarded bootstrap and a safe restart instead of a retry.
function startUno2Backend(): void {
  if (isQuitting || backendProcess) return;
  // With the window already open its interface must not change under it.
  const uiStaticDir = windowFirst ? windowFirst.uiStaticDir : chooseUiForBackend();
  const socketsFromDesktop = windowFirst?.shellHoldsPort() ?? false;
  const payload = JSON.stringify({
    mode: "desktop",
    noBrowser: true,
    port: backendPort,
    t3Home: BASE_DIR,
    host: backendBindHost,
    desktopBootstrapToken: backendBootstrapToken,
    uiVariant: "uno2",
    ...(uiStaticDir ? { uiStaticDir } : {}),
    ...(socketsFromDesktop ? { socketsFromDesktop } : {}),
    tailscaleServeEnabled: desktopSettings.tailscaleServeEnabled,
    tailscaleServePort: desktopSettings.tailscaleServePort,
    ...readPersistedBackendObservabilitySettings(),
  });
  const child = ChildProcess.spawn(
    process.execPath,
    [resolveBackendEntry(true), "--bootstrap-fd", "3"],
    {
      cwd: resolveBackendCwd(),
      env: { ...backendChildEnv(), ELECTRON_RUN_AS_NODE: "1" },
      stdio: isDevelopment
        ? ["ignore", "inherit", "inherit", "pipe"]
        : ["ignore", "pipe", "pipe", "pipe", ...(socketsFromDesktop ? (["ipc"] as const) : [])],
    },
  );
  backendProcess = child;
  backendListeningDetector = new ServerListeningDetector();
  // Said before it listens; later the words may come from anything it runs.
  let wantsPort = false;
  let listens = false;
  if (windowFirst) {
    const { hands } = windowFirst;
    hands.processStarted(child, { ownsPort: !socketsFromDesktop });
    void backendListeningDetector.promise.then(
      () => {
        listens = true;
        hands.listening(child);
      },
      () => undefined,
    );
    const onOutput = (chunk: unknown) => {
      wantsPort ||= !listens && String(chunk).includes("EADDRINUSE");
    };
    child.stderr?.on("data", onOutput);
    child.stdout?.on("data", onOutput);
  }
  sendUno2Bootstrap(child, payload + "\n", (reason) => {
    writeBackendSessionBoundary("END", `pid=${child.pid ?? "unknown"} ${reason}`);
    if (backendProcess === child) backendProcess = null;
    if (isQuitting || expectedBackendExitChildren.has(child)) return;
    if (wantsPort && socketsFromDesktop) {
      // An older server (the app was replaced on disk while it ran) can only
      // listen by itself: let it, the window reconnects as it does today.
      writeDesktopLogHeader("the server wants the port itself; handing it over");
      void windowFirst?.leavePortToServer().then(startUno2Backend);
      return;
    }
    handleUno2ServerExit(reason, child);
  });
  writeBackendSessionBoundary("START", `pid=${child.pid ?? "unknown"} port=${backendPort}`);
  captureBackendOutput(child);
}

function startBackend(): void {
  if (isQuitting || backendProcess) return;

  backendObservabilitySettings = readPersistedBackendObservabilitySettings();
  const backendEntry = resolveBackendEntry();
  if (!FS.existsSync(backendEntry)) {
    scheduleBackendRestart(`missing server entry at ${backendEntry}`);
    return;
  }

  const captureBackendLogs = !isDevelopment;
  const child = ChildProcess.spawn(process.execPath, [backendEntry, "--bootstrap-fd", "3"], {
    cwd: resolveBackendCwd(),
    // In Electron main, process.execPath points to the Electron binary.
    // Run the child in Node mode so this backend process does not become a GUI app instance.
    env: {
      ...backendChildEnv(),
      ELECTRON_RUN_AS_NODE: "1",
    },
    stdio: captureBackendLogs
      ? ["ignore", "pipe", "pipe", "pipe"]
      : ["ignore", "inherit", "inherit", "pipe"],
  });
  const bootstrapStream = child.stdio[3];
  if (bootstrapStream && "write" in bootstrapStream) {
    bootstrapStream.write(
      `${JSON.stringify({
        mode: "desktop",
        noBrowser: true,
        port: backendPort,
        t3Home: BASE_DIR,
        host: backendBindHost,
        desktopBootstrapToken: backendBootstrapToken,
        tailscaleServeEnabled: desktopSettings.tailscaleServeEnabled,
        tailscaleServePort: desktopSettings.tailscaleServePort,
        ...(backendObservabilitySettings.otlpTracesUrl
          ? { otlpTracesUrl: backendObservabilitySettings.otlpTracesUrl }
          : {}),
        ...(backendObservabilitySettings.otlpMetricsUrl
          ? { otlpMetricsUrl: backendObservabilitySettings.otlpMetricsUrl }
          : {}),
      })}\n`,
    );
    bootstrapStream.end();
  } else {
    child.kill("SIGTERM");
    scheduleBackendRestart("missing desktop bootstrap pipe");
    return;
  }
  const listeningDetector = new ServerListeningDetector();
  backendListeningDetector = listeningDetector;
  backendProcess = child;
  let backendSessionClosed = false;
  const closeBackendSession = (details: string) => {
    if (backendSessionClosed) return;
    backendSessionClosed = true;
    writeBackendSessionBoundary("END", details);
  };
  writeBackendSessionBoundary(
    "START",
    `pid=${child.pid ?? "unknown"} port=${backendPort} cwd=${resolveBackendCwd()}`,
  );
  captureBackendOutput(child);

  child.once("spawn", () => {
    restartAttempt = 0;
  });

  child.on("error", (error) => {
    if (backendListeningDetector === listeningDetector) {
      listeningDetector.fail(error);
      backendListeningDetector = null;
    }
    const wasExpected = expectedBackendExitChildren.has(child);
    if (backendProcess === child) {
      backendProcess = null;
    }
    closeBackendSession(`pid=${child.pid ?? "unknown"} error=${error.message}`);
    if (wasExpected) {
      return;
    }
    scheduleBackendRestart(error.message);
  });

  child.on("exit", (code, signal) => {
    if (backendListeningDetector === listeningDetector) {
      listeningDetector.fail(
        new Error(
          `backend exited before logging readiness (code=${code ?? "null"} signal=${signal ?? "null"})`,
        ),
      );
      backendListeningDetector = null;
    }
    const wasExpected = expectedBackendExitChildren.has(child);
    if (backendProcess === child) {
      backendProcess = null;
    }
    closeBackendSession(
      `pid=${child.pid ?? "unknown"} code=${code ?? "null"} signal=${signal ?? "null"}`,
    );
    if (isQuitting || wasExpected) return;
    const reason = `code=${code ?? "null"} signal=${signal ?? "null"}`;
    scheduleBackendRestart(reason);
  });

  ensureInitialBackendWindowOpen();
}

function stopBackend(): void {
  cancelBackendReadinessWait();
  backendListeningDetector = null;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  const child = backendProcess;
  backendProcess = null;
  if (!child) return;

  if (child.exitCode === null && child.signalCode === null) {
    expectedBackendExitChildren.add(child);
    child.kill("SIGTERM");
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }, 2_000).unref();
  }
}

async function stopBackendAndWaitForExit(): Promise<boolean> {
  cancelBackendReadinessWait();
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  const child = backendProcess;
  backendProcess = null;
  if (!child?.pid) return true;
  expectedBackendExitChildren.add(child);
  return stopDesktopChild(child);
}

/** Origins the main window is allowed to show: the local backend and, in dev, Vite. */
function getTrustedAppOrigins(): ReadonlySet<string> {
  return resolveTrustedOrigins([
    backendHttpUrl,
    isDevelopment ? process.env.VITE_DEV_SERVER_URL?.trim() : null,
    isDevelopment && Boolean(uno2Lifetime) ? process.env.VITE_DEV_SERVER_URL_2?.trim() : null,
  ]);
}

/**
 * IPC is only for the app itself. A frame from any other origin (a page that
 * slipped into the window, an iframe, a webview guest) gets nothing.
 */
function isTrustedIpcSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const frameUrl = event.senderFrame?.url;
  if (isTrustedAppUrl(frameUrl, getTrustedAppOrigins())) return true;
  console.warn("[desktop] rejected IPC from untrusted frame", { url: frameUrl ?? null });
  return false;
}

function isEventFromMainWindowTopFrame(event: Electron.IpcMainInvokeEvent): boolean {
  const nonSummonWindow = mainWindow;
  const senderWindow = BrowserWindow.fromWebContents(event.sender);
  const activeSummon = summon;
  const senderFrame = event.senderFrame;
  const mainFrame = event.sender.mainFrame;
  const senderFrameIsMainFrame =
    senderFrame !== null &&
    mainFrame !== null &&
    (senderFrame === mainFrame ||
      (senderFrame.routingId === mainFrame.routingId &&
        senderFrame.processId === mainFrame.processId));
  return isMainWindowTopFrameSender({
    senderWebContentsId: event.sender.id,
    senderDestroyed: event.sender.isDestroyed(),
    senderFrameIsMainFrame,
    senderFrameHasParent: senderFrame === null ? true : senderFrame.parent !== null,
    mainWindowWebContentsId:
      nonSummonWindow && !nonSummonWindow.isDestroyed() ? nonSummonWindow.webContents.id : null,
    mainWindowDestroyed: !nonSummonWindow || nonSummonWindow.isDestroyed(),
    isSummonWindow: Boolean(senderWindow && activeSummon?.isSummonWindow(senderWindow)),
  });
}

function handleTrustedIpc(
  channel: string,
  listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown,
): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      throw new Error("IPC is not available to this frame.");
    }
    return listener(event, ...args);
  });
}

function onTrustedIpc(
  channel: string,
  listener: (event: Electron.IpcMainEvent, ...args: any[]) => void,
): void {
  ipcMain.on(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) {
      event.returnValue = null;
      return;
    }
    listener(event, ...args);
  });
}

function initializeDesktopMode(): void {
  const directBotsConfigPath =
    DESKTOP_FLAVOR === "stage" ? process.env.UNO_WORK_STAGE_BOTS_CONFIG_FILE?.trim() : undefined;
  const localBotsUrl =
    DESKTOP_FLAVOR === "stage" ? process.env.UNO_WORK_LOCAL_BOTS_URL?.trim() : undefined;
  const localBotsKey =
    DESKTOP_FLAVOR === "stage" ? process.env.UNO_WORK_LOCAL_BOTS_KEY?.trim() : undefined;
  unoAccount = new UnoAccountService({
    filePath: UNO_ACCOUNT_PATH,
    codec: getDesktopSecretStorage(),
    openExternal: (url: string) => shell.openExternal(url),
    fetch: (input, init) => net.fetch(input as string, init),
    isUno2Enabled: () => Boolean(uno2Lifetime),
    onAuthLost: () => uno2Switch.revoke("denied"),
    ...(directBotsConfigPath ? { directBotsConfigPath } : {}),
    ...(localBotsUrl ? { localBotsUrl } : {}),
    ...(localBotsKey ? { localBotsKey } : {}),
  });
  uno2Switch = createUno2Switch({
    settingsPath: DESKTOP_SETTINGS_PATH,
    safe: process.argv.includes("--uno2-safe"),
    fallback: process.argv.includes(UNO2_FALLBACK_ARG),
    accountId: () => unoAccount.accountId(),
    hasServer: () =>
      FS.existsSync(resolveBackendEntry(true)) &&
      (isDevelopment || resolveDesktopStaticDirs(resolveAppRoot()).uno2 !== null),
    forceAllowed: () =>
      isUno2ForceAllowedByEnv(process.env, {
        isPackaged: app.isPackaged,
        flavor: DESKTOP_FLAVOR,
      }),
    probe: () => unoAccount.probeUno2BotsHealth(),
    onRevoked: (reason) => {
      disableUno2();
      void dialog
        .showMessageBox({
          type: "info",
          message: reason + " Uno Work will restart in classic mode.",
          buttons: ["OK"],
        })
        .catch(() => undefined)
        .then(async () => {
          await signingOut?.catch(() => undefined);
          restartForMode(true);
        });
    },
  });
  if (uno2Switch.running) uno2Lifetime = new AbortController();
}

function registerIpcHandlers(): void {
  ipcMain.removeAllListeners(GET_APP_BRANDING_CHANNEL);
  onTrustedIpc(GET_APP_BRANDING_CHANNEL, (event) => {
    event.returnValue = desktopAppBranding;
  });

  ipcMain.removeHandler(PROMPT_LINK_TAKE_CHANNEL);
  handleTrustedIpc(PROMPT_LINK_TAKE_CHANNEL, async () => {
    const appPath = pendingPromptLinkPath;
    pendingPromptLinkPath = null;
    return appPath;
  });

  ipcMain.removeAllListeners(GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL);
  onTrustedIpc(GET_LOCAL_ENVIRONMENT_BOOTSTRAP_CHANNEL, (event) => {
    event.returnValue = {
      label: "Local environment",
      httpBaseUrl: backendHttpUrl || null,
      wsBaseUrl: backendWsUrl || null,
      bootstrapToken: backendBootstrapToken || undefined,
    } as const;
  });

  ipcMain.removeAllListeners(WINDOW_FULLSCREEN_GET_STATE_CHANNEL);
  onTrustedIpc(WINDOW_FULLSCREEN_GET_STATE_CHANNEL, (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    event.returnValue = senderWindow ? senderWindow.isFullScreen() : false;
  });

  ipcMain.removeHandler(GET_CLIENT_SETTINGS_CHANNEL);
  handleTrustedIpc(GET_CLIENT_SETTINGS_CHANNEL, async () =>
    readClientSettings(CLIENT_SETTINGS_PATH),
  );

  // "Sign in with Uno": the account belongs to this app, the token to the main process.
  ipcMain.removeHandler(UNO_ACCOUNT_STATUS_CHANNEL);
  handleTrustedIpc(UNO_ACCOUNT_STATUS_CHANNEL, async () => unoAccount.status());
  ipcMain.removeHandler(UNO_ACCOUNT_SIGN_IN_CHANNEL);
  handleTrustedIpc(UNO_ACCOUNT_SIGN_IN_CHANNEL, async () => {
    const previousAccountId = unoAccount.accountId();
    const status = await unoAccount.signIn();
    const nextAccountId = unoAccount.accountId();
    if (previousAccountId !== nextAccountId) uno2Switch.revoke("changed");
    const window = getNonSummonWindow();
    if (window) {
      revealWindow(window);
    }
    return status;
  });
  ipcMain.removeHandler(UNO_ACCOUNT_SIGN_OUT_CHANNEL);
  handleTrustedIpc(UNO_ACCOUNT_SIGN_OUT_CHANNEL, async () => {
    const result = unoAccount.signOut();
    signingOut = result;
    uno2Switch.revoke("signed-out");
    try {
      return await result;
    } finally {
      signingOut = undefined;
    }
  });
  ipcMain.removeHandler(UNO_ACCOUNT_REQUEST_CHANNEL);
  handleTrustedIpc(UNO_ACCOUNT_REQUEST_CHANNEL, async (_event, raw: unknown) => {
    const input = raw as {
      method?: unknown;
      path?: unknown;
      body?: unknown;
      headers?: unknown;
    } | null;
    const method = input?.method;
    const path = input?.path;
    if (
      (method !== "GET" &&
        method !== "POST" &&
        method !== "PUT" &&
        method !== "PATCH" &&
        method !== "DELETE") ||
      typeof path !== "string"
    ) {
      return { status: 400, body: { error: "INVALID_REQUEST" } };
    }
    // Only the idempotency key goes on (the service checks its form): the
    // console refuses a project write without one.
    const idempotencyKey = (input?.headers as { "Idempotency-Key"?: unknown } | undefined)?.[
      "Idempotency-Key"
    ];
    return unoAccount.request({
      method,
      path,
      ...(input?.body === undefined ? {} : { body: input.body }),
      ...(Boolean(uno2Lifetime) && typeof idempotencyKey === "string"
        ? { headers: { "Idempotency-Key": idempotencyKey } }
        : {}),
    });
  });

  // Computers lifecycle: the app makes this computer one of the person's
  // computers itself — the console's install script, without a terminal
  // (connectHelperInstaller.ts).
  ipcMain.removeHandler(CONNECT_HELPER_STATE_CHANNEL);
  handleTrustedIpc(CONNECT_HELPER_STATE_CHANNEL, async () =>
    readConnectHelperState(connectHelperDeps()),
  );
  let connectHelperInstalling = false;
  ipcMain.removeHandler(CONNECT_HELPER_INSTALL_CHANNEL);
  handleTrustedIpc(CONNECT_HELPER_INSTALL_CHANNEL, async (_event, raw: unknown) => {
    const input = raw as {
      url?: unknown;
      code?: unknown;
      api?: unknown;
      download?: unknown;
    } | null;
    if (typeof input?.url !== "string" || typeof input.code !== "string") {
      return { ok: false, step: "input", message: "Nothing to install." };
    }
    if (connectHelperInstalling) {
      return { ok: false, step: "busy", message: "Already setting this computer up." };
    }
    connectHelperInstalling = true;
    try {
      return await installConnectHelper(connectHelperDeps(), {
        url: input.url,
        code: input.code,
        ...(typeof input.api === "string" ? { api: input.api } : {}),
        ...(typeof input.download === "string" ? { download: input.download } : {}),
      });
    } catch (error) {
      console.warn("[desktop] installing the connect helper failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      return { ok: false, step: "install", message: "Couldn’t set this computer up. Try again." };
    } finally {
      connectHelperInstalling = false;
    }
  });

  // "Share with a link…" for a file on this Mac: a copy to Uno Drive → Shared/
  // with the desktop's own sign-in, then a link to it (driveShareFile.ts).
  ipcMain.removeHandler(UNO_DRIVE_SHARE_FILE_CHANNEL);
  handleTrustedIpc(UNO_DRIVE_SHARE_FILE_CHANNEL, (_event, raw: unknown) =>
    handleDriveShareFileIpc(
      {
        consoleUrl: UNO_CONSOLE_URL,
        homeDir: OS.homedir(),
        accountRequest: (request) => unoAccount.request(request),
        revokeShare: (id) => unoAccount.revokeDriveShare(id),
        inspect: nodeInspectFile,
        upload: nodeUploadFile,
      },
      raw,
    ),
  );

  ipcMain.removeHandler(SET_CLIENT_SETTINGS_CHANNEL);
  handleTrustedIpc(SET_CLIENT_SETTINGS_CHANNEL, async (_event, rawSettings: unknown) => {
    if (typeof rawSettings !== "object" || rawSettings === null) {
      throw new Error("Invalid client settings payload.");
    }

    writeClientSettings(CLIENT_SETTINGS_PATH, rawSettings as ClientSettings);
  });

  ipcMain.removeHandler(GET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL);
  handleTrustedIpc(GET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL, async () =>
    readSavedEnvironmentRegistry(SAVED_ENVIRONMENT_REGISTRY_PATH),
  );

  ipcMain.removeHandler(SET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL);
  handleTrustedIpc(SET_SAVED_ENVIRONMENT_REGISTRY_CHANNEL, async (_event, rawRecords: unknown) => {
    if (!Array.isArray(rawRecords)) {
      throw new Error("Invalid saved environment registry payload.");
    }

    writeSavedEnvironmentRegistry(
      SAVED_ENVIRONMENT_REGISTRY_PATH,
      rawRecords as readonly PersistedSavedEnvironmentRecord[],
    );
  });

  ipcMain.removeHandler(GET_SAVED_ENVIRONMENT_SECRET_CHANNEL);
  handleTrustedIpc(
    GET_SAVED_ENVIRONMENT_SECRET_CHANNEL,
    async (_event, rawEnvironmentId: unknown) => {
      if (typeof rawEnvironmentId !== "string" || rawEnvironmentId.trim().length === 0) {
        return null;
      }

      return readSavedEnvironmentSecret({
        registryPath: SAVED_ENVIRONMENT_REGISTRY_PATH,
        environmentId: rawEnvironmentId,
        secretStorage: getDesktopSecretStorage(),
      });
    },
  );

  ipcMain.removeHandler(SET_SAVED_ENVIRONMENT_SECRET_CHANNEL);
  handleTrustedIpc(
    SET_SAVED_ENVIRONMENT_SECRET_CHANNEL,
    async (_event, rawEnvironmentId: unknown, rawSecret: unknown) => {
      if (typeof rawEnvironmentId !== "string" || rawEnvironmentId.trim().length === 0) {
        throw new Error("Invalid saved environment id.");
      }
      if (typeof rawSecret !== "string" || rawSecret.trim().length === 0) {
        throw new Error("Invalid saved environment secret.");
      }

      return writeSavedEnvironmentSecret({
        registryPath: SAVED_ENVIRONMENT_REGISTRY_PATH,
        environmentId: rawEnvironmentId,
        secret: rawSecret,
        secretStorage: getDesktopSecretStorage(),
      });
    },
  );

  ipcMain.removeHandler(REMOVE_SAVED_ENVIRONMENT_SECRET_CHANNEL);
  handleTrustedIpc(
    REMOVE_SAVED_ENVIRONMENT_SECRET_CHANNEL,
    async (_event, rawEnvironmentId: unknown) => {
      if (typeof rawEnvironmentId !== "string" || rawEnvironmentId.trim().length === 0) {
        return;
      }

      removeSavedEnvironmentSecret({
        registryPath: SAVED_ENVIRONMENT_REGISTRY_PATH,
        environmentId: rawEnvironmentId,
      });
    },
  );

  desktopSshEnvironmentBridge.registerIpcHandlers({
    removeHandler: (channel) => ipcMain.removeHandler(channel),
    handle: (channel, listener) => handleTrustedIpc(channel, listener),
  });

  ipcMain.removeHandler(BROWSER_CREDENTIALS_LIST_CHANNEL);
  handleTrustedIpc(BROWSER_CREDENTIALS_LIST_CHANNEL, async () =>
    listBrowserCredentials(BROWSER_CREDENTIALS_PATH),
  );

  ipcMain.removeHandler(BROWSER_CREDENTIALS_SAVE_CHANNEL);
  handleTrustedIpc(BROWSER_CREDENTIALS_SAVE_CHANNEL, async (_event, rawInput: unknown) => {
    if (
      typeof rawInput !== "object" ||
      rawInput === null ||
      typeof (rawInput as { origin?: unknown }).origin !== "string" ||
      typeof (rawInput as { username?: unknown }).username !== "string" ||
      typeof (rawInput as { password?: unknown }).password !== "string"
    ) {
      throw new Error("Invalid browser credential payload.");
    }
    return saveBrowserCredential({
      storePath: BROWSER_CREDENTIALS_PATH,
      credential: rawInput as Parameters<typeof saveBrowserCredential>[0]["credential"],
      secretStorage: getDesktopSecretStorage(),
    });
  });

  ipcMain.removeHandler(BROWSER_CREDENTIALS_DELETE_CHANNEL);
  handleTrustedIpc(BROWSER_CREDENTIALS_DELETE_CHANNEL, async (_event, rawId: unknown) => {
    if (typeof rawId !== "string" || rawId.length === 0) {
      return;
    }
    deleteBrowserCredential(BROWSER_CREDENTIALS_PATH, rawId);
  });

  ipcMain.removeHandler(BROWSER_CREDENTIALS_REVEAL_CHANNEL);
  handleTrustedIpc(BROWSER_CREDENTIALS_REVEAL_CHANNEL, async (_event, rawId: unknown) => {
    if (typeof rawId !== "string" || rawId.length === 0) {
      return null;
    }
    return revealBrowserCredentialPassword({
      storePath: BROWSER_CREDENTIALS_PATH,
      id: rawId,
      secretStorage: getDesktopSecretStorage(),
    });
  });

  ipcMain.removeHandler(BROWSER_CLEAR_DATA_CHANNEL);
  handleTrustedIpc(BROWSER_CLEAR_DATA_CHANNEL, async (_event, rawInput: unknown) => {
    if (
      typeof rawInput !== "object" ||
      rawInput === null ||
      typeof (rawInput as { partition?: unknown }).partition !== "string"
    ) {
      throw new Error("Invalid browser clear-data payload.");
    }
    const input = rawInput as BrowserClearDataInput;
    if (input.origin !== undefined) {
      const parsedOrigin = new URL(input.origin);
      if (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") {
        throw new Error("Invalid browser clear-data origin.");
      }
    }

    const browserSession = session.fromPartition(input.partition);
    const tasks: Promise<void>[] = [];
    if (input.cache !== false) {
      tasks.push(browserSession.clearCache());
    }
    if (input.cookies !== false) {
      tasks.push(
        browserSession.clearStorageData({
          ...(input.origin ? { origin: input.origin } : {}),
          storages: ["cookies"],
        }),
      );
    }
    await Promise.all(tasks);
  });

  ipcMain.removeHandler(GET_SERVER_EXPOSURE_STATE_CHANNEL);
  handleTrustedIpc(GET_SERVER_EXPOSURE_STATE_CHANNEL, async () => getDesktopServerExposureState());

  ipcMain.removeHandler(SET_SERVER_EXPOSURE_MODE_CHANNEL);
  handleTrustedIpc(SET_SERVER_EXPOSURE_MODE_CHANNEL, async (_event, rawMode: unknown) => {
    if (rawMode !== "local-only" && rawMode !== "network-accessible") {
      throw new Error("Invalid desktop server exposure input.");
    }

    const nextMode = rawMode as DesktopServerExposureMode;
    if (nextMode === desktopServerExposureMode) {
      return getDesktopServerExposureState();
    }

    const nextState = await applyDesktopServerExposureMode(nextMode, {
      persist: true,
      rejectIfUnavailable: true,
    });
    relaunchDesktopApp(`serverExposureMode=${nextMode}`);
    return nextState;
  });

  ipcMain.removeHandler(SET_TAILSCALE_SERVE_ENABLED_CHANNEL);
  handleTrustedIpc(SET_TAILSCALE_SERVE_ENABLED_CHANNEL, async (_event, rawInput: unknown) => {
    if (typeof rawInput !== "object" || rawInput === null) {
      throw new Error("Invalid Tailscale Serve input.");
    }
    const input = rawInput as {
      readonly enabled?: unknown;
      readonly port?: unknown;
    };
    if (typeof input.enabled !== "boolean") {
      throw new Error("Invalid Tailscale Serve input.");
    }
    const nextSettings = setDesktopTailscaleServePreference(desktopSettings, {
      enabled: input.enabled,
      ...(typeof input.port === "number" ? { port: input.port } : {}),
    });
    if (nextSettings === desktopSettings) {
      return getDesktopServerExposureState();
    }
    return applyDesktopTailscaleServeEnabled(nextSettings);
  });

  ipcMain.removeHandler(GET_ADVERTISED_ENDPOINTS_CHANNEL);
  handleTrustedIpc(GET_ADVERTISED_ENDPOINTS_CHANNEL, async () => getDesktopAdvertisedEndpoints());

  ipcMain.removeHandler(PICK_FOLDER_CHANNEL);
  handleTrustedIpc(PICK_FOLDER_CHANNEL, async (_event, rawOptions: unknown) => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const defaultPath = resolvePickFolderDefaultPath(rawOptions);
    const openDialogOptions: OpenDialogOptions = {
      properties: ["openDirectory", "createDirectory"],
      ...(defaultPath ? { defaultPath } : {}),
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, openDialogOptions)
      : await dialog.showOpenDialog(openDialogOptions);
    if (result.canceled) return null;
    return result.filePaths[0] ?? null;
  });

  // "Import from this computer" (skills step): the person picks the folder,
  // only then is it read (localSkillsFolder.ts).
  ipcMain.removeHandler(READ_SKILLS_FOLDER_CHANNEL);
  handleTrustedIpc(READ_SKILLS_FOLDER_CHANNEL, async () => {
    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    const openDialogOptions: OpenDialogOptions = {
      title: "Choose your skills folder",
      buttonLabel: "Import",
      message:
        "Your skills folder, e.g. ~/.claude/skills (Claude Code) or ~/.agents/skills (Codex)",
      properties: ["openDirectory", "showHiddenFiles"],
      defaultPath: defaultSkillsFolder(OS.homedir()),
    };
    const result = owner
      ? await dialog.showOpenDialog(owner, openDialogOptions)
      : await dialog.showOpenDialog(openDialogOptions);
    const folder = result.canceled ? null : result.filePaths[0];
    return folder ? readLocalSkillsFolder(folder) : null;
  });

  ipcMain.removeHandler(CONFIRM_CHANNEL);
  handleTrustedIpc(CONFIRM_CHANNEL, async (_event, message: unknown) => {
    if (typeof message !== "string") {
      return false;
    }

    const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
    return showDesktopConfirmDialog(message, owner);
  });

  ipcMain.removeHandler(SET_THEME_CHANNEL);
  handleTrustedIpc(SET_THEME_CHANNEL, async (_event, rawTheme: unknown) => {
    const theme = getSafeTheme(rawTheme);
    if (!theme) {
      return;
    }

    nativeTheme.themeSource = theme;
  });

  ipcMain.removeHandler(SET_BADGE_COUNT_CHANNEL);
  handleTrustedIpc(SET_BADGE_COUNT_CHANNEL, async (_event, rawCount: unknown) => {
    const count =
      typeof rawCount === "number" && Number.isFinite(rawCount)
        ? Math.min(Math.max(Math.trunc(rawCount), 0), 999)
        : 0;
    app.setBadgeCount(count);
  });

  ipcMain.removeHandler(CONTEXT_MENU_CHANNEL);
  handleTrustedIpc(
    CONTEXT_MENU_CHANNEL,
    async (_event, items: ContextMenuItem[], position?: { x: number; y: number }) => {
      const normalizedItems = normalizeContextMenuItems(items);
      if (normalizedItems.length === 0) {
        return null;
      }

      const popupPosition =
        position &&
        Number.isFinite(position.x) &&
        Number.isFinite(position.y) &&
        position.x >= 0 &&
        position.y >= 0
          ? {
              x: Math.floor(position.x),
              y: Math.floor(position.y),
            }
          : null;

      const window = BrowserWindow.getFocusedWindow() ?? mainWindow;
      if (!window) return null;

      return new Promise<string | null>((resolve) => {
        const buildTemplate = (
          entries: readonly ContextMenuItem[],
        ): MenuItemConstructorOptions[] => {
          const template: MenuItemConstructorOptions[] = [];
          let hasInsertedDestructiveSeparator = false;
          for (const item of entries) {
            if (item.destructive && !hasInsertedDestructiveSeparator && template.length > 0) {
              template.push({ type: "separator" });
              hasInsertedDestructiveSeparator = true;
            }
            const itemOption: MenuItemConstructorOptions = {
              label: item.label,
              enabled: !item.disabled,
            };
            if (item.children && item.children.length > 0) {
              itemOption.submenu = buildTemplate(item.children);
            } else {
              itemOption.click = () => resolve(item.id);
            }
            if (item.destructive && (!item.children || item.children.length === 0)) {
              const destructiveIcon = getDestructiveMenuIcon();
              if (destructiveIcon) {
                itemOption.icon = destructiveIcon;
              }
            }
            template.push(itemOption);
          }
          return template;
        };

        const menu = Menu.buildFromTemplate(buildTemplate(normalizedItems));
        menu.popup({
          window,
          ...popupPosition,
          callback: () => resolve(null),
        });
      });
    },
  );

  ipcMain.removeHandler(UNO2_SET_ENABLED_CHANNEL);
  handleTrustedIpc(UNO2_SET_ENABLED_CHANNEL, async (event, rawEnabled: unknown) => {
    if (!isEventFromMainWindowTopFrame(event)) {
      console.warn("[desktop] rejected Uno 2.0 switch call from non-main-window or subframe", {
        url: event.senderFrame?.url ?? null,
      });
      throw new Error("Uno 2.0 switch is only available to the main window top frame.");
    }
    if (typeof rawEnabled !== "boolean") throw new Error("Invalid mode.");
    if (signingOut) throw new Error("Signing out.");
    return uno2Switch.setEnabled(rawEnabled);
  });
  handleTrustedIpc(UNO2_RESTART_CHANNEL, async (event) => {
    if (!isEventFromMainWindowTopFrame(event)) throw new Error("Main window required.");
    if (
      !signingOut &&
      (!uno2Switch.running || uno2Lifetime) &&
      uno2Switch.getState().restartRequired
    )
      restartForMode(false);
  });
  handleTrustedIpc(UNO2_GET_STATE_CHANNEL, async () => uno2Switch.getState());
  handleTrustedIpc(UNO2_GET_ELIGIBILITY_CHANNEL, async () => uno2Switch.eligible());
  handleTrustedIpc(UNO2_ACK_FIRST_ENABLE_CHANNEL, async (event) => {
    if (isEventFromMainWindowTopFrame(event)) uno2Switch.acknowledgeFirstEnable();
  });

  if (uno2Lifetime) {
    onTrustedIpc(HANDS_GET_STATE_CHANNEL, (event) => {
      event.returnValue = windowFirst?.hands.state() ?? null;
    });
    handleTrustedIpc(HANDS_RETRY_CHANNEL, () => retryWindowFirstServer());
    handleTrustedIpc(HANDS_CHECK_CHANNEL, () => windowFirst?.hands.check());
    handleTrustedIpc(HANDS_OPEN_CLASSIC_CHANNEL, () => {
      if (windowFirst) openClassicForSession();
    });
    handleTrustedIpc(UNO_ACCOUNT_STREAM_START_CHANNEL, async (event, raw: unknown) => {
      const input = raw as { method?: unknown; path?: unknown; body?: unknown } | null;
      const method = input?.method;
      const path = input?.path;
      const streamId = `uas-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      if (
        (method !== "GET" &&
          method !== "POST" &&
          method !== "PUT" &&
          method !== "PATCH" &&
          method !== "DELETE") ||
        typeof path !== "string"
      ) {
        if (!event.sender.isDestroyed()) {
          event.sender.send(UNO_ACCOUNT_STREAM_EVENT_CHANNEL, {
            streamId,
            status: 400,
            error: "INVALID_REQUEST",
            done: true,
          });
        }
        return { streamId };
      }
      const sender = event.sender;
      void unoAccount.stream(
        {
          method,
          path,
          ...(input?.body === undefined ? {} : { body: input.body }),
        },
        (payload) => {
          if (uno2Lifetime && !sender.isDestroyed()) {
            sender.send(UNO_ACCOUNT_STREAM_EVENT_CHANNEL, { streamId, ...payload });
          }
        },
        uno2Lifetime?.signal,
      );
      return { streamId };
    });

    handleTrustedIpc(SUMMON_GET_STATE_CHANNEL, async () => {
      const controller = getSummonController();
      return controller ? controller.getState() : getDisabledSummonState();
    });

    handleTrustedIpc(SUMMON_SET_SHORTCUTS_CHANNEL, async (_event, rawConfig: unknown) => {
      const controller = getSummonController();
      if (!controller) return getDisabledSummonState();
      return controller.setShortcuts(rawConfig as Parameters<SummonController["setShortcuts"]>[0]);
    });

    handleTrustedIpc(SUMMON_OPEN_CHANNEL, async (_event, rawOptions: unknown) => {
      const controller = getSummonController();
      if (!controller) return;
      const opts =
        typeof rawOptions === "object" && rawOptions !== null
          ? (rawOptions as { botId?: string | null; mode?: "type" | "voice" | "screen" })
          : undefined;
      controller.open({
        ...(opts?.botId !== undefined ? { botId: opts.botId } : {}),
        ...(opts?.mode !== undefined ? { mode: opts.mode } : {}),
        allowToggleHide: false,
      });
    });

    handleTrustedIpc(SUMMON_HIDE_CHANNEL, async () => {
      summon?.hide();
    });

    handleTrustedIpc(SUMMON_RESIZE_CHANNEL, async (_event, rawInput: unknown) => {
      const controller = getSummonController();
      if (!controller) return;
      const rec =
        typeof rawInput === "object" && rawInput !== null
          ? (rawInput as { height?: unknown; width?: unknown })
          : null;
      const height = rec ? Number(rec.height) : Number.NaN;
      const width = rec && rec.width !== undefined ? Number(rec.width) : undefined;
      if (Number.isFinite(height)) {
        controller.resize(
          height,
          width !== undefined && Number.isFinite(width) ? width : undefined,
        );
      }
    });

    handleTrustedIpc(SUMMON_SET_PINNED_CHANNEL, async (_event, rawPinned: unknown) => {
      getSummonController()?.setPinned(rawPinned === true);
    });

    handleTrustedIpc(SUMMON_SET_LISTENING_CHANNEL, async (event, rawListening: unknown) => {
      const controller = getSummonController();
      if (!controller) return;
      const sender = BrowserWindow.fromWebContents(event.sender);
      const source = sender && controller.isSummonWindow(sender) ? "pill" : "work";
      controller.setListening(rawListening === true, source);
    });

    handleTrustedIpc(
      SUMMON_OPEN_IN_MAIN_CHANNEL,
      async (_event, rawBotId: unknown, rawOpts?: unknown) => {
        const controller = getSummonController();
        if (!controller) return;
        if (typeof rawBotId === "string" && rawBotId.trim().length > 0) {
          const opts =
            typeof rawOpts === "object" && rawOpts !== null
              ? (rawOpts as { focus?: unknown; keepOverlayOpen?: unknown })
              : null;
          controller.openInMainWindow(rawBotId.trim(), {
            ...(opts?.focus === "chat" || opts?.focus === "panel" ? { focus: opts.focus } : {}),
            ...(opts?.keepOverlayOpen === true ? { keepOverlayOpen: true } : {}),
          });
        }
      },
    );

    handleTrustedIpc(SUMMON_SHOW_VISUAL_IN_MAIN_CHANNEL, async (_event, rawPayload: unknown) => {
      const controller = getSummonController();
      if (!controller || !rawPayload || typeof rawPayload !== "object") return;
      controller.showVisualInMainWindow(
        rawPayload as Parameters<SummonController["showVisualInMainWindow"]>[0],
      );
    });

    handleTrustedIpc(SUMMON_RUN_APP_COMMAND_CHANNEL, async (_event, raw: unknown) => {
      const controller = getSummonController();
      if (!controller) return { ok: false, reason: "no-handler" };
      if (!raw || typeof raw !== "object") return { ok: false, reason: "failed" };
      const input = raw as Record<string, unknown>;
      if (typeof input.id !== "string" || typeof input.phrase !== "string") {
        return { ok: false, reason: "failed" };
      }
      return controller.runAppCommandInMain({
        id: input.id,
        args:
          input.args && typeof input.args === "object"
            ? (input.args as Record<string, unknown>)
            : {},
        phrase: input.phrase,
        botId: typeof input.botId === "string" ? input.botId : null,
        reveal: input.reveal === true,
        ...(input.fromBrain === true ? { fromBrain: true } : {}),
      });
    });

    onTrustedIpc(
      SUMMON_APP_COMMAND_RESULT_CHANNEL,
      (event, requestId: unknown, result: unknown) => {
        summon?.resolveAppCommand(event.sender, requestId, result);
      },
    );

    handleTrustedIpc(SUMMON_CLEAR_ANNOTATIONS_CHANNEL, async () => {
      summon?.clearAnnotations();
    });

    handleTrustedIpc(SUMMON_OPEN_SETTINGS_CHANNEL, async (_event, rawSection: unknown) => {
      const controller = getSummonController();
      if (!controller) return;
      const section =
        typeof rawSection === "string" && rawSection.trim() ? rawSection.trim() : undefined;
      controller.openSettings(section);
    });

    handleTrustedIpc(SUMMON_NOTIFY_BOT_UPDATED_CHANNEL, async (_event, rawBotId: unknown) => {
      const controller = getSummonController();
      if (!controller) return;
      if (typeof rawBotId === "string" && rawBotId.trim().length > 0) {
        controller.notifyBotUpdated(rawBotId.trim());
      }
    });

    handleTrustedIpc(SUMMON_CAPTURE_SCREEN_CHANNEL, async (_event, rawMode: unknown) => {
      const controller = getSummonController();
      if (!controller) {
        return { ok: false, reason: "failed", message: "Uno Work 2.0 is disabled." };
      }
      const mode = rawMode === "screen" ? "screen" : "window";
      return controller.captureScreen(mode);
    });

    handleTrustedIpc(SUMMON_OPEN_PERMISSION_SETTINGS_CHANNEL, async (_event, rawKind: unknown) => {
      const controller = getSummonController();
      if (!controller) return false;
      const kind =
        rawKind === "microphone"
          ? "microphone"
          : rawKind === "accessibility"
            ? "accessibility"
            : rawKind === "input-monitoring"
              ? "input-monitoring"
              : "screen";
      return controller.openPermissionSettings(kind);
    });

    handleTrustedIpc(SUMMON_GET_FRONTMOST_APP_CHANNEL, async () => {
      const controller = getSummonController();
      return controller ? controller.getFrontmostApp() : null;
    });

    handleTrustedIpc(SUMMON_SET_PROJECT_ROOT_CHANNEL, async (event, rawProjectRoot: unknown) => {
      const controller = getSummonController();
      if (!controller) return null;
      const projectRoot = typeof rawProjectRoot === "string" ? rawProjectRoot : null;
      return controller.setProjectRoot(projectRoot, event.sender);
    });

    handleTrustedIpc(
      SUMMON_EXECUTE_COMPUTER_ACTION_CHANNEL,
      async (event, rawAction: unknown, rawOptions: unknown) => {
        const controller = getSummonController();
        if (!controller) {
          return { ok: false, reason: "failed", message: "Uno Work 2.0 is disabled." };
        }
        if (!rawAction || typeof rawAction !== "object") {
          return { ok: false, reason: "failed", message: "Invalid computer action payload." };
        }
        // Only the literal `true` from the pill's tap handler counts; the controller also
        // checks it came from the pill window right after a real click / key there.
        const userConfirmed =
          typeof rawOptions === "object" &&
          rawOptions !== null &&
          (rawOptions as { userConfirmed?: unknown }).userConfirmed === true;
        return controller.executeComputerAction(
          rawAction as Parameters<SummonController["executeComputerAction"]>[0],
          { userConfirmed, sender: event.sender },
        );
      },
    );

    handleTrustedIpc(SUMMON_CANCEL_COMPUTER_ACTION_CHANNEL, async () => {
      summon?.cancelComputerAction();
    });

    handleTrustedIpc(SUMMON_SPEAK_CHANNEL, async (_event, rawText: unknown) => {
      const controller = getSummonController();
      return controller && typeof rawText === "string" ? controller.speak(rawText) : false;
    });

    handleTrustedIpc(SUMMON_SPEAK_STREAM_START_CHANNEL, async () => {
      const controller = getSummonController();
      return controller ? controller.speakStreamStart() : "";
    });

    handleTrustedIpc(SUMMON_SPEAK_STREAM_DELTA_CHANNEL, async (_event, rawInput: unknown) => {
      const controller = summon;
      if (!controller || typeof rawInput !== "object" || rawInput === null) return;
      const rec = rawInput as { sessionId?: unknown; delta?: unknown };
      if (typeof rec.sessionId === "string" && typeof rec.delta === "string") {
        controller.speakStreamDelta(rec.sessionId, rec.delta);
      }
    });

    handleTrustedIpc(SUMMON_SPEAK_STREAM_FINISH_CHANNEL, async (_event, rawSessionId: unknown) => {
      const controller = summon;
      if (controller && typeof rawSessionId === "string") {
        controller.speakStreamFinish(rawSessionId);
      }
    });

    handleTrustedIpc(SUMMON_STOP_SPEAKING_CHANNEL, async () => {
      summon?.stopSpeaking();
    });

    handleTrustedIpc(SUMMON_LOG_TELEMETRY_CHANNEL, async (_event, rawEntry: unknown) => {
      const controller = getSummonController();
      if (controller && rawEntry && typeof rawEntry === "object") {
        controller.logTelemetry(rawEntry as Parameters<SummonController["logTelemetry"]>[0]);
      }
    });

    handleTrustedIpc(SUMMON_REPORT_READY_METRIC_CHANNEL, async (_event, rawMs: unknown) => {
      const controller = summon;
      const openMs = typeof rawMs === "number" ? rawMs : Number.NaN;
      if (controller && Number.isFinite(openMs)) {
        controller.reportReadyMetric(openMs);
      }
    });
  }

  ipcMain.removeHandler(OPEN_EXTERNAL_CHANNEL);
  handleTrustedIpc(OPEN_EXTERNAL_CHANNEL, async (_event, rawUrl: unknown) => {
    const externalUrl = getSafeExternalUrl(rawUrl);
    if (!externalUrl) {
      return false;
    }

    try {
      await shell.openExternal(externalUrl);
      return true;
    } catch {
      return false;
    }
  });

  // The renderer asks for this when the daemon needs a human decision (a
  // browser asking to use this computer): the person is looking at that
  // browser, so the prompt must come to them, not wait behind it.
  ipcMain.removeHandler(FOCUS_WINDOW_CHANNEL);
  handleTrustedIpc(FOCUS_WINDOW_CHANNEL, async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
    if (window) {
      revealWindow(window);
    }
  });

  ipcMain.removeHandler(UPDATE_GET_STATE_CHANNEL);
  handleTrustedIpc(UPDATE_GET_STATE_CHANNEL, async () => updateState);

  ipcMain.removeHandler(UNO_CODE_GET_STATE_CHANNEL);
  handleTrustedIpc(UNO_CODE_GET_STATE_CHANNEL, async () => unoCodeState);

  ipcMain.removeHandler(UNO_CODE_RETRY_INSTALL_CHANNEL);
  handleTrustedIpc(UNO_CODE_RETRY_INSTALL_CHANNEL, async () => {
    void ensureUnoCodeInstalled();
  });

  ipcMain.removeHandler(UPDATE_SET_CHANNEL_CHANNEL);
  handleTrustedIpc(UPDATE_SET_CHANNEL_CHANNEL, async (_event, rawChannel: unknown) => {
    if (rawChannel !== "latest" && rawChannel !== "nightly") {
      throw new Error("Invalid desktop update channel input.");
    }
    if (updateCheckInFlight || updateDownloadInFlight || updateInstallInFlight) {
      throw new Error("Cannot change update tracks while an update action is in progress.");
    }

    const nextChannel = rawChannel as DesktopUpdateChannel;

    desktopSettings = setDesktopUpdateChannelPreference(desktopSettings, nextChannel);
    writeDesktopSettings(DESKTOP_SETTINGS_PATH, desktopSettings);

    if (nextChannel === updateState.channel) {
      return updateState;
    }

    const enabled = shouldEnableAutoUpdates();
    setUpdateState(createBaseUpdateState(nextChannel, enabled));

    if (!enabled || !updaterConfigured) {
      return updateState;
    }

    applyAutoUpdaterChannel(nextChannel);
    const allowDowngrade = autoUpdater.allowDowngrade;
    // An explicit channel switch should allow the immediate nightly->stable rollback path.
    autoUpdater.allowDowngrade = true;
    try {
      await checkForUpdates("channel-change");
    } finally {
      autoUpdater.allowDowngrade = allowDowngrade;
    }
    return updateState;
  });

  ipcMain.removeHandler(UPDATE_DOWNLOAD_CHANNEL);
  handleTrustedIpc(UPDATE_DOWNLOAD_CHANNEL, async () => {
    const result = await downloadAvailableUpdate();
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: updateState,
    } satisfies DesktopUpdateActionResult;
  });

  ipcMain.removeHandler(UPDATE_INSTALL_CHANNEL);
  handleTrustedIpc(UPDATE_INSTALL_CHANNEL, async () => {
    if (isQuitting) {
      return {
        accepted: false,
        completed: false,
        state: updateState,
      } satisfies DesktopUpdateActionResult;
    }
    const result = await installDownloadedUpdate();
    return {
      accepted: result.accepted,
      completed: result.completed,
      state: updateState,
    } satisfies DesktopUpdateActionResult;
  });

  ipcMain.removeHandler(UPDATE_CHECK_CHANNEL);
  handleTrustedIpc(UPDATE_CHECK_CHANNEL, async () => {
    if (!updaterConfigured) {
      return {
        checked: false,
        state: updateState,
      } satisfies DesktopUpdateCheckResult;
    }
    const checked = await checkForUpdates("web-ui");
    return {
      checked,
      state: updateState,
    } satisfies DesktopUpdateCheckResult;
  });
}

function getIconOption(): { icon: string } | Record<string, never> {
  if (process.platform === "darwin") return {}; // macOS uses .icns from app bundle
  const ext = process.platform === "win32" ? "ico" : "png";
  const iconPath = resolveIconPath(ext);
  return iconPath ? { icon: iconPath } : {};
}

function getInitialWindowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#0a0a0a" : "#ffffff";
}

function getWindowTitleBarOptions(): WindowTitleBarOptions {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 18 },
    };
  }

  return {
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: TITLEBAR_COLOR,
      height: TITLEBAR_HEIGHT,
      symbolColor: nativeTheme.shouldUseDarkColors
        ? TITLEBAR_DARK_SYMBOL_COLOR
        : TITLEBAR_LIGHT_SYMBOL_COLOR,
    },
  };
}

function syncWindowAppearance(window: BrowserWindow): void {
  if (window.isDestroyed()) {
    return;
  }

  window.setBackgroundColor(getInitialWindowBackgroundColor());
  const { titleBarOverlay } = getWindowTitleBarOptions();
  if (typeof titleBarOverlay === "object") {
    window.setTitleBarOverlay(titleBarOverlay);
  }
}

function syncAllWindowAppearance(): void {
  const activeSummon = summon;
  for (const window of BrowserWindow.getAllWindows()) {
    if (activeSummon?.isSummonWindow(window)) continue;
    syncWindowAppearance(window);
  }
}

nativeTheme.on("updated", syncAllWindowAppearance);

/** Schemes an iframe inside the app window may load. */
function isAllowedAppSubframeUrl(rawUrl: string): boolean {
  if (rawUrl === "about:blank" || rawUrl === "about:srcdoc") return true;
  // PDF previews (blob:/https: frames) render through Electron's PDF viewer
  // sub-frame since Electron 41.
  if (isBuiltinPdfViewerFrameUrl(rawUrl)) return true;
  let protocol: string;
  try {
    protocol = new URL(rawUrl).protocol;
  } catch {
    return false;
  }
  return protocol === "http:" || protocol === "https:" || protocol === "blob:";
}

/**
 * Loom Work (28.10): the app's own window records the screen with
 * getDisplayMedia. Electron answers that only through this handler: on macOS
 * 15+ the system's own picker (screens and windows, the person chooses);
 * elsewhere the main screen (a picker of our own is a follow-up). Embedded
 * pages (guest sessions below) stay denied.
 */
function applyUno2MediaPermissionHandlers(enabled: boolean): void {
  if (!enabled) {
    session.defaultSession.setPermissionRequestHandler(null);
    session.defaultSession.setPermissionCheckHandler(null);
    return;
  }
  const isOwnAppOrigin = (rawUrl: string | undefined): boolean => {
    if (!rawUrl) return false;
    try {
      const u = new URL(rawUrl);
      return (
        u.protocol === "file:" ||
        ((u.protocol === "http:" || u.protocol === "https:") &&
          (u.hostname === "127.0.0.1" || u.hostname === "localhost"))
      );
    } catch {
      return false;
    }
  };
  const isOwnMediaPermission = (permission: string): boolean =>
    permission === "media" ||
    permission === "audioCapture" ||
    permission === "microphone" ||
    permission === "mediaKeySystem";

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (isOwnMediaPermission(permission)) {
        const origin = details?.requestingUrl || webContents.getURL();
        callback(isOwnAppOrigin(origin));
        return;
      }
      callback(true);
    },
  );
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    if (isOwnMediaPermission(permission)) {
      return isOwnAppOrigin(requestingOrigin);
    }
    return true;
  });
}

function configureScreenRecording(): void {
  if (uno2Lifetime) applyUno2MediaPermissionHandlers(true);

  session.defaultSession.setDisplayMediaRequestHandler(
    (_request, callback) => {
      void desktopCapturer
        .getSources({ types: ["screen"] })
        .then((sources) => {
          const screen = sources[0];
          if (!screen) {
            callback({});
            return;
          }
          // Windows can add the system sound; macOS has no loopback here.
          callback(
            process.platform === "win32" ? { video: screen, audio: "loopback" } : { video: screen },
          );
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: true },
  );
}

const guardedGuestSessions = new WeakSet<Electron.Session>();

/**
 * Embedded browser and app sessions: camera, microphone, location,
 * notifications, screen capture etc. are denied. There is no per-site
 * permission UI yet, so nothing sensitive is granted silently.
 */
function guardGuestSessionPermissions(guestSession: Electron.Session): void {
  if (guardedGuestSessions.has(guestSession)) return;
  guardedGuestSessions.add(guestSession);
  guestSession.setPermissionRequestHandler((_contents, permission, callback) => {
    callback(isGuestPermissionAllowedByDefault(permission));
  });
  guestSession.setPermissionCheckHandler((_contents, permission) =>
    isGuestPermissionAllowedByDefault(permission),
  );
  guestSession.setDevicePermissionHandler(() => false);
  guestSession.setDisplayMediaRequestHandler((_request, callback) => callback({}));
}

let browserProxy: BrowserProxy | null = null;

function getDisabledSummonState(): DesktopSummonState {
  return {
    shortcuts: normalizeSummonShortcutsConfig(undefined),
    registrations: [],
    metrics: { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 },
    permissions: {
      screen: "unknown",
      microphone: "unknown",
      accessibility: "unknown",
      inputMonitoring: "unavailable",
    },
    nativeHotkeyStatus: "fallback",
    localBotsMode: false,
  };
}
/** Network's proxy for the panel browser's sessions (browserProxy.ts; the backend writes the file). */
function getBrowserProxy(): BrowserProxy {
  browserProxy ??= createBrowserProxy({
    filePath: Path.join(STATE_DIR, "browser-proxy.json"),
    log: (message, details) => console.info(message, details ?? {}),
  });
  return browserProxy;
}

let pageToolsMain: ReturnType<typeof createPageToolsMain> | null = null;
/** Comment and Debug for the panel browser's pages (pageTools/pageToolsMain.ts). */
function getPageToolsMain(): ReturnType<typeof createPageToolsMain> {
  pageToolsMain ??= createPageToolsMain({
    ipcMain,
    preloadPath: Path.join(__dirname, "pagePreload.cjs"),
    sessionFromPartition: (partition) => session.fromPartition(partition),
    log: {
      info: (message, details) => console.info(message, details ?? {}),
      warn: (message, details) => console.warn(message, details ?? {}),
    },
  });
  return pageToolsMain;
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 840,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: getInitialWindowBackgroundColor(),
    ...getIconOption(),
    title: APP_DISPLAY_NAME,
    ...getWindowTitleBarOptions(),
    webPreferences: {
      ...(uno2Lifetime ? { autoplayPolicy: "no-user-gesture-required" as const } : {}),
      ...(windowFirst ? { additionalArguments: [WINDOW_FIRST_PAGE_ARG] } : {}),
      preload: Path.join(__dirname, "preload.cjs"),
      // The window boots hidden (show: false until the renderer has content),
      // and Chromium throttles hidden renderers: timers coalesce and rAF
      // stops, which stalls the first paint. Boot unthrottled; revealWindow
      // turns throttling back on (upstream efcf7d1ac0).
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Браузерная панель превью рендерит страницы через <webview>.
      webviewTag: true,
    },
  });

  window.webContents.on("context-menu", (event, params) => {
    event.preventDefault();

    const menuTemplate: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        menuTemplate.push({
          label: suggestion,
          click: () => window.webContents.replaceMisspelling(suggestion),
        });
      }
      if (params.dictionarySuggestions.length === 0) {
        menuTemplate.push({ label: "No suggestions", enabled: false });
      }
      menuTemplate.push({ type: "separator" });
    }

    const externalUrl = getSafeExternalUrl(params.linkURL);
    if (externalUrl) {
      menuTemplate.push(
        {
          label: "Copy Link",
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: "separator" },
      );
    }

    if (params.mediaType === "image") {
      menuTemplate.push({
        label: "Copy Image",
        click: () => window.webContents.copyImageAt(params.x, params.y),
      });
      menuTemplate.push({ type: "separator" });
    }

    menuTemplate.push(
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll", enabled: params.editFlags.canSelectAll },
    );

    Menu.buildFromTemplate(menuTemplate).popup({ window });
  });

  // The main window only ever shows the app. window.open / target=_blank
  // goes to the system browser (web links only); any attempt to navigate the
  // window itself away from the app is cancelled the same way, so a stray
  // link can never load a third-party page next to the preload bridge.
  window.webContents.setWindowOpenHandler(({ url }) => {
    const decision = decideMainWindowNavigation(url, getTrustedAppOrigins());
    if (decision.kind === "open-external") {
      void shell.openExternal(decision.url);
    }
    return { action: "deny" };
  });
  const guardMainFrameNavigation = (event: Electron.Event, url: string) => {
    const decision = decideMainWindowNavigation(url, getTrustedAppOrigins());
    if (decision.kind === "allow") return;
    event.preventDefault();
    if (decision.kind === "open-external") {
      void shell.openExternal(decision.url);
    } else {
      console.warn("[desktop] blocked main window navigation", { url });
    }
  };
  window.webContents.on("will-navigate", (event, url) => guardMainFrameNavigation(event, url));
  window.webContents.on("will-redirect", (details) => {
    if (!details.isMainFrame) return;
    if (!isTrustedAppUrl(details.url, getTrustedAppOrigins())) {
      details.preventDefault();
      console.warn("[desktop] blocked main window redirect", { url: details.url });
    }
  });
  // Sub-frames of the app (previews, app widgets) may show web pages and blob
  // previews, never local files or privileged/script schemes.
  // Pages in the chat live in this window and WebRTC is the one way out a page
  // policy can't close. The app has no calls of its own; panel sites are guests
  // with their own contents and keep it.
  window.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");

  window.webContents.on("will-frame-navigate", (details) => {
    if (details.isMainFrame) return;
    if (!isAllowedAppSubframeUrl(details.url)) {
      details.preventDefault();
      console.warn("[desktop] blocked sub-frame navigation", { url: details.url });
    }
  });

  // <webview> браузерной панели: гостевой контент не должен получить preload
  // или Node-доступ, а window.open/target=_blank превращаем в новую вкладку
  // встроенного браузера (через push в renderer).
  window.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.disableBlinkFeatures = withoutFedCm(webPreferences.disableBlinkFeatures);
    if (params.src && !isAllowedWebviewUrl(params.src)) {
      console.warn("[desktop] refused to attach webview", { src: params.src });
      event.preventDefault();
      return;
    }
    // The panel browser (and only it) gets our own page preload for Comment
    // and Debug (pageTools/): never a preload the page or the app asked for.
    // Its first address (checked just above) loads once Debug listens.
    getPageToolsMain().willAttachWebview(webPreferences, params);
    // The panel browser goes through Network's proxy when it is on.
    const partition = params.partition ?? (webPreferences as { partition?: string }).partition;
    if (isPageToolsPartition(partition)) {
      void getBrowserProxy().track(session.fromPartition(partition));
    }
  });
  window.webContents.on("did-attach-webview", (_event, guestContents) => {
    guardGuestSessionPermissions(guestContents.session);
    getPageToolsMain().didAttachWebview(guestContents);
    // Guests may only load web pages: no file:, chrome:, devtools:,
    // javascript:, data: or custom schemes, in any frame, even via redirect.
    // Exception: the built-in PDF viewer sub-frame (Electron 41+), never as
    // the guest's top-level page.
    const guardGuestNavigation = (
      details: Electron.Event<{ url: string; isMainFrame: boolean }>,
      kind: "navigate" | "redirect",
    ) => {
      if (!details.isMainFrame && isBuiltinPdfViewerFrameUrl(details.url)) return;
      if (!isAllowedWebviewUrl(details.url)) {
        details.preventDefault();
        console.warn(`[desktop] blocked webview ${kind}`, { url: details.url });
      }
    };
    guestContents.on("will-frame-navigate", (details) => guardGuestNavigation(details, "navigate"));
    guestContents.on("will-redirect", (details) => guardGuestNavigation(details, "redirect"));
    guestContents.on("will-navigate", (event, url) => {
      if (!isAllowedWebviewUrl(url)) {
        event.preventDefault();
      }
    });
    // Sign-in popups ("Continue with Google") open as a child window in the
    // same session so window.opener survives; other new windows become panel
    // tabs. Nothing opens without a click or key press (browserPopups.ts).
    // Clicks inside cross-site frames (the Google button is one) reach only
    // before-mouse-event; keys reach before-input-event; input-event also
    // sees the agent's sendInputEvent clicks.
    const activation = createUserActivationTracker();
    guestContents.on("input-event", (_event, input) => activation.onInput(input.type));
    guestContents.on("before-mouse-event", (_event, mouse) => activation.onInput(mouse.type));
    guestContents.on("before-input-event", (_event, input) => activation.onInput(input.type));
    guestContents.setWindowOpenHandler((details) => {
      const decision = decideGuestWindowOpen(
        {
          url: details.url,
          disposition: details.disposition,
          hasPostBody: details.postBody !== undefined,
        },
        activation.isActive(),
      );
      if (decision.kind === "popup") {
        return {
          action: "allow",
          overrideBrowserWindowOptions: popupWindowOptions(window),
        };
      }
      if (decision.kind === "tab" && !window.isDestroyed()) {
        window.webContents.send(BROWSER_OPEN_URL_CHANNEL, decision.url);
      } else if (decision.kind === "deny") {
        console.warn("[desktop] blocked webview popup", {
          url: details.url,
          disposition: details.disposition,
        });
      }
      return { action: "deny" };
    });
    const popups = new Set<BrowserWindow>();
    guestContents.on("did-create-window", (popup) => {
      popups.add(popup);
      popup.once("closed", () => popups.delete(popup));
      const popupContents = popup.webContents;
      // No popups from the popup itself; its links open as panel tabs.
      popupContents.setWindowOpenHandler(({ url }) => {
        const safeUrl = toHttpUrl(url);
        if (safeUrl && !window.isDestroyed()) {
          window.webContents.send(BROWSER_OPEN_URL_CHANNEL, safeUrl);
        }
        return { action: "deny" };
      });
      popupContents.on("will-frame-navigate", (details) =>
        guardGuestNavigation(details, "navigate"),
      );
      popupContents.on("will-redirect", (details) => guardGuestNavigation(details, "redirect"));
    });
    // A popup lives as long as the panel page that opened it.
    guestContents.once("destroyed", () => {
      for (const popup of popups) if (!popup.isDestroyed()) popup.close();
    });
  });

  window.on("page-title-updated", (event) => {
    event.preventDefault();
    window.setTitle(APP_DISPLAY_NAME);
  });

  const emitFullscreenState = (isFullscreen: boolean) => {
    if (window.isDestroyed()) return;
    window.webContents.send(WINDOW_FULLSCREEN_STATE_CHANNEL, isFullscreen);
  };
  const logRendererSnapshot = (reason: string) => {
    if (window.isDestroyed()) return;
    void window.webContents
      .executeJavaScript(
        `(() => ({
          location: window.location.href,
          title: document.title,
          bodyTextLength: document.body?.innerText?.trim()?.length ?? 0,
          bodyChildCount: document.body?.children?.length ?? 0,
          rootTextLength: document.querySelector("#root")?.textContent?.trim()?.length ?? 0,
          rootChildCount: document.querySelector("#root")?.children?.length ?? 0,
          bootShellExists: Boolean(document.querySelector("#boot-shell")),
          hasNativeApi: Boolean(window.nativeApi),
          hasDesktopBridge: Boolean(window.desktopBridge),
        }))()`,
        true,
      )
      .then((snapshot) => {
        console.info("[desktop] renderer snapshot", { reason, snapshot });
      })
      .catch((error: unknown) => {
        console.error("[desktop] renderer snapshot failed", {
          reason,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };
  let revealRequested = false;
  const revealWhenRendererHasContent = (reason: string) => {
    if (revealRequested || window.isDestroyed()) return;
    revealRequested = true;
    const startedAt = Date.now();
    const timeoutMs = 10_000;
    const pollMs = 100;

    const poll = () => {
      if (window.isDestroyed()) return;
      void window.webContents
        .executeJavaScript(
          `(() => {
            // The splash lies over #root now (index.html), not inside it.
            if (document.getElementById("boot-shell")) return true;
            const root = document.querySelector("#root");
            return Boolean(root && (root.children.length > 0 || (root.textContent ?? "").trim().length > 0));
          })()`,
          true,
        )
        .then((hasContent) => {
          if (hasContent === true) {
            logRendererSnapshot(`${reason}:content-ready`);
            revealWindow(window);
            onUiContentReady();
            return;
          }

          if (Date.now() - startedAt >= timeoutMs) {
            logRendererSnapshot(`${reason}:content-timeout`);
            revealWindow(window);
            return;
          }

          setTimeout(poll, pollMs).unref();
        })
        .catch((error: unknown) => {
          if (Date.now() - startedAt >= timeoutMs) {
            console.error("[desktop] renderer content wait failed", {
              reason,
              error: error instanceof Error ? error.message : String(error),
            });
            revealWindow(window);
            return;
          }

          setTimeout(poll, pollMs).unref();
        });
    };

    poll();
  };
  window.on("enter-full-screen", () => emitFullscreenState(true));
  window.on("leave-full-screen", () => emitFullscreenState(false));
  window.once("ready-to-show", () => {
    console.info("[desktop] main window ready-to-show", { url: window.webContents.getURL() });
  });
  window.webContents.on("dom-ready", () => {
    console.info("[desktop] main window dom-ready", { url: window.webContents.getURL() });
    logRendererSnapshot("dom-ready");
  });
  window.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) onUiMainFrameNavigation();
  });
  window.webContents.on("did-finish-load", () => {
    window.setTitle(APP_DISPLAY_NAME);
    emitUpdateState();
    console.info("[desktop] main window did-finish-load", { url: window.webContents.getURL() });
    confirmUno2Launch(window);
    logRendererSnapshot("did-finish-load");
    revealWhenRendererHasContent("did-finish-load");
    watchUiMount(window);
  });
  window.webContents.on("console-message", (event) => {
    const details = event as Electron.Event<Electron.WebContentsConsoleMessageEventParams>;
    console.info("[desktop] renderer console", {
      level: details.level,
      message: details.message,
      line: details.lineNumber,
      sourceId: details.sourceId,
    });
  });
  window.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      console.error("[desktop] main window failed to load", {
        errorCode,
        errorDescription,
        validatedUrl,
      });
    },
  );
  // Renderer crash (usually V8 OOM on long sessions) recovery: reload after a
  // short delay, at most RENDERER_RECOVERY_MAX_ATTEMPTS times per rolling
  // window so a renderer that dies on boot cannot reload-loop forever. Without
  // a reload the person stares at a dead white window while agents keep
  // running; the renderer rehydrates from the backend, which is unaffected.
  // Upstream t3code 36caf34c68.
  let rendererRecoveryTimestamps: number[] = [];
  window.webContents.on("render-process-gone", (_event, details) => {
    const recoverable =
      details.reason === "crashed" ||
      details.reason === "oom" ||
      details.reason === "abnormal-exit";
    if (recoverable && uno2Lifetime && uno2Switch.launchPending() && !modeRestart.closing()) {
      failUno2Launch("The Uno Work 2.0 window crashed during startup.");
      return;
    }
    const now = Date.now();
    rendererRecoveryTimestamps = rendererRecoveryTimestamps.filter(
      (timestamp) => now - timestamp < RENDERER_RECOVERY_WINDOW_MS,
    );
    const shouldRecover =
      recoverable &&
      !window.isDestroyed() &&
      rendererRecoveryTimestamps.length < RENDERER_RECOVERY_MAX_ATTEMPTS;
    console.error("[desktop] main window renderer process gone", {
      ...details,
      recovering: shouldRecover,
    });
    if (!shouldRecover) {
      return;
    }
    rendererRecoveryTimestamps.push(now);
    setTimeout(() => {
      if (window.isDestroyed()) {
        return;
      }
      void window.loadURL(resolveMainWindowTargetUrl());
    }, RENDERER_RECOVERY_RELOAD_DELAY_MS);
  });

  if (isDevelopment) {
    void window.loadURL(resolveMainWindowTargetUrl());
    window.webContents.openDevTools({ mode: "detach" });
  } else {
    void window.loadURL(resolveMainWindowTargetUrl());
  }

  window.on("closed", () => {
    desktopSshEnvironmentBridge.cancelPendingPasswordPrompts(
      "SSH authentication was cancelled because the app window closed.",
    );
    if (mainWindow === window) {
      mainWindow = null;
    }
  });

  return window;
}

// Override Electron's userData path before the `ready` event so that
// Chromium session data uses a filesystem-friendly directory name.
// Must be called synchronously at the top level — before `app.whenReady()`.
app.setPath("userData", resolveUserDataPath());

configureAppIdentity();
configureDevRemoteDebugging();

// Prompt links (`uno-work://new?prompt=…`, macOS): a link only opens a new
// chat with the text in its box. Only that route gets through; a link that
// came before the window is taken by the page when it is ready.
let pendingPromptLinkPath: string | null = null;

function openPromptLink(url: string): void {
  const appPath = promptLinkAppPath(url);
  if (appPath === null) return;
  const window = getNonSummonWindow();
  if (!window || window.webContents.isLoading()) {
    pendingPromptLinkPath = appPath;
    return;
  }
  revealWindow(window);
  window.webContents.send(PROMPT_LINK_CHANNEL, appPath);
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  openPromptLink(url);
});

async function bootstrap(): Promise<void> {
  writeDesktopLogHeader("bootstrap start");
  const previousPort = restartPort(process.argv.slice(1));
  const configuredBackendPort = previousPort
    ? undefined
    : resolveConfiguredDesktopBackendPort(process.env.T3CODE_PORT);
  if (isDevelopment && !previousPort && configuredBackendPort === undefined) {
    throw new Error("T3CODE_PORT is required in desktop development.");
  }

  backendPort =
    configuredBackendPort ??
    (await resolveModeRestartPort(previousPort, {
      host: DESKTOP_LOOPBACK_HOST,
      requiredHosts: DESKTOP_REQUIRED_PORT_PROBE_HOSTS,
    }));
  if (desktopSettings.windowFirst && uno2Switch.running && !isDevelopment) {
    backendPort = await carryDraftsToPort(backendPort, configuredBackendPort === undefined);
  }
  writeDesktopLogHeader(
    configuredBackendPort === undefined
      ? `selected available backend port=${backendPort}`
      : `using configured backend port port=${backendPort}`,
  );
  backendBootstrapToken = Crypto.randomBytes(24).toString("hex");
  if (desktopSettings.serverExposureMode !== DEFAULT_DESKTOP_SETTINGS.serverExposureMode) {
    writeDesktopLogHeader(
      `bootstrap restoring persisted server exposure mode mode=${desktopSettings.serverExposureMode}`,
    );
  }
  const serverExposureState = await applyDesktopServerExposureMode(
    desktopSettings.serverExposureMode,
    {
      persist: desktopSettings.serverExposureMode !== DEFAULT_DESKTOP_SETTINGS.serverExposureMode,
    },
  );
  writeDesktopLogHeader(`bootstrap resolved backend endpoint baseUrl=${backendHttpUrl}`);
  if (serverExposureState.endpointUrl) {
    writeDesktopLogHeader(
      `bootstrap enabled network access endpointUrl=${serverExposureState.endpointUrl}`,
    );
  } else if (desktopSettings.serverExposureMode === "network-accessible") {
    writeDesktopLogHeader(
      "bootstrap fell back to local-only because no advertised network host was available",
    );
  }

  registerIpcHandlers();
  writeDesktopLogHeader("bootstrap ipc handlers registered");
  if (uno2Switch.running) {
    uno2Switch.beginLaunch();
    await startWindowFirst();
    if (!windowFirst) {
      launchTimer = setTimeout(
        () => failUno2Launch(UNO2_TOO_SLOW_REASON),
        UNO2_COLD_START_TIMEOUT_MS,
      );
    }
    void uno2Switch.verify();
    startUno2Backend();
    if (!uno2Lifetime) return;
  } else {
    startBackend();
  }
  writeDesktopLogHeader("bootstrap backend start requested");
  void ensureUnoCodeInstalled();
  if (windowFirst) mainWindow ??= createWindow();
  else ensureInitialBackendWindowOpen();
}

// Network's proxy asks the panel browser for its bridge's login (407): answer
// it for the bridge only (browserProxy.ts); every other prompt stays as it was.
app.on("login", (event, _webContents, _details, authInfo, callback) => {
  const login = browserProxy?.loginFor(authInfo) ?? null;
  if (login === null) return;
  event.preventDefault();
  callback(login.username, login.password);
});

function flushUnsavedDraftsBeforeQuit(): Promise<void> {
  if (quitDraftFlushCompleted) {
    return Promise.resolve();
  }
  if (quitDraftFlushInFlight) {
    return quitDraftFlushInFlight;
  }
  quitDraftFlushInFlight = flushWindowsBeforeQuit({
    windows: BrowserWindow.getAllWindows(),
    ipcMain,
    timeoutMs: QUIT_DRAFT_FLUSH_TIMEOUT_MS,
    isTrustedSender: (event) => isTrustedIpcSender(event as Electron.IpcMainEvent),
  })
    .then((result) => {
      if (result.totalWindows > 0) {
        writeDesktopLogHeader(
          `quit draft flush finished acknowledged=${result.acknowledgedWindows}/${result.totalWindows} timedOut=${result.timedOut} durationMs=${result.durationMs}`,
        );
      }
    })
    .catch((error) => {
      console.warn("[desktop] quit draft flush failed", error);
    })
    .finally(() => {
      quitDraftFlushCompleted = true;
      quitDraftFlushInFlight = null;
    });
  return quitDraftFlushInFlight;
}

app.on("before-quit", (event) => {
  if (!isQuitting && !quitDraftFlushCompleted && uno2Switch?.running) {
    const hasLiveWindows = BrowserWindow.getAllWindows().some(isLiveFlushableWindow);
    if (hasLiveWindows) {
      event.preventDefault();
      if (!quitDraftFlushInFlight) {
        writeDesktopLogHeader("before-quit deferred for unsaved draft flush");
        void flushUnsavedDraftsBeforeQuit().finally(() => {
          if (!isQuitting && !updateInstallInFlight) app.quit();
        });
      }
      return;
    }
    quitDraftFlushCompleted = true;
  }

  if (modeRestart.beginClose()) {
    queueMicrotask(() => {
      if (event.defaultPrevented) cancelModeRestart();
    });
    return;
  }
  summon?.dispose();
  browserProxy?.dispose();
  isQuitting = true;
  updateInstallInFlight = false;
  writeDesktopLogHeader("before-quit received");
  clearUpdatePollTimer();
  clearUnoCodeRetryTimer();
  cancelBackendReadinessWait();
  stopBackend();
  void desktopSshEnvironmentBridge.dispose().catch(() => undefined);
  restoreStdIoCapture?.();
});

app.on("will-quit", (event) => {
  finishCleanLaunch();
  if (!modeRestart.closing()) return;
  event.preventDefault();
  if (isQuitting) return;
  isQuitting = true;
  clearUpdatePollTimer();
  clearUnoCodeRetryTimer();
  summon?.dispose();
  browserProxy?.dispose();
  void modeRestart
    .finish(
      async () => {
        noteDesktopRestart(STATE_DIR);
        const confirmed = await stopBackendAndWaitForExit();
        await desktopSshEnvironmentBridge.dispose().catch(() => undefined);
        return confirmed;
      },
      (args) => app.relaunch({ args }),
    )
    .then(() => {
      restoreStdIoCapture?.();
      app.exit(0);
    })
    .catch((error) => {
      dialog.showErrorBox("Uno Work could not restart", formatErrorMessage(error));
      app.exit(1);
    });
});

app.on("browser-window-created", (_event, win) => {
  win.webContents.on("will-prevent-unload", () => {
    if (modeRestart.closing()) cancelModeRestart();
  });
  win.on("close", (event) => {
    if (!modeRestart.closing()) return;
    queueMicrotask(() => {
      if (event.defaultPrevented) cancelModeRestart();
    });
  });
  win.on("session-end", finishCleanShutdown);
});

function finishCleanShutdown(): void {
  cancelModeRestart();
  finishCleanLaunch();
}

// When the user returns to the app (focus) or the network recovers, give a
// stalled transient install an immediate nudge rather than waiting for the
// backoff timer.
app.on("browser-window-focus", () => {
  retryUnoCodeIfTransientlyFailed("window-focus");
  // Keyboard monitoring allowed in System Settings meanwhile: hold-to-talk without a restart.
  summon?.onAppFocus();
});

app
  .whenReady()
  .then(() => {
    writeDesktopLogHeader("app ready");
    configureAppIdentity();
    initializeDesktopMode();
    configureApplicationMenu();
    registerDesktopProtocol();
    configureAutoUpdater();
    configureScreenRecording();

    // Waking from sleep should retry dead ssh tunnels immediately instead of
    // waiting out whatever backoff delay their supervisors were sleeping on.
    powerMonitor.on("shutdown", finishCleanShutdown);
    powerMonitor.on("resume", () => {
      desktopSshEnvironmentBridge.notifySystemResume();
      void windowFirst?.hands.check({ woke: true });
    });
    // Closing the lid / system sleep: let the renderer run optional cloud
    // auto-offload for active local chats (off by default in Settings).
    powerMonitor.on("suspend", () => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send("desktop:system-suspend");
        }
      }
    });
    void bootstrap().catch((error) => {
      if (isBackendReadinessAborted(error) && isQuitting) {
        return;
      }
      if (uno2Lifetime) {
        failUno2Launch("Uno Work 2.0 could not start.");
        return;
      }
      handleFatalStartupError("bootstrap", error);
    });

    app.on("activate", () => {
      // No address for a window yet; it opens by itself in a moment.
      if (carryingDrafts) return;
      retryUnoCodeIfTransientlyFailed("app-activate");
      const existingWindow = getNonSummonWindow();
      if (existingWindow) {
        revealWindow(existingWindow);
        return;
      }
      if (uno2Lifetime && (windowFirst || !launchTimer)) mainWindow = createWindow();
      else ensureInitialBackendWindowOpen();
    });
  })
  .catch((error) => {
    handleFatalStartupError("whenReady", error);
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" && !isQuitting && !modeRestart.closing()) {
    app.quit();
  }
});

if (process.platform !== "win32") {
  process.on("SIGINT", () => {
    if (isQuitting) return;
    finishCleanShutdown();
    isQuitting = true;
    writeDesktopLogHeader("SIGINT received");
    summon?.dispose();
    clearUpdatePollTimer();
    cancelBackendReadinessWait();
    stopBackend();
    void desktopSshEnvironmentBridge.dispose().catch(() => undefined);
    restoreStdIoCapture?.();
    app.quit();
  });

  process.on("SIGTERM", () => {
    if (isQuitting) return;
    finishCleanShutdown();
    isQuitting = true;
    writeDesktopLogHeader("SIGTERM received");
    summon?.dispose();
    clearUpdatePollTimer();
    stopBackend();
    void desktopSshEnvironmentBridge.dispose().catch(() => undefined);
    restoreStdIoCapture?.();
    app.quit();
  });
}

const CONNECT_HELPER_FETCH_TIMEOUT_MS = 60_000;
const CONNECT_HELPER_MAX_BYTES = 64 * 1024 * 1024;
const CONNECT_HELPER_PAIR_TIMEOUT_MS = 90_000;

async function connectHelperFetch(url: string): Promise<Response> {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(CONNECT_HELPER_FETCH_TIMEOUT_MS),
    // The console serves the install script as text to anything that isn't a browser.
    headers: { Accept: "text/plain, */*" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

/** The real computer for connectHelperInstaller.ts. */
function connectHelperDeps(): ConnectHelperDeps {
  return {
    platform: process.platform,
    arch: process.arch,
    homeDir: OS.homedir(),
    localAppData: process.env.LOCALAPPDATA,
    isRoot: typeof process.getuid === "function" && process.getuid() === 0,
    fetchText: async (url) => (await connectHelperFetch(url)).text(),
    fetchBytes: async (url) => {
      const bytes = new Uint8Array(await (await connectHelperFetch(url)).arrayBuffer());
      if (bytes.byteLength > CONNECT_HELPER_MAX_BYTES) throw new Error("too big");
      return bytes;
    },
    readFile: async (path) => {
      try {
        return await FS.promises.readFile(path, "utf8");
      } catch {
        return null;
      }
    },
    mkdirPrivate: async (path) => {
      await FS.promises.mkdir(path, { recursive: true, mode: 0o700 });
      if (process.platform !== "win32") await FS.promises.chmod(path, 0o700);
    },
    writeExecutable: async (path, bytes) => {
      const tmp = `${path}.download-${process.pid}`;
      await FS.promises.writeFile(tmp, bytes, { mode: 0o755 });
      // A running .exe can be renamed, not replaced (as install.ps1 does).
      if (process.platform === "win32") {
        await FS.promises.rename(path, `${path}.old`).catch(() => undefined);
      }
      await FS.promises.rename(tmp, path);
    },
    run: (file, args) =>
      new Promise((resolve, reject) => {
        ChildProcess.execFile(
          file,
          [...args],
          { timeout: CONNECT_HELPER_PAIR_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
          (error, stdout, stderr) => {
            const output = `${stdout}\n${stderr}`;
            if (error && typeof (error as { code?: unknown }).code !== "number") {
              // Spawning failed (ENOENT, EACCES) or the timeout killed it.
              if ((error as { killed?: boolean }).killed) resolve({ code: null, output });
              else reject(error);
              return;
            }
            resolve({ code: error ? Number((error as { code?: unknown }).code) : 0, output });
          },
        );
      }),
  };
}
