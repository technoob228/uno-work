/**
 * Safe macOS Computer Actions for Uno Work Quick Bar (Stage 2 / Jarvis).
 *
 * Supports:
 * - Reading the frontmost macOS app & window title (non-blocking)
 * - Opening / focusing macOS apps (`open -a`, works even without Accessibility)
 * - Typing Unicode/Russian/English text into the focused field (clipboard-preserving Cmd+V)
 * - Pressing keyboard shortcuts / keys
 * - Finding & clicking named Accessibility UI elements with a visual target
 *   highlight overlay BEFORE clicking
 *
 * Safety rails:
 * - Checks Accessibility permission cleanly without crashing; reports actionable denial
 * - Shows a transparent click-through highlight box over the target before clicking
 * - Monitors mouse movement (>35px) and explicit cancel() calls during the highlight
 *   dwell so the user can abort instantly (Esc×2 or twitching the mouse)
 * - Never interpolates untrusted text into shell commands (uses `execFile` args + JXA argv)
 *
 * @module macosComputerActions
 */
import * as ChildProcess from "node:child_process";
import { promisify } from "node:util";
import { BrowserWindow, clipboard, screen, shell, systemPreferences } from "electron";
import type {
  DesktopAxNode,
  DesktopComputerAction,
  DesktopComputerActionResult,
  DesktopFrontmostAppInfo,
} from "@t3tools/contracts";

const execFileAsync = promisify(ChildProcess.execFile);

const HIGHLIGHT_DWELL_MS = 400;
const EMERGENCY_MOUSE_DELTA_PX = 20;
const MOUSE_POLL_INTERVAL_MS = 25;
const OSASCRIPT_TIMEOUT_MS = 5_000;
const MAX_AX_NODES = 300;

const APP_ALIASES: Readonly<Record<string, string>> = {
  safari: "Safari",
  сафари: "Safari",
  chrome: "Google Chrome",
  "google chrome": "Google Chrome",
  хром: "Google Chrome",
  "гугл хром": "Google Chrome",
  telegram: "Telegram",
  телеграм: "Telegram",
  телега: "Telegram",
  тг: "Telegram",
  notes: "Notes",
  заметки: "Notes",
  terminal: "Terminal",
  терминал: "Terminal",
  iterm: "iTerm",
  iterm2: "iTerm",
  finder: "Finder",
  файндер: "Finder",
  mail: "Mail",
  почта: "Mail",
  calendar: "Calendar",
  календарь: "Calendar",
  slack: "Slack",
  слак: "Slack",
  settings: "System Settings",
  "system settings": "System Settings",
  настройки: "System Settings",
  "системные настройки": "System Settings",
  vscode: "Visual Studio Code",
  "vs code": "Visual Studio Code",
  code: "Visual Studio Code",
  вскод: "Visual Studio Code",
  cursor: "Cursor",
  курсор: "Cursor",
  figma: "Figma",
  фигма: "Figma",
  notion: "Notion",
  ноушн: "Notion",
  spotify: "Spotify",
  спотифай: "Spotify",
  discord: "Discord",
  дискорд: "Discord",
  messages: "Messages",
  сообщения: "Messages",
  music: "Music",
  музыка: "Music",
  preview: "Preview",
  просмотр: "Preview",
  arc: "Arc",
  арк: "Arc",
  linear: "Linear",
  whatsapp: "WhatsApp",
  ватсап: "WhatsApp",
};

const KEY_CODES: Readonly<Record<string, number>> = {
  return: 36,
  enter: 36,
  tab: 48,
  space: 49,
  delete: 51,
  backspace: 51,
  escape: 53,
  esc: 53,
  left: 123,
  arrowleft: 123,
  right: 124,
  arrowright: 124,
  down: 125,
  arrowdown: 125,
  up: 126,
  arrowup: 126,
};

