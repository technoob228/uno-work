/**
 * Quick Bar (global summon overlay) controller for Uno Work 2.0 desktop.
 *
 * Pre-warms a hidden frameless transparent BrowserWindow on `/summon` at app
 * boot so a global hotkey shows the bar in < 50 ms over any app, without pulling
 * the main Uno Work window forward. Talking does not take focus from the
 * person's app (the bar shows inactive; a click on it takes focus). Hotkeys
 * pressed while Uno Work itself is in front dictate into that bot's chat
 * instead (`SUMMON_WORK_DICTATION_CHANNEL`). The tap / hold gesture is decided
 * here, in `summonGesture.ts`, never in the page.
 *
 * @module summonWindow
 */
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";
import {
  app,
  BrowserWindow,
  desktopCapturer,
  globalShortcut,
  screen,
  shell,
  systemPreferences,
} from "electron";
import { looksLikeStaleScreenGrant } from "./screenGrant.ts";
import type {
  DesktopAppCommandRequest,
  DesktopAppCommandResult,
  DesktopComputerAction,
  DesktopComputerActionOptions,
  DesktopComputerActionResult,
  DesktopFrontmostAppInfo,
  DesktopJarvisTelemetryEntry,
  DesktopSummonCaptureMode,
  DesktopSummonCaptureResult,
  DesktopSummonEvent,
  DesktopSummonMetrics,
  DesktopSummonOpenMode,
  DesktopSummonPermissionKind,
  DesktopSummonPermissions,
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutsConfig,
  DesktopSummonState,
  DesktopSummonVisualPayload,
  DesktopWorkDictationCommand,
} from "@t3tools/contracts";

import {
  createMacosComputerActionsController,
  isAccessibilityGranted,
} from "./macosComputerActions.ts";
import { createMacosHotkeyHelper, type NativeHotkeyStatus } from "./macosHotkeyHelper.ts";
import type { SummonGestureCommand, SummonGestureDestination } from "./summonGesture.ts";
import { createSummonHotkeyDriver, type SummonHotkeyCommandContext } from "./summonHotkeyDriver.ts";
import {
  broadcastQuickBarShown,
  hotkeyTrigger,
  quickBarShownEvent,
  type SummonOpenTrigger,
} from "./summonShown.ts";
import { verifyRegisteredProjectRoot } from "./summonProjectRoot.ts";
import { createTtsVoiceService } from "./ttsVoiceService.ts";

import {
  computeSummonMaxHeight,
  normalizeSummonShortcutsConfig,
  parseMacSystemShortcutConflicts,
  type Point,
  resolveSummonWindowBounds,
  SUMMON_WINDOW_MIN_HEIGHT,
  SUMMON_WINDOW_MIN_WIDTH,
  SUMMON_WINDOW_WIDE_WIDTH,
  SUMMON_WINDOW_WIDTH,
} from "./summonShortcuts.ts";

export const SUMMON_EVENT_CHANNEL = "desktop:summon-event";
export const SUMMON_OPEN_BOT_IN_MAIN_CHANNEL = "desktop:summon-open-bot-in-main";
export const SUMMON_SHOW_VISUAL_CHANNEL = "desktop:summon-show-visual";
export const SUMMON_BOT_UPDATED_CHANNEL = "desktop:summon-bot-updated";
/** Main window: a bot hotkey while Uno Work is focused (dictate in that chat, no Quick Bar). */
export const SUMMON_WORK_DICTATION_CHANNEL = "desktop:summon-work-dictation";
/** Main window: run an exact command the Quick Bar heard; the answer comes back on the result channel. */
export const SUMMON_APP_COMMAND_CHANNEL = "desktop:summon-app-command";
export const SUMMON_APP_COMMAND_RESULT_CHANNEL = "desktop:summon-app-command-result";
/** The window answers in milliseconds; past this the pill sends the phrase to the brain instead. */
/** The window must take the command within this, else the phrase goes to the brain. */
const APP_COMMAND_TIMEOUT_MS = 3_000;
/** The window accepts only this long before the pill gives up (IPC is ms; a margin anyway). */
const APP_COMMAND_ACCEPT_MARGIN_MS = 500;
/** A taken command that never reports back: the pill stops waiting, the brain is not asked. */
const APP_COMMAND_RUN_LIMIT_MS = 60_000;

const MAX_LATENCY_SAMPLES = 25;
/** A pill "Run" tap counts only if a real click / key landed in the pill this recently. */
const USER_CONFIRM_INPUT_WINDOW_MS = 5_000;
const CAPTURE_HIDE_SETTLE_MS = 35;
const CAPTURE_THUMBNAIL_SIZE = { width: 1280, height: 800 } as const;
const CAPTURE_JPEG_QUALITY = 82;

