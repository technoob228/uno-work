/**
 * Runs the native macOS hotkey helper (`native/UnoHotkeyHelper.swift`): a
 * listen-only keyboard monitor that reports key-up, lone modifiers (Right ⌘,
 * Right ⌥, Fn), chords (Right ⌘ + C) and mouse clicks. It never swallows keys,
 * so macOS asks only for Input Monitoring, not Accessibility.
 *
 * Binary: shipped in the app (`dist-electron/native/uno-hotkey-helper`, built at
 * app build time). Dev builds without it compile the source once into userData —
 * only when developer tools are already installed, so customers never see the
 * "install developer tools" dialog.
 *
 * Permission granted later in System Settings is picked up without restarting
 * (the helper polls; `recheck()` on app focus; restart if macOS wants a fresh
 * process).
 *
 * @module macosHotkeyHelper
 */
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  compileHotkeyHelper,
  findSwiftToolchain,
  HOTKEY_HELPER_BINARY_NAME,
  HOTKEY_HELPER_SOURCE_NAME,
  hotkeyHelperSourceHash,
} from "./hotkeyHelperToolchain.ts";

/**
 * - `listen-tap`: keyboard monitoring is on — key-up and lone modifiers work.
 * - `no-permission`: helper runs (mouse clicks only); keyboard monitoring not allowed yet.
 * - `fallback`: no helper on this Mac — combos only, tap to start / tap again to send.
 */
export type NativeHotkeyMode = "listen-tap" | "no-permission" | "fallback";

export interface NativeHotkeyStatus {
  readonly mode: NativeHotkeyMode;
  readonly inputMonitoring: boolean;
  readonly accessibility: boolean;
}

export type NativeHotkeyEvent =
  | {
      readonly type: "down" | "up" | "chord";
      readonly shortcut: string;
      readonly ts: number;
    }
  | { readonly type: "mouse-down"; readonly x: number; readonly y: number; readonly ts: number };

export interface MacosHotkeyHelper {
  readonly start: () => void;
  readonly setShortcuts: (shortcuts: readonly string[]) => void;
  readonly getStatus: () => NativeHotkeyStatus;
  /** macOS adds the app to Privacy & Security → Input Monitoring (first time: a system prompt). */
  readonly requestPermission: () => void;
  /** Re-read permission now (app focus); restarts the helper if macOS needs a fresh process. */
  readonly recheck: () => void;
  readonly dispose: () => void;
}

const FALLBACK_STATUS: NativeHotkeyStatus = {
  mode: "fallback",
  inputMonitoring: false,
  accessibility: false,
};
const MAX_RESTARTS_PER_MINUTE = 3;
const RECHECK_RESTART_MIN_INTERVAL_MS = 10_000;

/** `…/app.asar/…` → `…/app.asar.unpacked/…` (executables cannot run from inside the archive). */
export function unpackedAsarPath(filePath: string): string {
  return filePath.replace(
    `${Path.sep}app.asar${Path.sep}`,
    `${Path.sep}app.asar.unpacked${Path.sep}`,
  );
}

function bundledHelperPath(baseDir: string): string | null {
  const candidate = unpackedAsarPath(Path.join(baseDir, "native", HOTKEY_HELPER_BINARY_NAME));
  return FS.existsSync(candidate) ? candidate : null;
}

async function devCompiledHelperPath(
  baseDir: string,
  userDataDir: string,
  log: (message: string, details?: Record<string, unknown>) => void,
): Promise<string | null> {
  // dist-electron/main.cjs → apps/desktop/src/native/*.swift (dev checkouts only).
  const sourcePath = Path.resolve(baseDir, "..", "src", "native", HOTKEY_HELPER_SOURCE_NAME);
  if (!FS.existsSync(sourcePath)) return null;
  const source = FS.readFileSync(sourcePath, "utf8");
  const hash = hotkeyHelperSourceHash(source);
  const binPath = Path.join(userDataDir, HOTKEY_HELPER_BINARY_NAME);
  const hashPath = `${binPath}.sha256`;
  try {
    if (
      FS.existsSync(binPath) &&
      FS.existsSync(hashPath) &&
      FS.readFileSync(hashPath, "utf8").trim() === hash
    ) {
      return binPath;
    }
  } catch {
    // recompile below
  }
  const toolchain = findSwiftToolchain();
  if (!toolchain) {
    log("[desktop] hotkey helper: no developer tools, staying on Electron shortcuts");
    return null;
  }
  try {
    await compileHotkeyHelper({
      sourcePath,
      outputPath: binPath,
      archs: [process.arch === "x64" ? "x86_64" : "arm64"],
      developerDir: toolchain.developerDir,
    });
    FS.writeFileSync(hashPath, `${hash}\n`, "utf8");
    log("[desktop] compiled dev hotkey helper", { binPath });
    return binPath;
  } catch (error) {
    log("[desktop] hotkey helper compile failed (Electron shortcuts only)", {
      error: error instanceof Error ? error.message.slice(0, 400) : String(error),
    });
    return null;
  }
}