export function resolveMacAppName(raw: string): string {
  const clean = raw.trim().replace(/["'\\`$;]/g, "");
  if (!clean) return "";
  const lower = clean.toLowerCase();
  return APP_ALIASES[lower] ?? clean;
}

export function isAccessibilityGranted(): boolean {
  if (process.platform !== "darwin") return true;
  try {
    return systemPreferences.isTrustedAccessibilityClient(false);
  } catch {
    return false;
  }
}

export interface TargetRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface MacosComputerActionsController {
  readFrontmostApp: () => Promise<DesktopFrontmostAppInfo | null>;
  execute: (
    action: DesktopComputerAction,
    options?: { readonly fallbackAppName?: string | null | undefined },
  ) => Promise<DesktopComputerActionResult>;
  cancel: () => void;
  speak: (text: string) => boolean;
  stopSpeaking: () => void;
  dispose: () => void;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showHighlightOverlay(rect: TargetRect, label: string): BrowserWindow | null {
  try {
    const pad = 10;
    const badgeHeight = 30;
    const x = Math.max(0, Math.round(rect.x - pad));
    const y = Math.max(0, Math.round(rect.y - pad - badgeHeight));
    const width = Math.max(120, Math.round(rect.width + pad * 2));
    const height = Math.max(54, Math.round(rect.height + pad * 2 + badgeHeight));

    const win = new BrowserWindow({
      x,
      y,
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    win.setIgnoreMouseEvents(true);
    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "screen-saver");
      win.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }

    const boxTop = badgeHeight;
    const boxW = Math.max(24, Math.round(rect.width));
    const boxH = Math.max(20, Math.round(rect.height));
    const html = `<!doctype html><html><body style="margin:0;padding:0;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,sans-serif;">
      <div style="position:absolute;left:${pad}px;top:2px;display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;background:rgba(15,23,42,0.92);color:#fff;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.28);">
        <span style="width:6px;height:6px;border-radius:999px;background:#60a5fa;display:inline-block;"></span>
        <span>${escapeHtml(label)} · Esc×2 or move mouse to cancel</span>
      </div>
      <div style="position:absolute;left:${pad}px;top:${boxTop}px;width:${boxW}px;height:${boxH}px;border-radius:10px;border:2.5px solid #3b82f6;background:rgba(59,130,246,0.14);box-sizing:border-box;box-shadow:0 0 0 4px rgba(59,130,246,0.2);"></div>
    </body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    win.showInactive();
    return win;
  } catch {
    return null;
  }
}

export function createMacosComputerActionsController(options?: {
  readonly log?: (message: string, details?: Record<string, unknown>) => void;
}): MacosComputerActionsController {
  let activeCancelToken: { cancelled: boolean } | null = null;
  let activeOverlay: BrowserWindow | null = null;
  let activeSpeechProcess: ChildProcess.ChildProcess | null = null;

  function stopSpeaking(): void {
    if (activeSpeechProcess) {
      try {
        activeSpeechProcess.kill("SIGTERM");
      } catch {
        // ignore kill errors
      }
      activeSpeechProcess = null;
    }
  }

  function speak(rawText: string): boolean {
    if (process.platform !== "darwin") return false;
    const clean = rawText
      .replace(/```[\s\S]*?```/g, " ")
      .replace(/[`*_#>[\]()]/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 600);
    if (!clean) return false;
    stopSpeaking();
    try {
      const child = ChildProcess.spawn("/usr/bin/say", ["-r", "205", clean], {
        stdio: "ignore",
      });
      activeSpeechProcess = child;
      child.once("exit", () => {
        if (activeSpeechProcess === child) {
          activeSpeechProcess = null;
        }
      });
      child.once("error", () => {
        if (activeSpeechProcess === child) {
          activeSpeechProcess = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  function closeOverlay(): void {
    if (activeOverlay && !activeOverlay.isDestroyed()) {
      try {
        activeOverlay.destroy();
      } catch {
        // ignore teardown errors
      }
    }
    activeOverlay = null;
  }

  function cancel(): void {
    if (activeCancelToken) {
      activeCancelToken.cancelled = true;
    }
    closeOverlay();
  }

  async function dwellWithEmergencyStop(
    token: { cancelled: boolean },
    durationMs: number,
  ): Promise<boolean> {
    const startPoint = screen.getCursorScreenPoint();
    const deadline = Date.now() + durationMs;
    while (Date.now() < deadline) {
      if (token.cancelled) return false;
      const nowPoint = screen.getCursorScreenPoint();
      const dist = Math.hypot(nowPoint.x - startPoint.x, nowPoint.y - startPoint.y);
      if (dist > EMERGENCY_MOUSE_DELTA_PX) {
        token.cancelled = true;
        options?.log?.("[desktop] computer action aborted by mouse movement", { dist: Math.round(dist) });
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, MOUSE_POLL_INTERVAL_MS));
    }
    return !token.cancelled;
  }

  async function readFrontmostAppViaWorkspace(): Promise<DesktopFrontmostAppInfo | null> {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-l",
          "JavaScript",
          "-e",
          'ObjC.import("AppKit"); var a = $.NSWorkspace.sharedWorkspace.frontmostApplication; a ? ObjC.unwrap(a.localizedName) : "";',
        ],
        { timeout: 1200 },
      );
      const name = stdout.trim();
      if (!name) return null;
      return {
        appName: name,
        windowTitle: "",
        capturedAt: new Date().toISOString(),
      };
    } catch {
      return null;
    }
  }

  async function readFrontmostApp(): Promise<DesktopFrontmostAppInfo | null> {
    if (process.platform !== "darwin") return null;
    try {
      const script = `
        tell application "System Events"
          set fp to first application process whose frontmost is true
          set appName to name of fp
          set winTitle to ""
          try
            if (count of windows of fp) > 0 then
              set winTitle to name of front window of fp
            end if
          end try
          return appName & tab & winTitle
        end tell
      `;
      const { stdout } = await execFileAsync("osascript", ["-e", script], {
        timeout: 1500,
      });
      const [appName = "", windowTitle = ""] = stdout.trim().split("\t");
      if (!appName.trim()) return await readFrontmostAppViaWorkspace();
      const cleanApp = appName.trim();
      const lower = cleanApp.toLowerCase();
      let axTree: readonly DesktopAxNode[] | undefined;
      if (isAccessibilityGranted() && lower !== "electron" && !lower.includes("uno work")) {
        axTree = await readActiveWindowAxTree(cleanApp).catch(() => undefined);
      }
      return {
        appName: cleanApp,
        windowTitle: windowTitle.trim(),
        ...(axTree && axTree.length > 0 ? { axTree } : {}),
        capturedAt: new Date().toISOString(),
      };
    } catch {
      return await readFrontmostAppViaWorkspace();
    }
  }

  async function readActiveWindowAxTree(appName: string): Promise<readonly DesktopAxNode[]> {
    const script = `
      function run(argv) {
        var appName = argv[0];
        var limit = parseInt(argv[1], 10) || 300;
        var se = Application("System Events");
        var procs = se.applicationProcesses.whose({ name: appName });
        var proc = procs.length > 0 ? procs[0] : se.applicationProcesses.whose({ frontmost: true })[0];
        if (!proc) return "[]";
        var wins = proc.windows();
        if (!wins || wins.length === 0) return "[]";
        var elems = wins[0].entireContents();
        var out = [];
        var sensitive = /password|passcode|pin|cvv|cvc|card\\s*number|secret|парол|карт|код\\s*подтв/i;
        for (var i = 0; i < elems.length && out.length < limit; i++) {
          var el = elems[i];
          try {
            var role = String(el.role() || "");
            if (role === "AXSecureTextField") continue;
            if (
              role !== "AXButton" &&
              role !== "AXMenuButton" &&
              role !== "AXPopUpButton" &&
              role !== "AXCheckBox" &&
              role !== "AXRadioButton" &&
              role !== "AXLink" &&
              role !== "AXTextField" &&
              role !== "AXTextArea" &&
              role !== "AXTab" &&
              role !== "AXStaticText"
            ) {
              continue;
            }
            var label = "";
            try { label = String(el.title() || el.name() || el.description() || "").trim(); } catch (e) {}
            if (sensitive.test(label)) continue;
            var val = "";
            if (role === "AXTextField" || role === "AXTextArea" || role === "AXCheckBox") {
              try {
                var rawVal = el.value();
                if (rawVal !== null && rawVal !== undefined) {
                  val = String(rawVal).trim().slice(0, 80);
                }
              } catch (e) {}
            }
            if (!label && !val) continue;
            out.push({
              role: role.replace(/^AX/, "").toLowerCase(),
              name: label.slice(0, 80),
              value: val || undefined,
              path: "win0/" + i
            });
          } catch (e) {}
        }
        return JSON.stringify(out);
      }
    `;
    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", script, "--", appName, String(MAX_AX_NODES)],
      { timeout: 1800, maxBuffer: 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout.trim() || "[]") as unknown;
    return Array.isArray(parsed) ? (parsed as DesktopAxNode[]).slice(0, MAX_AX_NODES) : [];
  }

  async function activateApp(appName: string): Promise<void> {
    await execFileAsync("open", ["-a", appName], { timeout: OSASCRIPT_TIMEOUT_MS });
    await new Promise((resolve) => setTimeout(resolve, 160));
  }

  function accessibilityDeniedResult(): DesktopComputerActionResult {
    return {
      ok: false,
      reason: "permission-denied",
      permission: "accessibility",
      message:
        "Accessibility permission is off for Uno Work. Enable it in System Settings → Privacy & Security → Accessibility to click or type in other apps.",
    };
  }

  async function findAndClickElement(
    appName: string,
    target: string,
    token: { cancelled: boolean },
  ): Promise<DesktopComputerActionResult> {
    const startedAt = Date.now();
    // JXA script: locates first matching visible UI element in front window of target app
    // and returns its exact bounds `{x, y, width, height, label}` BEFORE clicking.
    const findScript = `
      function run(argv) {
        var appName = argv[0];
        var needle = argv[1].toLowerCase();
        var se = Application("System Events");
        var procs = se.applicationProcesses.whose({ name: appName });
        var proc = procs.length > 0 ? procs[0] : se.applicationProcesses.whose({ frontmost: true })[0];
        if (!proc) return JSON.stringify({ found: false });
        var wins = proc.windows();
        if (!wins || wins.length === 0) return JSON.stringify({ found: false });
        var win = wins[0];
        var elems = win.entireContents();
        var best = null;
        for (var i = 0; i < elems.length && i < 450; i++) {
          var el = elems[i];
          try {
            var role = String(el.role() || "");
            if (
              role !== "AXButton" &&
              role !== "AXMenuButton" &&
              role !== "AXPopUpButton" &&
              role !== "AXCheckBox" &&
              role !== "AXRadioButton" &&
              role !== "AXLink" &&
              role !== "AXTextField" &&
              role !== "AXTextArea" &&
              role !== "AXTab"
            ) {
              continue;
            }
            var parts = [];
            try { var t = el.title(); if (t) parts.push(String(t)); } catch (e) {}
            try { var n = el.name(); if (n) parts.push(String(n)); } catch (e) {}
            try { var d = el.description(); if (d) parts.push(String(d)); } catch (e) {}
            try { var h = el.help(); if (h) parts.push(String(h)); } catch (e) {}
            var combined = parts.join(" ").trim();
            if (!combined) continue;
            var lower = combined.toLowerCase();
            if (lower === needle || lower.indexOf(needle) !== -1) {
              var pos = el.position();
              var sz = el.size();
              if (pos && sz && sz[0] > 2 && sz[1] > 2) {
                best = {
                  found: true,
                  index: i,
                  label: parts[0] || combined,
                  x: pos[0],
                  y: pos[1],
                  width: sz[0],
                  height: sz[1],
                  exact: lower === needle
                };
                if (best.exact) break;
              }
            }
          } catch (e) {}
        }
        return JSON.stringify(best || { found: false });
      }
    `;

    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", findScript, "--", appName, target],
      { timeout: OSASCRIPT_TIMEOUT_MS },
    );

    let match: {
      found?: boolean;
      index?: number;
      label?: string;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
    } = {};
    try {
      match = JSON.parse(stdout.trim() || "{}") as typeof match;
    } catch {
      match = {};
    }

    if (!match.found || typeof match.index !== "number") {
      return {
        ok: false,
        reason: "not-found",
        message: `Couldn't find "${target}" in ${appName}. Make sure the button is visible on screen.`,
      };
    }

    // Highlight the exact target on screen and wait briefly with emergency-stop monitoring.
    closeOverlay();
    if (
      typeof match.x === "number" &&
      typeof match.y === "number" &&
      typeof match.width === "number" &&
      typeof match.height === "number"
    ) {
      activeOverlay = showHighlightOverlay(
        { x: match.x, y: match.y, width: match.width, height: match.height },
        `Clicking ${match.label ?? target}`,
      );
    }

    const okToProceed = await dwellWithEmergencyStop(token, HIGHLIGHT_DWELL_MS);
    closeOverlay();
    if (!okToProceed) {
      return {
        ok: false,
        reason: "cancelled",
        message: "Action cancelled.",
      };
    }

    const clickScript = `
      function run(argv) {
        var appName = argv[0];
        var idx = parseInt(argv[1], 10);
        var se = Application("System Events");
        var procs = se.applicationProcesses.whose({ name: appName });
        var proc = procs.length > 0 ? procs[0] : se.applicationProcesses.whose({ frontmost: true })[0];
        if (!proc) throw new Error("App not found");
        var win = proc.windows()[0];
        var el = win.entireContents()[idx];
        el.click();
        return "ok";
      }
    `;
    await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", clickScript, "--", appName, String(match.index)],
      { timeout: OSASCRIPT_TIMEOUT_MS },
    );

    return {
      ok: true,
      summary: `Clicked "${match.label ?? target}" in ${appName}.`,
      app: appName,
      target: match.label ?? target,
      durationMs: Date.now() - startedAt,
    };
  }

  async function execute(
    action: DesktopComputerAction,
    execOptions?: { readonly fallbackAppName?: string | null | undefined },
  ): Promise<DesktopComputerActionResult> {
    if (process.platform !== "darwin") {
      return {
        ok: false,
        reason: "unsupported",
        message: "On-screen actions are currently supported on macOS.",
      };
    }

    cancel();
    const token = { cancelled: false };
    activeCancelToken = token;
    const startedAt = Date.now();

    try {
      if (action.type === "open_app") {
        const resolved = resolveMacAppName(action.app);
        if (!resolved) {
          return { ok: false, reason: "failed", message: "No app name specified." };
        }
        await activateApp(resolved);
        return {
          ok: true,
          summary: `Opened ${resolved}.`,
          app: resolved,
          durationMs: Date.now() - startedAt,
        };
      }

      if (action.type === "open_url") {
        let parsed: URL;
        try {
          parsed = new URL(action.url.trim());
        } catch {
          return { ok: false, reason: "failed", message: "Invalid URL." };
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          return {
            ok: false,
            reason: "unsupported",
            message: "Only http:// and https:// links can be opened.",
          };
        }
        await shell.openExternal(parsed.toString());
        return {
          ok: true,
          summary: `Opened ${parsed.hostname}${parsed.pathname === "/" ? "" : parsed.pathname}.`,
          durationMs: Date.now() - startedAt,
        };
      }

      if (action.type === "focus_window") {
        const resolved = resolveMacAppName(action.app);
        if (!resolved) {
          return { ok: false, reason: "failed", message: "No app name specified." };
        }
        await activateApp(resolved);
        if (action.target && isAccessibilityGranted()) {
          const raiseScript = `
            function run(argv) {
              var appName = argv[0];
              var needle = argv[1].toLowerCase();
              var se = Application("System Events");
              var procs = se.applicationProcesses.whose({ name: appName });
              if (procs.length === 0) return "no-proc";
              var wins = procs[0].windows();
              for (var i = 0; i < wins.length; i++) {
                var title = String(wins[i].name() || "").toLowerCase();
                if (title.indexOf(needle) !== -1) {
                  wins[i].actions.byName("AXRaise").perform();
                  return "raised";
                }
              }
              return "no-match";
            }
          `;
          await execFileAsync(
            "osascript",
            ["-l", "JavaScript", "-e", raiseScript, "--", resolved, action.target],
            { timeout: OSASCRIPT_TIMEOUT_MS },
          ).catch(() => undefined);
        }
        return {
          ok: true,
          summary: action.target
            ? `Focused ${resolved} (${action.target}).`
            : `Focused ${resolved}.`,
          app: resolved,
          durationMs: Date.now() - startedAt,
        };
      }

      // All remaining actions (type_text, press_key, click_element) require Accessibility.
      if (!isAccessibilityGranted()) {
        return accessibilityDeniedResult();
      }

      const rawTargetApp = action.app?.trim() || execOptions?.fallbackAppName?.trim() || "";
      const targetApp = rawTargetApp ? resolveMacAppName(rawTargetApp) : "";
      if (targetApp) {
        await activateApp(targetApp);
      }

      if (action.type === "type_text") {
        const okToProceed = await dwellWithEmergencyStop(token, 180);
        if (!okToProceed) {
          return { ok: false, reason: "cancelled", message: "Typing cancelled." };
        }
        const prevClipboard = clipboard.readText();
        clipboard.writeText(action.text);
        try {
          await execFileAsync(
            "osascript",
            ["-e", 'tell application "System Events" to keystroke "v" using command down'],
            { timeout: OSASCRIPT_TIMEOUT_MS },
          );
        } finally {
          setTimeout(() => {
            try {
              if (clipboard.readText() === action.text) {
                clipboard.writeText(prevClipboard);
              }
            } catch {
              // ignore clipboard restore errors
            }
          }, 180);
        }
        return {
          ok: true,
          summary: targetApp
            ? `Typed into ${targetApp}.`
            : "Typed into the active field.",
          ...(targetApp ? { app: targetApp } : {}),
          durationMs: Date.now() - startedAt,
        };
      }

      if (action.type === "press_key") {
        const okToProceed = await dwellWithEmergencyStop(token, 160);
        if (!okToProceed) {
          return { ok: false, reason: "cancelled", message: "Key press cancelled." };
        }
        const lowerKey = action.key.trim().toLowerCase();
        const mods = (action.modifiers ?? []).map((m) => `${m} down`).join(", ");
        const usingClause = mods ? ` using {${mods}}` : "";
        const keyCode = KEY_CODES[lowerKey];
        const cmd =
          keyCode !== undefined
            ? `tell application "System Events" to key code ${keyCode}${usingClause}`
            : `tell application "System Events" to keystroke "${action.key.trim().slice(0, 1).replace(/["\\]/g, "")}"${usingClause}`;
        await execFileAsync("osascript", ["-e", cmd], { timeout: OSASCRIPT_TIMEOUT_MS });
        return {
          ok: true,
          summary: targetApp ? `Pressed ${action.key} in ${targetApp}.` : `Pressed ${action.key}.`,
          ...(targetApp ? { app: targetApp } : {}),
          durationMs: Date.now() - startedAt,
        };
      }

      if (action.type === "click_element") {
        if (!targetApp) {
          return {
            ok: false,
            reason: "failed",
            message: "Switch to the target app first, or name the app to click in.",
          };
        }
        return await findAndClickElement(targetApp, action.target, token);
      }

      return { ok: false, reason: "unsupported", message: "Unknown action type." };
    } catch (error) {
      closeOverlay();
      const raw = error instanceof Error ? error.message : String(error);
      if (/not allowed assistive access|1002|accessibility/i.test(raw)) {
        return accessibilityDeniedResult();
      }
      return {
        ok: false,
        reason: "failed",
        message: `Action failed: ${raw}`,
      };
    } finally {
      if (activeCancelToken === token) {
        activeCancelToken = null;
      }
    }
  }

  return {
    readFrontmostApp,
    execute,
    cancel,
    speak,
    stopSpeaking,
    dispose: () => {
      cancel();
      stopSpeaking();
      closeOverlay();
    },
  };
}