export interface SummonControllerDeps {
  readonly preloadPath: string;
  readonly getAppBaseUrl: () => string | null;
  readonly getMainWindow: () => BrowserWindow | null;
  /**
   * Every Uno Work window that hears "the Quick Bar was shown" (`SUMMON_SHOWN_CHANNEL`);
   * the Quick Bar itself is always skipped. Defaults to the main window.
   */
  readonly listMainWindows?: () => readonly BrowserWindow[];
  readonly revealMainWindow: (window: BrowserWindow) => void;
  readonly openSettingsInMainWindow?: (section?: string) => void;
  readonly getAppDisplayName: () => string;
  readonly isQuitting: () => boolean;
  readonly getInitialConfig: () => DesktopSummonShortcutsConfig;
  readonly persistConfig: (config: DesktopSummonShortcutsConfig) => void;
  /** Directory of the bundled main script (`dist-electron`): the shipped key helper lives in `native/`. */
  readonly appBaseDir: string;
  readonly isLocalBotsMode?: () => boolean;
  /** A test copy next to the person's apps: no global keys at all (their keys stay theirs). */
  readonly disableGlobalHotkeys?: boolean;
  /**
   * Lists the app's registered local project directories (`projection_projects.workspace_root`)
   * so the main process verifies every selected project root before trusting it for `run_shell`.
   */
  readonly listRegisteredProjectRoots?: () => readonly string[];
  /** Overrides the computer actions controller (tests). */
  readonly createComputerActions?: typeof createMacosComputerActionsController;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

export interface SummonController {
  warmUp: () => void;
  getState: () => DesktopSummonState;
  setShortcuts: (config: DesktopSummonShortcutsConfig) => DesktopSummonState;
  open: (options?: {
    readonly botId?: string | null | undefined;
    readonly mode?: DesktopSummonOpenMode | undefined;
    readonly allowToggleHide?: boolean | undefined;
  }) => void;
  hide: () => void;
  resize: (height: number, width?: number) => void;
  setPinned: (pinned: boolean) => void;
  /** Dictation state reported by the Quick Bar ("pill") or the Uno Work window ("work"). */
  setListening: (listening: boolean, source?: SummonGestureDestination) => void;
  /** The app came to the front: pick up keyboard monitoring granted meanwhile. */
  onAppFocus: () => void;
  openInMainWindow: (
    botId: string,
    options?: { readonly focus?: "chat" | "panel"; readonly keepOverlayOpen?: boolean },
  ) => void;
  showVisualInMainWindow: (payload: DesktopSummonVisualPayload) => void;
  /** An exact command from the pill, run by the Uno Work window (spec §4.8). */
  runAppCommandInMain: (request: DesktopAppCommandRequest) => Promise<DesktopAppCommandResult>;
  /** The Uno Work window answered a `runAppCommandInMain`; ignored from any other sender. */
  resolveAppCommand: (sender: Electron.WebContents, requestId: unknown, result: unknown) => void;
  clearAnnotations: () => void;
  openSettings: (section?: string) => void;
  notifyBotUpdated: (botId: string) => void;
  captureScreen: (mode?: DesktopSummonCaptureMode) => Promise<DesktopSummonCaptureResult>;
  openPermissionSettings: (kind: DesktopSummonPermissionKind) => Promise<boolean>;
  getFrontmostApp: () => Promise<DesktopFrontmostAppInfo | null>;
  /**
   * Updates the human-selected local project folder reported by either the Quick Bar
   * or the main Uno Work window. Verified against disk and the app's registered project
   * list before trusting; unrecognized senders or unverified folders fail closed.
   */
  setProjectRoot: (projectRoot: string | null, sender?: Electron.WebContents) => string | null;
  /** Returns the currently active verified project root (pill selection, else main chat), or null. */
  getProjectRoot: () => string | null;
  executeComputerAction: (
    action: DesktopComputerAction,
    options?: DesktopComputerActionOptions & {
      /** Who asked: a "user confirmed" flag counts only from the pill window. */
      readonly sender?: Electron.WebContents;
    },
  ) => Promise<DesktopComputerActionResult>;
  cancelComputerAction: () => void;
  speak: (text: string) => boolean;
  speakStreamStart: () => string;
  speakStreamDelta: (sessionId: string, delta: string) => void;
  speakStreamFinish: (sessionId: string) => void;
  stopSpeaking: () => void;
  logTelemetry: (entry: DesktopJarvisTelemetryEntry) => void;
  reportReadyMetric: (openMs: number) => void;
  isSummonWindow: (window: BrowserWindow) => boolean;
  dispose: () => void;
}

function readMacSystemShortcutConflicts(): Map<string, string> {
  if (process.platform !== "darwin") return new Map();
  try {
    const plistBuf = ChildProcess.execFileSync(
      "defaults",
      ["export", "com.apple.symbolichotkeys", "-"],
      { timeout: 1500, maxBuffer: 2 * 1024 * 1024 },
    );
    const jsonText = ChildProcess.execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], {
      input: plistBuf,
      timeout: 1500,
      encoding: "utf8",
      maxBuffer: 2 * 1024 * 1024,
    });
    return parseMacSystemShortcutConflicts(jsonText);
  } catch {
    return new Map();
  }
}

