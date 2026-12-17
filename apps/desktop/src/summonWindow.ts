/**
 * Quick Bar (global summon overlay) controller for Uno Work 2.0 desktop.
 *
 * Pre-warms a hidden frameless transparent BrowserWindow on `/summon` at app
 * boot so pressing the global hotkey shows and focuses the input in < 50 ms
 * over any macOS/desktop app, without pulling the main Uno Work window forward.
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
import type {
  DesktopComputerAction,
  DesktopComputerActionResult,
  DesktopFrontmostAppInfo,
  DesktopJarvisTelemetryEntry,
  DesktopSummonCaptureMode,
  DesktopSummonCaptureResult,
  DesktopSummonEvent,
  DesktopSummonMetrics,
  DesktopSummonOpenMode,
  DesktopSummonPermissions,
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutTarget,
  DesktopSummonShortcutsConfig,
  DesktopSummonState,
  DesktopSummonVisualPayload,
} from "@t3tools/contracts";

import {
  createMacosComputerActionsController,
  isAccessibilityGranted,
} from "./macosComputerActions.ts";
import { createMacosHotkeyHelper, type NativeHotkeyMode } from "./macosHotkeyHelper.ts";
import { createTtsVoiceService } from "./ttsVoiceService.ts";

import {
  computeSummonMaxHeight,
  DUAL_MODE_HOLD_THRESHOLD_MS,
  type DualModeHotkeyDownDecision,
  finalizeSummonRegistrations,
  normalizeSummonShortcut,
  normalizeSummonShortcutsConfig,
  parseMacSystemShortcutConflicts,
  type Point,
  primaryReleaseKeyForAccelerator,
  resolveDualModeHotkeyDown,
  resolveDualModeHotkeyUp,
  resolveSummonWindowBounds,
  shortcutFromBeforeInputEvent,
  SUMMON_WINDOW_MIN_HEIGHT,
  SUMMON_WINDOW_MIN_WIDTH,
  SUMMON_WINDOW_WIDE_WIDTH,
  SUMMON_WINDOW_WIDTH,
} from "./summonShortcuts.ts";

export const SUMMON_EVENT_CHANNEL = "desktop:summon-event";
export const SUMMON_OPEN_BOT_IN_MAIN_CHANNEL = "desktop:summon-open-bot-in-main";
export const SUMMON_SHOW_VISUAL_CHANNEL = "desktop:summon-show-visual";
export const SUMMON_BOT_UPDATED_CHANNEL = "desktop:summon-bot-updated";

const MAX_LATENCY_SAMPLES = 25;
const CAPTURE_HIDE_SETTLE_MS = 35;
const CAPTURE_THUMBNAIL_SIZE = { width: 1280, height: 800 } as const;
const CAPTURE_JPEG_QUALITY = 82;

export interface SummonControllerDeps {
  readonly preloadPath: string;
  readonly getAppBaseUrl: () => string | null;
  readonly getMainWindow: () => BrowserWindow | null;
  readonly revealMainWindow: (window: BrowserWindow) => void;
  readonly openSettingsInMainWindow?: (section?: string) => void;
  readonly getAppDisplayName: () => string;
  readonly isQuitting: () => boolean;
  readonly getInitialConfig: () => DesktopSummonShortcutsConfig;
  readonly persistConfig: (config: DesktopSummonShortcutsConfig) => void;
  readonly isLocalBotsMode?: () => boolean;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

export interface SummonController {
  warmUp: () => void;
  getState: () => DesktopSummonState;
  setShortcuts: (config: DesktopSummonShortcutsConfig) => DesktopSummonState;
  open: (options?: {
    readonly botId?: string | null | undefined;
    readonly mode?: DesktopSummonOpenMode | undefined;
    readonly triggerKey?: string | undefined;
    readonly allowToggleHide?: boolean | undefined;
  }) => void;
  hide: () => void;
  resize: (height: number, width?: number) => void;
  setPinned: (pinned: boolean) => void;
  setListening: (listening: boolean) => void;
  openInMainWindow: (
    botId: string,
    options?: { readonly focus?: "chat" | "panel"; readonly keepOverlayOpen?: boolean },
  ) => void;
  showVisualInMainWindow: (payload: DesktopSummonVisualPayload) => void;
  clearAnnotations: () => void;
  openSettings: (section?: string) => void;
  notifyBotUpdated: (botId: string) => void;
  captureScreen: (mode?: DesktopSummonCaptureMode) => Promise<DesktopSummonCaptureResult>;
  openPermissionSettings: (kind: "screen" | "microphone" | "accessibility") => Promise<boolean>;
  getFrontmostApp: () => Promise<DesktopFrontmostAppInfo | null>;
  executeComputerAction: (action: DesktopComputerAction) => Promise<DesktopComputerActionResult>;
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
    const jsonText = ChildProcess.execFileSync(
      "plutil",
      ["-convert", "json", "-o", "-", "-"],
      { input: plistBuf, timeout: 1500, encoding: "utf8", maxBuffer: 2 * 1024 * 1024 },
    );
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
    if (typeof raw.x === "number" && Number.isFinite(raw.x) && typeof raw.y === "number" && Number.isFinite(raw.y)) {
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
    FS.writeFileSync(filePath, JSON.stringify({ x: Math.round(pos.x), y: Math.round(pos.y) }), "utf8");
  } catch {
    // non-fatal
  }
}

export function createSummonController(deps: SummonControllerDeps): SummonController {
  let config: DesktopSummonShortcutsConfig = normalizeSummonShortcutsConfig(
    deps.getInitialConfig(),
  );
  let registrations: DesktopSummonRegistrationEntry[] = [];
  const registeredAccelerators = new Set<string>();
  let summonWindow: BrowserWindow | null = null;
  let loadedUrl: string | null = null;
  let currentHeight = SUMMON_WINDOW_MIN_HEIGHT;
  let currentWidth = SUMMON_WINDOW_WIDTH;
  let isPinned = false;
  let isListening = false;
  let suppressBlurUntil = 0;
  let isCapturing = false;
  let activeBotId: string | null = null;
  let pendingOpenEvent: DesktopSummonEvent | null = null;
  let lastExternalApp: DesktopFrontmostAppInfo | null = null;
  const positionFilePath = Path.join(resolveUserDataDir(), "summon-window-position.json");
  let savedWindowPosition: Point | null = readSavedWindowPosition(positionFilePath);
  let ignoreMoveEventsUntil = 0;
  let savePosTimer: ReturnType<typeof setTimeout> | null = null;
  const computerActions = createMacosComputerActionsController({ log: deps.log });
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

  const shortcutTargetMap = new Map<string, DesktopSummonShortcutTarget>();
  const electronRegisteredShortcuts = new Set<string>();
  let nativeHotkeyMode: NativeHotkeyMode = "fallback";
  let activeGesture: {
    shortcut: string;
    target: DesktopSummonShortcutTarget;
    downAt: number;
    wasVisibleSameTarget: boolean;
    startedByDown: DualModeHotkeyDownDecision;
  } | null = null;

  function resolveUserDataDir(): string {
    const t3Home = process.env["T3CODE_HOME"]?.trim();
    if (t3Home) return Path.join(t3Home, "userdata");
    return app.getPath("userData");
  }

  function clearActiveGesture(): void {
    activeGesture = null;
  }

  function sendSummonEvent(event: DesktopSummonEvent): void {
    if (!summonWindow || summonWindow.isDestroyed()) return;
    if (summonWindow.webContents.isLoadingMainFrame()) {
      if (event.type === "open") pendingOpenEvent = event;
      return;
    }
    summonWindow.webContents.send(SUMMON_EVENT_CHANNEL, event);
  }

  function triggerShortcutDown(
    rawShortcut: string,
    target: DesktopSummonShortcutTarget,
    downAt: number,
  ): void {
    const shortcut = normalizeSummonShortcut(rawShortcut);
    if (activeGesture && activeGesture.shortcut === shortcut) return;
    clearActiveGesture();

    const botId = target.kind === "bot" ? target.botId : null;
    const gesture = config.shortcutGestures?.[shortcut] ?? "smart";

    if (target.kind === "screen") {
      open({ mode: "screen", allowToggleHide: false });
      return;
    }

    const isVisible = Boolean(
      summonWindow && !summonWindow.isDestroyed() && summonWindow.isVisible(),
    );
    const sameTarget = botId === null || activeBotId === null || botId === activeBotId;
    const decision = resolveDualModeHotkeyDown({
      isVisible,
      isListening,
      sameTarget,
      gesture: target.kind === "voice" ? "listen" : gesture,
    });

    if (decision === "toggle-type") {
      open({ botId, mode: "type", allowToggleHide: true });
      return;
    }

    if (decision === "stop-and-send") {
      // Second press while listening hands-free → immediately stop and send!
      isListening = false;
      sendSummonEvent({ type: "ptt-release" });
      activeGesture = {
        shortcut,
        target,
        downAt,
        wasVisibleSameTarget: true,
        startedByDown: decision,
      };
      return;
    }

    // Dual-mode 0ms voice start: immediately reveal pill and start listening!
    isListening = true;
    isPinned = true;
    suppressBlurUntil = Date.now() + 450;

    if (!isVisible || !sameTarget) {
      open({ botId, mode: "voice", allowToggleHide: false });
    } else {
      sendSummonEvent({
        type: "ptt-start",
        triggeredAtMs: downAt,
        botId,
      });
    }

    activeGesture = {
      shortcut,
      target,
      downAt,
      wasVisibleSameTarget: isVisible && sameTarget,
      startedByDown: decision,
    };
  }

  function triggerShortcutUp(rawShortcut: string, upAt: number = Date.now()): void {
    const shortcut = normalizeSummonShortcut(rawShortcut);
    if (!activeGesture || activeGesture.shortcut !== shortcut) return;
    const finished = activeGesture;
    clearActiveGesture();

    const releaseDecision = resolveDualModeHotkeyUp({
      heldMs: Math.max(0, upAt - finished.downAt),
      startedByDown: finished.startedByDown,
      thresholdMs: DUAL_MODE_HOLD_THRESHOLD_MS,
    });

    if (releaseDecision === "release-send") {
      isListening = false;
      sendSummonEvent({ type: "ptt-release" });
      return;
    }
    if (releaseDecision === "keep-hands-free") {
      sendSummonEvent({ type: "ptt-hands-free" });
    }
  }

  function triggerShortcutCancel(rawShortcut: string): void {
    const shortcut = normalizeSummonShortcut(rawShortcut);
    if (!activeGesture || activeGesture.shortcut !== shortcut) return;
    const cancelled = activeGesture;
    clearActiveGesture();
    if (cancelled.startedByDown === "start-voice" || cancelled.startedByDown === "start-voice-hold") {
      isListening = false;
      if (!cancelled.wasVisibleSameTarget) {
        hide();
      } else {
        sendSummonEvent({ type: "hide" });
      }
    }
  }

  const nativeHotkeyHelper = createMacosHotkeyHelper({
    userDataDir: resolveUserDataDir(),
    log: deps.log,
    onModeChange: (nextMode) => {
      const prevMode = nativeHotkeyMode;
      nativeHotkeyMode = nextMode;
      if (prevMode !== nextMode) {
        applyRegistrations(config);
      }
    },
    onEvent: (ev) => {
      if (ev.type === "mouse-down") {
        if (computerActions.hasActiveAnnotations()) {
          computerActions.clearAnnotations();
        }
        return;
      }
      const shortcut = normalizeSummonShortcut(ev.shortcut);
      const target = shortcutTargetMap.get(shortcut);
      if (!target) return;
      if (ev.type === "cancel") {
        triggerShortcutCancel(shortcut);
        return;
      }
      if (ev.type === "up") {
        triggerShortcutUp(shortcut, ev.ts);
        return;
      }
      // Avoid double-triggering `down` when Electron's globalShortcut already handled this combo.
      if (electronRegisteredShortcuts.has(shortcut)) {
        return;
      }
      triggerShortcutDown(shortcut, target, ev.ts);
    },
  });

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
      appNameForPermissions: resolveMacPermissionAppName(),
    };
  }

  function getState(): DesktopSummonState {
    return {
      shortcuts: config,
      registrations,
      metrics: metrics(),
      permissions: permissions(),
      nativeHotkeyStatus: nativeHotkeyMode,
      ttsStatus: ttsVoice.getStatus(),
      localBotsMode: deps.isLocalBotsMode?.() ?? false,
    };
  }

  function unregisterOwnShortcuts(): void {
    clearActiveGesture();
    for (const accelerator of registeredAccelerators) {
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        // ignore unregister errors during teardown
      }
    }
    registeredAccelerators.clear();
    electronRegisteredShortcuts.clear();
    shortcutTargetMap.clear();
  }

  function applyRegistrations(nextConfig: DesktopSummonShortcutsConfig): void {
    unregisterOwnShortcuts();
    config = normalizeSummonShortcutsConfig(nextConfig);
    const systemConflicts = readMacSystemShortcutConflicts();
    const nativeShortcuts: string[] = [];

    registrations = finalizeSummonRegistrations(
      config,
      (accelerator, target) => {
        const isNativeOnly = accelerator.startsWith("Native:");
        const rawShortcut = isNativeOnly
          ? accelerator.slice("Native:".length)
          : (() => {
              if (target.kind === "toggle") return config.toggleShortcut;
              if (target.kind === "voice") return config.voiceShortcut;
              if (target.kind === "screen") return config.screenShortcut;
              const list = config.botShortcuts[target.botId];
              if (Array.isArray(list)) return list[target.index ?? 0] ?? "";
              return typeof list === "string" ? list : "";
            })();
        const normShortcut = normalizeSummonShortcut(rawShortcut);
        if (!normShortcut) return false;

        if (isNativeOnly) {
          if (process.platform !== "darwin") return false;
          shortcutTargetMap.set(normShortcut, target);
          nativeShortcuts.push(normShortcut);
          return true;
        }

        // When CGEventTap active tap is running, handle combos natively for true down/up & swallow.
        if (nativeHotkeyMode === "active-tap") {
          shortcutTargetMap.set(normShortcut, target);
          nativeShortcuts.push(normShortcut);
          return true;
        }

        // Otherwise register combo with Electron globalShortcut (swallows keystroke cleanly)
        // AND also track physical key-up in the native macOS global monitor for hold-to-talk!
        try {
          const ok = globalShortcut.register(accelerator, () => {
            if (nativeHotkeyMode === "global-monitor") {
              triggerShortcutDown(normShortcut, target, Date.now());
              return;
            }
            const triggerKey = primaryReleaseKeyForAccelerator(accelerator);
            if (target.kind === "toggle") {
              open({ mode: "type", allowToggleHide: true, triggerKey });
            } else if (target.kind === "voice") {
              open({ mode: "voice", allowToggleHide: false, triggerKey });
            } else if (target.kind === "screen") {
              open({ mode: "screen", allowToggleHide: false, triggerKey });
            } else {
              open({
                botId: target.botId,
                mode: "type",
                allowToggleHide: true,
                triggerKey,
                holdToTalkArmed: true,
              });
            }
          });
          if (ok) {
            registeredAccelerators.add(accelerator);
            electronRegisteredShortcuts.add(normShortcut);
            shortcutTargetMap.set(normShortcut, target);
            nativeShortcuts.push(normShortcut);
          } else {
            deps.log("[desktop] summon shortcut conflict with OS/app", {
              accelerator,
              target,
            });
          }
          return ok;
        } catch (error) {
          deps.log("[desktop] summon shortcut registration threw", {
            accelerator,
            error: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      },
      process.platform,
      systemConflicts,
    );

    nativeHotkeyHelper.setShortcuts(nativeShortcuts);
  }

  function summonRouteUrl(): string | null {
    const base = deps.getAppBaseUrl();
    if (!base) return null;
    // Desktop renderer uses TanStack Router hash history (`createHashHistory`).
    return `${base.replace(/\/+$/, "")}/#/summon`;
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

    // Forward key-up events (including modifier releases like Alt/Control on macOS)
    // so push-to-talk works cleanly even when the key was initially pressed in another app.
    // Also clear any active hotkey gesture immediately on Escape so releasing a held key
    // after pressing Esc can never trigger `ptt-release` and send a cancelled recording!
    win.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        clearActiveGesture();
        computerActions.clearAnnotations();
        return;
      }
      // When Accessibility is off (`global-monitor` / `fallback`), macOS NSEvent global monitor
      // does not fire while our own Quick Bar window has focus. Mirror registered bare-modifier
      // and combo shortcuts here so hold-to-talk release and 2nd-tap hands-free stop always work!
      if (nativeHotkeyMode !== "active-tap") {
        const matchedShortcut = shortcutFromBeforeInputEvent({
          code: input.code,
          key: input.key,
          alt: input.alt,
          control: input.control,
          meta: input.meta,
          shift: input.shift,
        });
        if (matchedShortcut) {
          const target = shortcutTargetMap.get(matchedShortcut);
          if (target) {
            if (input.type === "keyDown" && !input.isAutoRepeat) {
              triggerShortcutDown(matchedShortcut, target, Date.now());
              if (!matchedShortcut.startsWith("right-") && !matchedShortcut.startsWith("left-")) {
                event.preventDefault();
              }
              return;
            }
            if (input.type === "keyUp") {
              triggerShortcutUp(matchedShortcut, Date.now());
              return;
            }
          }
        }
      }
      if (input.type !== "keyUp") return;
      const keyToken =
        input.code && input.code.startsWith("Numpad")
          ? input.code
          : input.key === "Alt" ||
              input.key === "Control" ||
              input.key === "Shift" ||
              input.key === "Meta" ||
              input.key === " " ||
              /^F([1-9]|1[0-9]|2[0-4])$/.test(input.key) ||
              input.key === "Home" ||
              input.key === "End" ||
              input.key === "PageUp" ||
              input.key === "PageDown" ||
              input.key === "Insert" ||
              input.key === "PrintScreen" ||
              input.key === "ScrollLock"
            ? input.key
            : null;
      if (keyToken && !win.isDestroyed()) {
        win.webContents.send(SUMMON_EVENT_CHANNEL, {
          type: "ptt-key-up",
          key: keyToken,
        } satisfies DesktopSummonEvent);
      }
    });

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
    clearActiveGesture();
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
  }

  function open(options?: {
    readonly botId?: string | null | undefined;
    readonly mode?: DesktopSummonOpenMode | undefined;
    readonly triggerKey?: string | undefined;
    readonly holdToTalkArmed?: boolean | undefined;
    readonly allowToggleHide?: boolean | undefined;
  }): void {
    const mode = options?.mode ?? "type";
    const requestedBotId = options?.botId ?? null;
    const triggeredAtMs = Date.now();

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
      isPinned = true;
    }
    suppressBlurUntil = Date.now() + 450;

    // Capture the external frontmost macOS app in the background right as Quick Bar opens
    // (never blocks win.show(), so summon latency stays under ~20 ms).
    if (!win.isVisible()) {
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

    positionForOpen(win, currentHeight);
    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    win.setOpacity(1);
    win.show();
    win.focus();
    win.webContents.focus();

    const event: DesktopSummonEvent = {
      type: "open",
      mode,
      botId: requestedBotId,
      triggeredAtMs,
      ...(options?.triggerKey ? { triggerKey: options.triggerKey } : {}),
      ...(options?.holdToTalkArmed ? { holdToTalkArmed: true } : {}),
    };

    if (win.webContents.isLoadingMainFrame()) {
      pendingOpenEvent = event;
    } else {
      win.webContents.send(SUMMON_EVENT_CHANNEL, event);
    }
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

  function setListening(listening: boolean): void {
    isListening = listening;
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
    mode: DesktopSummonCaptureMode = "window",
  ): Promise<DesktopSummonCaptureResult> {
    if (process.platform === "darwin") {
      const status = readPermissionStatus("screen");
      if (status === "denied" || status === "restricted") {
        const permApp = resolveMacPermissionAppName();
        return {
          ok: false,
          reason: "permission-denied",
          message: `Чтобы видеть экран, включи запись экрана для ${permApp} в настройках macOS.`,
        };
      }
    }

    const win = summonWindow && !summonWindow.isDestroyed() ? summonWindow : null;
    const wasVisible = Boolean(win?.isVisible());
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
          message: `macOS закрыла снимок экрана. Включи запись экрана для ${permApp} в настройках macOS и попробуй снова.`,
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
        if (wasVisible) {
          win.show();
          win.focus();
          win.webContents.focus();
        }
      }
      isCapturing = false;
    }
  }

  async function openPermissionSettings(
    kind: "screen" | "microphone" | "accessibility",
  ): Promise<boolean> {
    if (process.platform === "darwin") {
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
      const pane =
        kind === "screen"
          ? "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"
          : kind === "accessibility"
            ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
            : "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone";
      await shell.openExternal(pane);
      return true;
    }
    return false;
  }

  async function getFrontmostApp(): Promise<DesktopFrontmostAppInfo | null> {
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
  ): Promise<DesktopComputerActionResult> {
    return await computerActions.execute(action, {
      fallbackAppName: lastExternalApp?.appName,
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
    nativeHotkeyHelper.start();
    applyRegistrations(config);
    ensureWindow();
  }

  function setShortcuts(nextConfig: DesktopSummonShortcutsConfig): DesktopSummonState {
    const normalized = normalizeSummonShortcutsConfig(nextConfig);
    deps.persistConfig(normalized);
    applyRegistrations(normalized);
    return getState();
  }

  function isSummonWindow(window: BrowserWindow): boolean {
    return summonWindow !== null && summonWindow === window;
  }

  function dispose(): void {
    if (savePosTimer) {
      clearTimeout(savePosTimer);
      savePosTimer = null;
      if (savedWindowPosition) {
        writeSavedWindowPosition(positionFilePath, savedWindowPosition);
      }
    }
    clearActiveGesture();
    nativeHotkeyHelper.dispose();
    ttsVoice.dispose();
    computerActions.dispose();
    unregisterOwnShortcuts();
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
    openInMainWindow,
    showVisualInMainWindow,
    clearAnnotations,
    openSettings,
    notifyBotUpdated,
    captureScreen,
    openPermissionSettings,
    getFrontmostApp,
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