export function createMacosHotkeyHelper(deps: {
  readonly userDataDir: string;
  /** Directory of the bundled main script (`dist-electron`). */
  readonly baseDir: string;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
  readonly onEvent: (event: NativeHotkeyEvent) => void;
  readonly onStatus: (status: NativeHotkeyStatus) => void;
}): MacosHotkeyHelper {
  let child: ChildProcess.ChildProcess | null = null;
  let status: NativeHotkeyStatus = FALLBACK_STATUS;
  let currentShortcuts: readonly string[] = [];
  let disposed = false;
  let starting = false;
  let binPath: string | null = null;
  let lastTapFailed = false;
  let lastRecheckRestartAt = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  const restartTimes: number[] = [];

  function setStatus(next: NativeHotkeyStatus): void {
    if (disposed) return;
    const changed =
      next.mode !== status.mode ||
      next.inputMonitoring !== status.inputMonitoring ||
      next.accessibility !== status.accessibility;
    status = next;
    if (changed) deps.onStatus(status);
  }

  function send(message: Record<string, unknown>): void {
    if (disposed || !child?.stdin || child.stdin.destroyed) return;
    try {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      // the exit handler takes care of a dead pipe
    }
  }

  function handleLine(line: string): void {
    if (disposed) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }
    const ts = typeof parsed.ts === "number" ? parsed.ts : Date.now();
    if (parsed.type === "status") {
      lastTapFailed = parsed.tapFailed === true;
      setStatus({
        mode: parsed.mode === "listen-tap" ? "listen-tap" : "no-permission",
        inputMonitoring: parsed.inputMonitoring === true,
        accessibility: parsed.accessibility === true,
      });
      return;
    }
    if (parsed.type === "mouse-down") {
      const x = Number(parsed.x);
      const y = Number(parsed.y);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        deps.onEvent({ type: "mouse-down", x, y, ts });
      }
      return;
    }
    if (
      (parsed.type === "down" || parsed.type === "up" || parsed.type === "chord") &&
      typeof parsed.shortcut === "string"
    ) {
      deps.onEvent({ type: parsed.type, shortcut: parsed.shortcut, ts });
    }
  }

  function spawn(path: string): void {
    if (disposed) return;
    const proc = ChildProcess.spawn(path, [], { stdio: ["pipe", "pipe", "ignore"] });
    child = proc;
    let buffer = "";
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (disposed || child !== proc) return;
      buffer += chunk.toString("utf8");
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        if (disposed || child !== proc) return;
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) handleLine(line);
        newline = buffer.indexOf("\n");
      }
    });
    proc.on("error", (error) => {
      if (disposed || child !== proc) return;
      deps.log("[desktop] hotkey helper failed to start", { error: error.message });
    });
    proc.on("exit", (code, signal) => {
      if (child === proc) child = null;
      if (disposed) return;
      deps.log("[desktop] hotkey helper exited", { code, signal });
      setStatus(FALLBACK_STATUS);
      const now = Date.now();
      while (restartTimes.length > 0 && now - restartTimes[0]! > 60_000) restartTimes.shift();
      if (restartTimes.length < MAX_RESTARTS_PER_MINUTE && binPath) {
        restartTimes.push(now);
        restartTimer = setTimeout(() => {
          restartTimer = null;
          if (!disposed && !child && binPath) spawn(binPath);
        }, 500);
      }
    });
    send({ type: "config", shortcuts: currentShortcuts });
  }

  function start(): void {
    if (disposed || process.platform !== "darwin" || child || starting) return;
    starting = true;
    void (async () => {
      try {
        binPath =
          bundledHelperPath(deps.baseDir) ??
          (await devCompiledHelperPath(deps.baseDir, deps.userDataDir, deps.log));
        if (disposed) return;
        if (!binPath) {
          setStatus(FALLBACK_STATUS);
          return;
        }
        spawn(binPath);
      } finally {
        starting = false;
      }
    })();
  }

  function setShortcuts(shortcuts: readonly string[]): void {
    if (disposed) return;
    currentShortcuts = [
      ...new Set(shortcuts.map((value) => value.trim().toLowerCase()).filter(Boolean)),
    ];
    send({ type: "config", shortcuts: currentShortcuts });
  }

  function restart(): void {
    if (!child || disposed) return;
    const old = child;
    child = null;
    old.stdout?.removeAllListeners("data");
    old.removeAllListeners("error");
    old.removeAllListeners("exit");
    old.kill("SIGTERM");
    if (binPath) spawn(binPath);
  }

  function recheck(): void {
    if (disposed) return;
    if (!child) {
      start();
      return;
    }
    if (status.mode === "listen-tap") return;
    // macOS says yes but the tap still fails: only a fresh process sees the new grant.
    const now = Date.now();
    if (
      (lastTapFailed || status.inputMonitoring) &&
      now - lastRecheckRestartAt > RECHECK_RESTART_MIN_INTERVAL_MS
    ) {
      lastRecheckRestartAt = now;
      restart();
      return;
    }
    send({ type: "recheck" });
  }

  function requestPermission(): void {
    if (disposed) return;
    send({ type: "request-permission" });
  }

  function dispose(): void {
    disposed = true;
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (child) {
      const current = child;
      child = null;
      current.stdout?.removeAllListeners("data");
      current.removeAllListeners("error");
      current.removeAllListeners("exit");
      try {
        current.kill("SIGTERM");
      } catch {
        // already gone
      }
    }
  }

  return {
    start,
    setShortcuts,
    getStatus: () => status,
    requestPermission,
    recheck,
    dispose,
  };
}