function readPermissionStatus(kind: "screen" | "microphone"): DesktopSummonPermissions["screen"] {
  if (process.platform !== "darwin") return "granted";
  try {
    const status = systemPreferences.getMediaAccessStatus(kind);
    if (
      status === "granted" ||
      status === "denied" ||
      status === "restricted" ||
      status === "not-determined"
    ) {
      return status;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

function resolveMacPermissionAppName(): string {
  if (process.platform !== "darwin") return "Uno Work";
  if (!app.isPackaged && process.execPath.includes("Electron.app")) {
    return "Electron";
  }
  return app.getName() || "Uno Work";
}

function readSavedWindowPosition(filePath: string): Point | null {
  try {
    if (!FS.existsSync(filePath)) return null;
    const raw = JSON.parse(FS.readFileSync(filePath, "utf8")) as { x?: unknown; y?: unknown };
    if (
      typeof raw.x === "number" &&
      Number.isFinite(raw.x) &&
      typeof raw.y === "number" &&
      Number.isFinite(raw.y)
    ) {
      return { x: Math.round(raw.x), y: Math.round(raw.y) };
    }
  } catch {
    // ignore corrupt/missing position file
  }
  return null;
}

function writeSavedWindowPosition(filePath: string, pos: Point): void {
  try {
    FS.mkdirSync(Path.dirname(filePath), { recursive: true });
    FS.writeFileSync(
      filePath,
      JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }),
      "utf8",
    );
  } catch {
    // non-fatal
  }
}

export function createSummonController(deps: SummonControllerDeps): SummonController {
  let config: DesktopSummonShortcutsConfig = normalizeSummonShortcutsConfig(
    deps.getInitialConfig(),
  );
  let registrations: DesktopSummonRegistrationEntry[] = [];
  let summonWindow: BrowserWindow | null = null;
  let loadedUrl: string | null = null;
  let currentHeight = SUMMON_WINDOW_MIN_HEIGHT;
  let currentWidth = SUMMON_WINDOW_WIDTH;
  let isPinned = false;
  /** The Quick Bar page is recording right now. */
  let isListening = false;
  let suppressBlurUntil = 0;
  let isCapturing = false;
  let activeBotId: string | null = null;
  let pendingOpenEvent: DesktopSummonEvent | null = null;
  let lastExternalApp: DesktopFrontmostAppInfo | null = null;
  /** Summoned while Uno Work itself was in front: the bot hears "Uno Work", not the app before it. */
  let summonedOverWork: DesktopFrontmostAppInfo | null = null;
  /** Escape is held globally only while the bar listens without focus. */
  let escapeRegistered = false;
  const positionFilePath = Path.join(resolveUserDataDir(), "summon-window-position.json");
  let savedWindowPosition: Point | null = readSavedWindowPosition(positionFilePath);
  let ignoreMoveEventsUntil = 0;
  let savePosTimer: ReturnType<typeof setTimeout> | null = null;
  /** Verified selected project root reported by the Quick Bar window (`summonWindow`). */
  let pillProjectRoot: string | null = null;
  /** Verified selected project root reported by the main Uno Work window (`getMainWindow`). */
  let mainProjectRoot: string | null = null;

  function verifyProjectRoot(candidate: string | null | undefined): string | null {
    return verifyRegisteredProjectRoot(candidate, {
      registeredProjectRoots: deps.listRegisteredProjectRoots ?? (() => []),
    });
  }

  function getSelectedProjectRoot(): string | null {
    if (pillProjectRoot !== null) {
      const verifiedPill = verifyProjectRoot(pillProjectRoot);
      if (verifiedPill !== null) return verifiedPill;
      pillProjectRoot = null;
    }
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) {
      mainProjectRoot = null;
      return null;
    }
    if (mainProjectRoot !== null) {
      const verifiedMain = verifyProjectRoot(mainProjectRoot);
      if (verifiedMain !== null) return verifiedMain;
      mainProjectRoot = null;
    }
    return null;
  }

  function setProjectRoot(
    rawProjectRoot: string | null,
    sender?: Electron.WebContents,
  ): string | null {
    const isFromPill =
      summonWindow !== null && !summonWindow.isDestroyed() && sender === summonWindow.webContents;
    const main = deps.getMainWindow();
    const isFromMain =
      !isFromPill && main !== null && !main.isDestroyed() && sender === main.webContents;
    if (!isFromPill && !isFromMain) {
      deps.log("[desktop] ignoring setProjectRoot from unrecognized sender");
      return null;
    }

    const assign = (next: string | null): string | null => {
      if (isFromPill) pillProjectRoot = next;
      else mainProjectRoot = next;
      return next;
    };

    if (rawProjectRoot === null || rawProjectRoot.trim() === "") {
      return assign(null);
    }

    const verified = verifyProjectRoot(rawProjectRoot);
    if (!verified) {
      deps.log("[desktop] rejected unverified projectRoot", {
        source: isFromPill ? "pill" : "main",
      });
      return assign(null);
    }
    return assign(verified);
  }

  const computerActions = (deps.createComputerActions ?? createMacosComputerActionsController)({
    log: deps.log,
    getProjectRoot: getSelectedProjectRoot,
  });
  /** Last real click / key in the pill (browser-process input, not page script). */
  let lastPillInputAt = 0;
  const latencySamples: number[] = [];

  const ttsVoice = createTtsVoiceService({
    userDataDir: resolveUserDataDir(),
    getPreferredProvider: () => config.ttsProvider ?? "auto",
    getPreferredVoiceId: () => config.ttsVoiceId ?? "",
    emitAudioChunk: (chunk) => {
      sendSummonEvent({ type: "tts-audio", chunk });
    },
    log: deps.log,
  });

  function resolveUserDataDir(): string {
    const t3Home = process.env["T3CODE_HOME"]?.trim();
    if (t3Home) return Path.join(t3Home, "userdata");
    return app.getPath("userData");
  }

  function sendSummonEvent(event: DesktopSummonEvent): void {
    if (!summonWindow || summonWindow.isDestroyed()) return;
    if (summonWindow.webContents.isLoadingMainFrame()) {
      if (event.type === "open") pendingOpenEvent = event;
      return;
    }
    summonWindow.webContents.send(SUMMON_EVENT_CHANNEL, event);
  }

  function sendWorkDictation(
    action: DesktopWorkDictationCommand["action"],
    botId: string | null,
  ): void {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    main.webContents.send(SUMMON_WORK_DICTATION_CHANNEL, {
      action,
      botId,
      ts: Date.now(),
    } satisfies DesktopWorkDictationCommand);
  }

  function isSummonVisible(): boolean {
    return Boolean(summonWindow && !summonWindow.isDestroyed() && summonWindow.isVisible());
  }

  /** Where a hotkey pressed now should go: into Uno Work when its window is in front. */
  function currentDestination(): SummonGestureDestination {
    const main = deps.getMainWindow();
    return main && !main.isDestroyed() && main.isFocused() ? "work" : "pill";
  }

  function executeGestureCommand(
    command: SummonGestureCommand,
    context: SummonHotkeyCommandContext,
  ): void {
    if (command.type === "schedule-reveal") return; // the driver owns the timer
    const trigger = hotkeyTrigger(context.targetKind);
    if (command.type === "add-screen") {
      if (command.destination === "work") sendWorkDictation("add-screen", context.botId);
      else sendSummonEvent({ type: "add-screen" });
      return;
    }
    if (command.destination === "work") {
      switch (command.type) {
        // A lone modifier waits for "clean" before the chat's mic starts.
        case "start":
          if (command.reveal === "now") sendWorkDictation("start", command.botId);
          return;
        case "reveal":
          sendWorkDictation("start", context.botId);
          return;
        case "send":
          sendWorkDictation("send", context.botId);
          return;
        case "cancel":
          if (!command.neverRevealed) sendWorkDictation("cancel", context.botId);
          return;
        case "retarget":
          sendWorkDictation("retarget", command.botId);
          return;
        case "hands-free":
          sendWorkDictation("hands-free", context.botId);
          return;
        case "open-type":
          sendWorkDictation("focus", command.botId);
          return;
      }
    }
    switch (command.type) {
      case "start":
        if (command.reveal === "now") {
          open({
            botId: command.botId,
            mode: "voice",
            allowToggleHide: false,
            triggeredAtMs: command.ts,
            trigger,
            withScreen: command.withScreen,
          });
        } else {
          // Microphone at once, bar only once the press is clean (no ⌘C surprise).
          if (command.botId !== null) activeBotId = command.botId;
          isListening = true;
          ensureWindow();
          sendSummonEvent({
            type: "ptt-start",
            triggeredAtMs: command.ts,
            botId: command.botId,
            deferReveal: true,
          });
        }
        return;
      case "reveal":
        open({
          botId: context.botId,
          mode: "voice",
          allowToggleHide: false,
          trigger,
          withScreen: command.withScreen,
        });
        return;
      case "send":
        isListening = false;
        sendSummonEvent({ type: "ptt-release" });
        return;
      case "cancel":
        isListening = false;
        if (command.silent) {
          sendSummonEvent({ type: "ptt-cancel" });
          if (!command.neverRevealed) hide();
        } else {
          hide();
        }
        return;
      case "retarget":
        if (command.botId !== null) activeBotId = command.botId;
        sendSummonEvent({ type: "ptt-start", triggeredAtMs: Date.now(), botId: command.botId });
        return;
      case "hands-free":
        sendSummonEvent({ type: "ptt-hands-free" });
        return;
      case "open-type":
        open({ botId: command.botId, mode: "type", allowToggleHide: true, trigger });
        return;
    }
  }

  /** Tell the Uno Work windows the bar is up, and whether a summon key did it. */
  function announceShown(trigger: SummonOpenTrigger | undefined): void {
    const main = deps.getMainWindow();
    const windows = deps.listMainWindows?.() ?? (main ? [main] : []);
    broadcastQuickBarShown(
      windows,
      (window) => window === summonWindow,
      quickBarShownEvent(trigger, Date.now()),
    );
  }

  const hotkeys = createSummonHotkeyDriver({
    registerGlobal: (accelerator, onPress) => globalShortcut.register(accelerator, onPress),
    unregisterGlobal: (accelerator) => globalShortcut.unregister(accelerator),
    setMonitorShortcuts: (shortcuts) => nativeHotkeyHelper.setShortcuts(shortcuts),
    getDestination: currentDestination,
    execute: (command, context) => {
      executeGestureCommand(command, context);
      syncEscapeRegistration();
    },
    log: deps.log,
  });

  /** Esc cancels a listening bar that does not have focus (the person's app keeps it). */
  function syncEscapeRegistration(): void {
    const gesture = hotkeys.getState();
    const want =
      !disposed &&
      !deps.disableGlobalHotkeys &&
      gesture.phase === "listening" &&
      gesture.destination === "pill" &&
      isSummonVisible() &&
      !(summonWindow?.isFocused() ?? false);
    if (want === escapeRegistered) return;
    if (want) {
      try {
        escapeRegistered = globalShortcut.register("Escape", () => {
          hotkeys.escape();
          syncEscapeRegistration();
        });
      } catch {
        escapeRegistered = false;
      }
    } else {
      try {
        globalShortcut.unregister("Escape");
      } catch {
        // already gone
      }
      escapeRegistered = false;
    }
  }

  let disposed = false;
  let helperStatus: NativeHotkeyStatus = {
    mode: "fallback",
    inputMonitoring: false,
    accessibility: false,
  };

  const nativeHotkeyHelper = createMacosHotkeyHelper({
    userDataDir: resolveUserDataDir(),
    baseDir: deps.appBaseDir,
    log: deps.log,
    onStatus: (next) => {
      if (disposed) return;
      const monitorChanged = (next.mode === "listen-tap") !== (helperStatus.mode === "listen-tap");
      helperStatus = next;
      deps.log("[desktop] hotkey monitor", { ...next });
      if (monitorChanged) applyRegistrations(config);
    },
    onEvent: (ev) => {
      if (disposed) return;
      if (ev.type === "mouse-down") {
        if (computerActions.hasActiveAnnotations()) {
          computerActions.clearAnnotations();
        }
        hideOnClickAway(ev.x, ev.y);
        return;
      }
      hotkeys.onMonitorEvent(ev);
      syncEscapeRegistration();
    },
  });

  /** After a reply the bar goes away on a click elsewhere, unless something keeps it open. */
  function hideOnClickAway(x: number, y: number): void {
    if (!summonWindow || summonWindow.isDestroyed() || !summonWindow.isVisible()) return;
    if (isPinned || isListening || isCapturing || Date.now() < suppressBlurUntil) return;
    if (hotkeys.getState().phase === "listening") return;
    const bounds = summonWindow.getBounds();
    const inside =
      x >= bounds.x &&
      x <= bounds.x + bounds.width &&
      y >= bounds.y &&
      y <= bounds.y + bounds.height;
    if (!inside) hide();
  }

  function metrics(): DesktopSummonMetrics {
    if (latencySamples.length === 0) {
      return { lastOpenMs: null, avgOpenMs: null, sampleCount: 0 };
    }
    const sum = latencySamples.reduce((acc, value) => acc + value, 0);
    return {
      lastOpenMs: latencySamples[latencySamples.length - 1] ?? null,
      avgOpenMs: Math.round((sum / latencySamples.length) * 10) / 10,
      sampleCount: latencySamples.length,
    };
  }

  function permissions(): DesktopSummonPermissions {
    return {
      screen: readPermissionStatus("screen"),
      microphone: readPermissionStatus("microphone"),
      accessibility: isAccessibilityGranted() ? "granted" : "denied",
      inputMonitoring:
        process.platform !== "darwin"
          ? "granted"
          : helperStatus.mode === "fallback"
            ? "unavailable"
            : helperStatus.mode === "listen-tap"
              ? "granted"
              : "denied",
      appNameForPermissions: resolveMacPermissionAppName(),
    };
  }

  function getState(): DesktopSummonState {
    return {
      shortcuts: config,
      registrations,
      metrics: metrics(),
      permissions: permissions(),
      nativeHotkeyStatus: helperStatus.mode,
      ttsStatus: ttsVoice.getStatus(),
      localBotsMode: deps.isLocalBotsMode?.() ?? false,
    };
  }

  function applyRegistrations(nextConfig: DesktopSummonShortcutsConfig): void {
    if (disposed) return;
    config = normalizeSummonShortcutsConfig(nextConfig);
    registrations = hotkeys.apply(config, {
      monitorActive: helperStatus.mode === "listen-tap",
      systemConflicts: readMacSystemShortcutConflicts(),
    });
    syncEscapeRegistration();
  }

  function summonRouteUrl(): string | null {
    const base = deps.getAppBaseUrl();
    if (!base) return null;
    // Desktop renderer uses TanStack Router hash history (`createHashHistory`).
    try {
      const url = new URL(base);
      url.hash = "/summon";
      return url.toString();
    } catch {
      return `${base.replace(/\/+$/, "")}/#/summon`;
    }
  }

  function ensureWindow(): BrowserWindow | null {
    if (summonWindow && !summonWindow.isDestroyed()) {
      const targetUrl = summonRouteUrl();
      if (targetUrl && loadedUrl !== targetUrl) {
        loadedUrl = targetUrl;
        void summonWindow.loadURL(targetUrl).catch(() => undefined);
      }
      return summonWindow;
    }

    const targetUrl = summonRouteUrl();
    if (!targetUrl) return null;

    const cursorPoint = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursorPoint);
    const allWorkAreas = screen.getAllDisplays().map((d) => d.workArea);
    const bounds = resolveSummonWindowBounds(savedWindowPosition, allWorkAreas, display.workArea, {
      width: SUMMON_WINDOW_WIDTH,
      height: currentHeight,
    });

    const win = new BrowserWindow({
      // A click on the inactive pill (it shows without taking focus) acts at once.
      acceptFirstMouse: true,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      title: `${deps.getAppDisplayName()} Quick Bar`,
      webPreferences: {
        preload: deps.preloadPath,
        autoplayPolicy: "no-user-gesture-required",
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "floating");
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    } else {
      win.setAlwaysOnTop(true, "pop-up-menu");
    }

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith("https://") || url.startsWith("http://")) {
        void shell.openExternal(url);
      }
      return { action: "deny" };
    });

    // Esc inside the bar: the page cancels and hides; the gesture just ends here.
    win.webContents.on("before-input-event", (_event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        hotkeys.reset();
        computerActions.clearAnnotations();
        syncEscapeRegistration();
      }
    });

    // Real input only: page script cannot fake these, so a "user confirmed" flag from the
    // page is trusted only right after an actual tap or key press in the pill.
    win.webContents.on("input-event", (_event, input) => {
      if (
        input.type === "mouseUp" ||
        input.type === "keyUp" ||
        input.type === "rawKeyDown" ||
        input.type === "keyDown"
      ) {
        lastPillInputAt = Date.now();
      }
    });

    win.on("focus", () => syncEscapeRegistration());

    win.on("moved", () => {
      if (Date.now() < ignoreMoveEventsUntil || win.isDestroyed()) return;
      const b = win.getBounds();
      savedWindowPosition = { x: b.x, y: b.y };
      if (savePosTimer) clearTimeout(savePosTimer);
      savePosTimer = setTimeout(() => {
        savePosTimer = null;
        if (savedWindowPosition) {
          writeSavedWindowPosition(positionFilePath, savedWindowPosition);
        }
      }, 150);
    });

    win.on("blur", () => {
      if (isCapturing || isPinned || isListening || Date.now() < suppressBlurUntil) return;
      hide();
    });

    win.on("close", (event) => {
      if (deps.isQuitting()) return;
      event.preventDefault();
      hide();
    });

    win.on("closed", () => {
      if (summonWindow === win) {
        summonWindow = null;
        loadedUrl = null;
      }
    });

    win.webContents.on("did-finish-load", () => {
      deps.log("[desktop] summon window warmed", { url: targetUrl });
      if (pendingOpenEvent && !win.isDestroyed()) {
        const queued = pendingOpenEvent;
        pendingOpenEvent = null;
        win.webContents.send(SUMMON_EVENT_CHANNEL, queued);
      }
    });

    summonWindow = win;
    loadedUrl = targetUrl;
    void win.loadURL(targetUrl).catch((error: unknown) => {
      deps.log("[desktop] summon window failed to load", {
        error: error instanceof Error ? error.message : String(error),
      });
    });
    return win;
  }

  function positionForOpen(win: BrowserWindow, height: number): void {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const allWorkAreas = screen.getAllDisplays().map((d) => d.workArea);
    const bounds = resolveSummonWindowBounds(savedWindowPosition, allWorkAreas, display.workArea, {
      width: currentWidth,
      height,
    });
    ignoreMoveEventsUntil = Date.now() + 250;
    win.setBounds(bounds, false);
  }

  function hide(): void {
    hotkeys.reset();
    isPinned = false;
    isListening = false;
    stopSpeaking();
    if (!summonWindow || summonWindow.isDestroyed()) return;
    if (summonWindow.isVisible()) {
      summonWindow.webContents.send(SUMMON_EVENT_CHANNEL, {
        type: "hide",
      } satisfies DesktopSummonEvent);
      // Zero opacity before hide() eliminates macOS CoreAnimation translucent ghost frames.
      summonWindow.setOpacity(0);
      summonWindow.hide();
    }
    syncEscapeRegistration();
  }

  function open(options?: {
    readonly botId?: string | null | undefined;
    readonly mode?: DesktopSummonOpenMode | undefined;
    readonly allowToggleHide?: boolean | undefined;
    readonly triggeredAtMs?: number | undefined;
    readonly trigger?: SummonOpenTrigger | undefined;
    readonly withScreen?: boolean | undefined;
  }): void {
    const mode = options?.mode ?? "type";
    const requestedBotId = options?.botId ?? null;
    const triggeredAtMs = options?.triggeredAtMs ?? Date.now();

    const win = ensureWindow();
    if (!win) {
      deps.log("[desktop] summon open skipped — backend not ready yet");
      return;
    }

    const sameTarget =
      requestedBotId === null || activeBotId === null || requestedBotId === activeBotId;
    if (win.isVisible() && options?.allowToggleHide && mode === "type" && sameTarget) {
      computerActions.cancel();
      hide();
      return;
    }

    if (requestedBotId !== null) {
      activeBotId = requestedBotId;
    }
    if (mode === "voice") {
      isListening = true;
    }
    suppressBlurUntil = Date.now() + 450;

    if (!win.isVisible()) {
      // Every summon starts as the compact pill; the page grows it if it needs to.
      currentHeight = SUMMON_WINDOW_MIN_HEIGHT;
      currentWidth = SUMMON_WINDOW_WIDTH;
      const main = deps.getMainWindow();
      summonedOverWork =
        main && !main.isDestroyed() && main.isFocused()
          ? {
              appName: deps.getAppDisplayName(),
              windowTitle: main.getTitle(),
              capturedAt: new Date().toISOString(),
            }
          : null;
      // Read the person's app in the background (never blocks showing the bar).
      if (!summonedOverWork) {
        void computerActions
          .readFrontmostApp()
          .then((info) => {
            if (!info) return;
            const lower = info.appName.toLowerCase();
            if (lower === "electron" || lower.includes("uno work")) return;
            lastExternalApp = info;
          })
          .catch(() => undefined);
      }
    }

    positionForOpen(win, currentHeight);
    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    win.setOpacity(1);
    if (mode === "voice") {
      // Talking needs no keyboard: the person's app keeps focus (a click on the bar takes it).
      if (!win.isVisible()) win.showInactive();
    } else {
      win.show();
      win.focus();
      win.webContents.focus();
    }

    const event: DesktopSummonEvent = {
      type: "open",
      mode,
      botId: requestedBotId,
      triggeredAtMs,
      ...(options?.withScreen ? { withScreen: true } : {}),
    };

    if (win.webContents.isLoadingMainFrame()) {
      pendingOpenEvent = event;
    } else {
      win.webContents.send(SUMMON_EVENT_CHANNEL, event);
    }
    syncEscapeRegistration();
    announceShown(options?.trigger);
  }

  function resize(height: number, width?: number): void {
    if (!Number.isFinite(height)) return;
    const clampedHeight = Math.max(SUMMON_WINDOW_MIN_HEIGHT, Math.round(height));
    const clampedWidth =
      typeof width === "number" && Number.isFinite(width)
        ? Math.max(SUMMON_WINDOW_MIN_WIDTH, Math.min(SUMMON_WINDOW_WIDE_WIDTH, Math.round(width)))
        : currentWidth;
    currentHeight = clampedHeight;
    currentWidth = clampedWidth;
    if (!summonWindow || summonWindow.isDestroyed()) return;
    const current = summonWindow.getBounds();
    const display = screen.getDisplayMatching(current);
    const maxAllowed = computeSummonMaxHeight(display.workArea.height);
    const nextHeight = Math.max(SUMMON_WINDOW_MIN_HEIGHT, Math.min(clampedHeight, maxAllowed));
    const nextWidth = Math.min(clampedWidth, Math.max(320, display.workArea.width - 24));
    if (Math.abs(current.height - nextHeight) < 2 && Math.abs(current.width - nextWidth) < 2) {
      return;
    }
    const centeredX = current.x + Math.round((current.width - nextWidth) / 2);
    const minX = display.workArea.x + 8;
    const maxX = Math.max(minX, display.workArea.x + display.workArea.width - nextWidth - 8);
    const nextX = Math.round(Math.min(maxX, Math.max(minX, centeredX)));
    const maxY = Math.max(
      display.workArea.y + 8,
      display.workArea.y + display.workArea.height - nextHeight - 8,
    );
    const nextY = Math.min(current.y, maxY);
    ignoreMoveEventsUntil = Date.now() + 200;
    summonWindow.setBounds(
      {
        x: nextX,
        y: nextY,
        width: nextWidth,
        height: nextHeight,
      },
      false,
    );
  }

  function setPinned(pinned: boolean): void {
    isPinned = pinned;
  }

  function setListening(listening: boolean, source: SummonGestureDestination = "pill"): void {
    if (source === "pill") isListening = listening;
    if (!listening) hotkeys.externalStop(source);
    syncEscapeRegistration();
  }

  function onAppFocus(): void {
    if (disposed || deps.disableGlobalHotkeys) return;
    nativeHotkeyHelper.recheck();
  }

  function openInMainWindow(
    botId: string,
    options?: { readonly focus?: "chat" | "panel"; readonly keepOverlayOpen?: boolean },
  ): void {
    if (!options?.keepOverlayOpen) {
      hide();
    } else {
      suppressBlurUntil = Date.now() + 600;
    }
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    deps.revealMainWindow(main);
    if (!main.isDestroyed()) {
      main.webContents.send(SUMMON_OPEN_BOT_IN_MAIN_CHANNEL, botId);
    }
    if (options?.keepOverlayOpen && summonWindow && !summonWindow.isDestroyed()) {
      summonWindow.showInactive();
    }
  }

  function showVisualInMainWindow(payload: DesktopSummonVisualPayload): void {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    if (payload.openWork !== false) {
      suppressBlurUntil = Date.now() + 600;
      deps.revealMainWindow(main);
    }
    if (!main.isDestroyed()) {
      main.webContents.send(SUMMON_SHOW_VISUAL_CHANNEL, payload);
    }
    if (summonWindow && !summonWindow.isDestroyed() && summonWindow.isVisible()) {
      summonWindow.showInactive();
    }
  }

  const pendingAppCommands = new Map<
    string,
    { readonly accept: () => void; readonly done: (result: DesktopAppCommandResult) => void }
  >();
  let appCommandSeq = 0;

  function runAppCommandInMain(
    request: DesktopAppCommandRequest,
  ): Promise<DesktopAppCommandResult> {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return Promise.resolve({ ok: false, reason: "no-window" });
    appCommandSeq += 1;
    const requestId = `cmd-${Date.now()}-${appCommandSeq}`;
    const sentAt = Date.now();
    return new Promise<DesktopAppCommandResult>((resolve) => {
      // Not taken in time: the phrase goes to the brain (and the window will refuse it).
      let timer = setTimeout(() => {
        pendingAppCommands.delete(requestId);
        resolve({ ok: false, reason: "timeout" });
      }, APP_COMMAND_TIMEOUT_MS);
      const accept = () => {
        // Taken: from now on only the window's own result counts, however long it takes.
        clearTimeout(timer);
        timer = setTimeout(() => {
          pendingAppCommands.delete(requestId);
          resolve({ ok: true, summary: "Still working in Uno Work" });
        }, APP_COMMAND_RUN_LIMIT_MS);
      };
      const done = (result: DesktopAppCommandResult) => {
        clearTimeout(timer);
        pendingAppCommands.delete(requestId);
        if (result.ok && request.reveal && !main.isDestroyed()) {
          suppressBlurUntil = Date.now() + 600;
          deps.revealMainWindow(main);
          if (summonWindow && !summonWindow.isDestroyed() && summonWindow.isVisible()) {
            summonWindow.showInactive();
          }
        }
        resolve(result);
      };
      pendingAppCommands.set(requestId, { accept, done });
      main.webContents.send(SUMMON_APP_COMMAND_CHANNEL, {
        requestId,
        acceptBy: sentAt + APP_COMMAND_TIMEOUT_MS - APP_COMMAND_ACCEPT_MARGIN_MS,
        ...request,
      });
    });
  }

  function resolveAppCommand(sender: Electron.WebContents, requestId: unknown, raw: unknown): void {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed() || sender !== main.webContents) return;
    if (typeof requestId !== "string") return;
    const pending = pendingAppCommands.get(requestId);
    if (!pending || !raw || typeof raw !== "object") return;
    const result = raw as {
      ok?: unknown;
      summary?: unknown;
      reason?: unknown;
      message?: unknown;
      accepted?: unknown;
    };
    if (result.accepted === true) {
      pending.accept();
      return;
    }
    const done = pending.done;
    if (result.ok === true) {
      done({ ok: true, summary: typeof result.summary === "string" ? result.summary : "" });
      return;
    }
    const reason =
      result.reason === "no-handler" || result.reason === "timeout" || result.reason === "no-window"
        ? result.reason
        : "failed";
    done({
      ok: false,
      reason,
      ...(typeof result.message === "string" ? { message: result.message } : {}),
    });
  }

  function clearAnnotations(): void {
    computerActions.clearAnnotations();
  }

  function openSettings(section?: string): void {
    hide();
    const main = deps.getMainWindow();
    if (main && !main.isDestroyed()) {
      deps.revealMainWindow(main);
    }
    deps.openSettingsInMainWindow?.(section);
  }

  function notifyBotUpdated(botId: string): void {
    const main = deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    main.webContents.send(SUMMON_BOT_UPDATED_CHANNEL, botId);
  }

  async function captureScreen(
    requestedMode: DesktopSummonCaptureMode = "window",
  ): Promise<DesktopSummonCaptureResult> {
    // Called over Uno Work: the person looks at Uno Work, not at a window hidden behind it.
    const mode = summonedOverWork ? "screen" : requestedMode;
    if (process.platform === "darwin") {
      const status = readPermissionStatus("screen");
      if (status === "denied" || status === "restricted") {
        const permApp = resolveMacPermissionAppName();
        return {
          ok: false,
          reason: "permission-denied",
          message: `Screen Recording is off for ${permApp} in System Settings.`,
        };
      }
    }

    const win = summonWindow && !summonWindow.isDestroyed() ? summonWindow : null;
    const wasVisible = Boolean(win?.isVisible());
    const wasFocused = Boolean(win?.isFocused());
    isCapturing = true;
    try {
      // Hide the Quick Bar briefly so it never covers the window we are capturing.
      if (win && wasVisible) {
        win.setOpacity(0);
        await new Promise((resolve) => setTimeout(resolve, CAPTURE_HIDE_SETTLE_MS));
      }

      const appTitlePrefix = deps.getAppDisplayName().toLowerCase();
      const types: Array<"window" | "screen"> =
        mode === "window" ? ["window", "screen"] : ["screen"];
      const sources = await desktopCapturer.getSources({
        types,
        thumbnailSize: CAPTURE_THUMBNAIL_SIZE,
        fetchWindowIcons: false,
      });

      const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const screenSources = sources.filter((source) => source.id.startsWith("screen:"));
      const preferredScreen =
        screenSources.find((source) => source.display_id === String(cursorDisplay.id)) ??
        screenSources[0];

      // The switch is on, but macOS doesn't honour it (an old grant after an update): the picture
      // would be bare wallpaper, and the bot would describe that.
      if (process.platform === "darwin" && looksLikeStaleScreenGrant(sources, appTitlePrefix)) {
        const permApp = resolveMacPermissionAppName();
        return {
          ok: false,
          reason: "permission-denied",
          message: `macOS hides other windows from ${permApp}. Turn its Screen Recording off and on in System Settings, then restart it.`,
        };
      }

      let chosen = preferredScreen;
      let resolvedMode: DesktopSummonCaptureMode = "screen";

      if (mode === "window") {
        const candidateWindow = sources.find((source) => {
          if (!source.id.startsWith("window:")) return false;
          const name = source.name.trim();
          if (!name) return false;
          const lower = name.toLowerCase();
          if (lower.includes("quick bar")) return false;
          if (lower === appTitlePrefix || lower.startsWith(`${appTitlePrefix} `)) return false;
          const size = source.thumbnail.getSize();
          return size.width >= 120 && size.height >= 80;
        });
        if (candidateWindow) {
          chosen = candidateWindow;
          resolvedMode = "window";
        }
      }

      if (!chosen) {
        return {
          ok: false,
          reason: "no-source",
          message: "No visible screen or window could be captured right now.",
        };
      }

      const size = chosen.thumbnail.getSize();
      if (size.width === 0 || size.height === 0) {
        const permApp = resolveMacPermissionAppName();
        return {
          ok: false,
          reason: "permission-denied",
          message: `macOS blocked the picture. Turn Screen Recording on for ${permApp} in System Settings, then restart it.`,
        };
      }

      const jpegBuffer = chosen.thumbnail.toJPEG(CAPTURE_JPEG_QUALITY);
      if (jpegBuffer.byteLength === 0) {
        return {
          ok: false,
          reason: "failed",
          message: "Captured frame was empty.",
        };
      }

      return {
        ok: true,
        mode: resolvedMode,
        sourceTitle: chosen.name.trim() || (resolvedMode === "screen" ? "Screen" : "Active window"),
        width: size.width,
        height: size.height,
        mimeType: "image/jpeg",
        imageBase64: jpegBuffer.toString("base64"),
        capturedAt: new Date().toISOString(),
      };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const denied = /permission|denied|not authorized|screen recording/i.test(raw);
      return {
        ok: false,
        reason: denied ? "permission-denied" : "failed",
        message: denied
          ? "Allow Screen Recording for Uno Work in System Settings → Privacy & Security."
          : `Couldn't capture the screen: ${raw}`,
      };
    } finally {
      if (win && !win.isDestroyed()) {
        win.setOpacity(1);
        if (wasVisible && wasFocused) {
          win.show();
          win.focus();
          win.webContents.focus();
        } else if (wasVisible && !win.isVisible()) {
          win.showInactive();
        }
      }
      isCapturing = false;
    }
  }

  async function openPermissionSettings(kind: DesktopSummonPermissionKind): Promise<boolean> {
    if (process.platform !== "darwin") return false;
    if (kind === "microphone") {
      const status = readPermissionStatus("microphone");
      if (status === "not-determined") {
        try {
          return await systemPreferences.askForMediaAccess("microphone");
        } catch {
          // fall through to System Settings
        }
      }
    }
    if (kind === "accessibility") {
      try {
        systemPreferences.isTrustedAccessibilityClient(true);
      } catch {
        // fall through to System Settings pane
      }
    }
    if (kind === "input-monitoring") {
      // Puts the app into the Input Monitoring list (first time: macOS asks itself).
      nativeHotkeyHelper.requestPermission();
    }
    const pane =
      kind === "screen"
        ? "Privacy_ScreenCapture"
        : kind === "accessibility"
          ? "Privacy_Accessibility"
          : kind === "input-monitoring"
            ? "Privacy_ListenEvent"
            : "Privacy_Microphone";
    await shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    return true;
  }

  async function getFrontmostApp(): Promise<DesktopFrontmostAppInfo | null> {
    if (summonedOverWork) return summonedOverWork;
    const live = await computerActions.readFrontmostApp();
    if (live) {
      const lower = live.appName.toLowerCase();
      if (lower !== "electron" && !lower.includes("uno work")) {
        lastExternalApp = live;
      }
    }
    return lastExternalApp;
  }

  async function executeComputerAction(
    action: DesktopComputerAction,
    options?: DesktopComputerActionOptions & { readonly sender?: Electron.WebContents },
  ): Promise<DesktopComputerActionResult> {
    let userConfirmed = false;
    if (options?.userConfirmed === true) {
      const fromPill =
        summonWindow !== null &&
        !summonWindow.isDestroyed() &&
        options.sender === summonWindow.webContents;
      const sinceInputMs = Date.now() - lastPillInputAt;
      userConfirmed = fromPill && sinceInputMs <= USER_CONFIRM_INPUT_WINDOW_MS;
      if (!userConfirmed) {
        deps.log("[desktop] pill confirmation not trusted, asking natively", {
          fromPill,
          sinceInputMs,
        });
      }
    }
    return await computerActions.execute(action, {
      fallbackAppName: lastExternalApp?.appName,
      userConfirmed,
      projectRoot: getSelectedProjectRoot(),
    });
  }

  function cancelComputerAction(): void {
    computerActions.cancel();
    stopSpeaking();
  }

  function speak(text: string): boolean {
    return ttsVoice.speakOnce(text);
  }

  function speakStreamStart(): string {
    return ttsVoice.startStream();
  }

  function speakStreamDelta(sessionId: string, delta: string): void {
    ttsVoice.pushDelta(sessionId, delta);
  }

  function speakStreamFinish(sessionId: string): void {
    ttsVoice.finishStream(sessionId);
  }

  function stopSpeaking(): void {
    ttsVoice.stop();
    computerActions.stopSpeaking();
    sendSummonEvent({ type: "tts-stop" });
  }

  function logTelemetry(entry: DesktopJarvisTelemetryEntry): void {
    deps.log("[desktop] jarvis command telemetry", entry as unknown as Record<string, unknown>);
    try {
      const t3Home = process.env["T3CODE_HOME"]?.trim();
      const baseDir = t3Home ? Path.join(t3Home, "userdata") : app.getPath("userData");
      FS.mkdirSync(baseDir, { recursive: true });
      const telemetryFile = Path.join(baseDir, "jarvis-metrics.jsonl");
      FS.appendFileSync(telemetryFile, `${JSON.stringify(entry)}\n`, "utf8");
    } catch {
      // telemetry persistence is best-effort
    }
  }

  function reportReadyMetric(openMs: number): void {
    if (!Number.isFinite(openMs) || openMs < 0 || openMs > 30_000) return;
    const rounded = Math.round(openMs * 10) / 10;
    latencySamples.push(rounded);
    if (latencySamples.length > MAX_LATENCY_SAMPLES) {
      latencySamples.shift();
    }
    deps.log("[desktop] summon open latency", {
      openMs: rounded,
      avgOpenMs: metrics().avgOpenMs,
      samples: latencySamples.length,
    });
  }

  function warmUp(): void {
    if (disposed) return;
    if (!deps.disableGlobalHotkeys) {
      nativeHotkeyHelper.start();
      applyRegistrations(config);
    }
    ensureWindow();
  }

  function setShortcuts(nextConfig: DesktopSummonShortcutsConfig): DesktopSummonState {
    if (disposed) return getState();
    const normalized = normalizeSummonShortcutsConfig(nextConfig);
    deps.persistConfig(normalized);
    if (!deps.disableGlobalHotkeys) applyRegistrations(normalized);
    return getState();
  }

  function isSummonWindow(window: BrowserWindow): boolean {
    return summonWindow !== null && summonWindow === window;
  }

  function dispose(): void {
    disposed = true;
    if (savePosTimer) {
      clearTimeout(savePosTimer);
      savePosTimer = null;
      if (savedWindowPosition) {
        writeSavedWindowPosition(positionFilePath, savedWindowPosition);
      }
    }
    hotkeys.dispose();
    if (escapeRegistered) {
      try {
        globalShortcut.unregister("Escape");
      } catch {
        // already gone
      }
      escapeRegistered = false;
    }
    nativeHotkeyHelper.dispose();
    ttsVoice.dispose();
    computerActions.dispose();
    pillProjectRoot = null;
    mainProjectRoot = null;
    if (summonWindow && !summonWindow.isDestroyed()) {
      summonWindow.destroy();
    }
    summonWindow = null;
  }

  return {
    warmUp,
    getState,
    setShortcuts,
    open,
    hide,
    resize,
    setPinned,
    setListening,
    onAppFocus,
    openInMainWindow,
    showVisualInMainWindow,
    runAppCommandInMain,
    resolveAppCommand,
    clearAnnotations,
    openSettings,
    notifyBotUpdated,
    captureScreen,
    openPermissionSettings,
    getFrontmostApp,
    setProjectRoot,
    getProjectRoot: getSelectedProjectRoot,
    executeComputerAction,
    cancelComputerAction,
    speak,
    speakStreamStart,
    speakStreamDelta,
    speakStreamFinish,
    stopSpeaking,
    logTelemetry,
    reportReadyMetric,
    isSummonWindow,
    dispose,
  };
}
