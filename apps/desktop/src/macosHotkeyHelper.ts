/**
 * Native macOS low-level hotkey helper (`CGEventTap` + `NSEvent` global monitor).
 *
 * Enables:
 * - Bare modifier hotkeys (`right-option`, `left-option`, `right-cmd`, `right-ctrl`, `fn`)
 *   with zero conflicts with typing, Spotlight, Input Sources, or `Option+Space` apps.
 * - Arbitrary single-key hotkeys (including letters/symbols when Accessibility is granted).
 * - True physical `down` and `up` timestamps for EVERY shortcut (main + per-bot),
 *   powering the unified gesture: short tap opens Quick Bar, hold listens & sends on release.
 *
 * Compiled once from embedded Swift via `swiftc -O` into `<userData>/uno-hotkey-helper`
 * (cached by content hash; ~1s one-time compile, zero external dependencies).
 *
 * @module macosHotkeyHelper
 */
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

export type NativeHotkeyMode = "active-tap" | "global-monitor" | "fallback";

export interface NativeHotkeyEvent {
  readonly type: "down" | "up";
  readonly shortcut: string;
  readonly ts: number;
}

export interface MacosHotkeyHelper {
  readonly start: () => void;
  readonly setShortcuts: (shortcuts: readonly string[]) => void;
  readonly getMode: () => NativeHotkeyMode;
  readonly dispose: () => void;
}

/** Bare modifier tokens handled natively (never representable in Electron globalShortcut). */
export const NATIVE_ONLY_MODIFIER_TOKENS: ReadonlySet<string> = new Set([
  "right-option",
  "left-option",
  "right-cmd",
  "left-cmd",
  "right-ctrl",
  "left-ctrl",
  "right-shift",
  "left-shift",
  "fn",
]);

export function isNativeOnlyShortcut(normalizedShortcut: string): boolean {
  if (NATIVE_ONLY_MODIFIER_TOKENS.has(normalizedShortcut)) return true;
  if (!normalizedShortcut.includes("+")) {
    // Any single typing key (e.g. "a", "`", "/") cannot be registered via Electron globalShortcut.
    const isSafeFunc =
      /^f([1-9]|1[0-9]|2[0-4])$/.test(normalizedShortcut) ||
      /^num([0-9]|dec|add|sub|mult|div)$/.test(normalizedShortcut) ||
      ["insert", "home", "end", "pageup", "pagedown", "printscreen", "scrolllock"].includes(
        normalizedShortcut,
      );
    return !isSafeFunc;
  }
  return false;
}

const SWIFT_HELPER_SOURCE = String.raw`
import AppKit
import ApplicationServices
import Carbon
import Foundation

struct ConfigMsg: Decodable {
    let type: String
    let shortcuts: [String]
}

struct Binding {
    let raw: String
    let isModifierOnly: Bool
    let keyCode: Int64
    let requiredFlags: CGEventFlags
}

// Physical macOS virtual keycodes (Carbon HIToolbox / Events.h)
let KEY_TOKEN_TO_CODE: [String: Int64] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "section": 10, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "enter": 36, "return": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "\u{60}": 50,
    "backspace": 51, "esc": 53, "escape": 53,
    "right-cmd": 54, "left-cmd": 55, "left-shift": 56, "left-option": 58,
    "left-ctrl": 59, "right-shift": 60, "right-option": 61, "right-ctrl": 62, "fn": 63,
    "f17": 64, "numdec": 65, "nummult": 67, "numadd": 69, "numdiv": 75, "numsub": 78,
    "f18": 79, "f19": 80, "num0": 82, "num1": 83, "num2": 84, "num3": 85, "num4": 86,
    "num5": 87, "num6": 88, "num7": 89, "f20": 90, "num8": 91, "num9": 92,
    "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101, "f11": 103,
    "f13": 105, "f16": 106, "f14": 107, "f10": 109, "f12": 111, "f15": 113,
    "insert": 114, "home": 115, "pageup": 116, "delete": 117, "f4": 118, "end": 119,
    "f2": 120, "pagedown": 121, "f1": 122, "left": 123, "right": 124, "down": 125, "up": 126
]

let MODIFIER_ONLY_CODES: [String: (Int64, CGEventFlags)] = [
    "right-option": (61, .maskAlternate),
    "left-option": (58, .maskAlternate),
    "right-cmd": (54, .maskCommand),
    "left-cmd": (55, .maskCommand),
    "right-ctrl": (62, .maskControl),
    "left-ctrl": (59, .maskControl),
    "right-shift": (60, .maskShift),
    "left-shift": (56, .maskShift),
    "fn": (63, .maskSecondaryFn)
]

func parseBinding(_ raw: String) -> Binding? {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if clean.isEmpty { return nil }
    if let (code, flag) = MODIFIER_ONLY_CODES[clean] {
        return Binding(raw: clean, isModifierOnly: true, keyCode: code, requiredFlags: flag)
    }
    let parts = clean.split(separator: "+").map { String($0).trimmingCharacters(in: .whitespaces) }
    var flags: CGEventFlags = []
    var keyTok: String? = nil
    for p in parts {
        switch p {
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "option": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "meta", "cmd", "command", "mod", "super": flags.insert(.maskCommand)
        default: keyTok = p
        }
    }
    guard let tok = keyTok, let code = KEY_TOKEN_TO_CODE[tok] else { return nil }
    return Binding(raw: clean, isModifierOnly: false, keyCode: code, requiredFlags: flags)
}

let RELEVANT_MOD_MASK: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]

final class State {
    let lock = NSLock()
    var bindings: [Binding] = []
    var activeShortcuts: Set<String> = []
    var activeModPending: String? = nil
    var otherKeyPressedDuringMod = false
}

let state = State()

func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj),
          let line = String(data: data, encoding: .utf8) else { return }
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
}

func nowMs() -> Int64 {
    return Int64(Date().timeIntervalSince1970 * 1000.0)
}

func handleEvent(type: CGEventType, keyCode: Int64, flags: CGEventFlags, isRepeat: Bool) -> Bool {
    state.lock.lock()
    let bindings = state.bindings
    state.lock.unlock()

    let masked = flags.intersection(RELEVANT_MOD_MASK)

    if type == .flagsChanged {
        // Release any active combo shortcut whose modifier was just lifted
        state.lock.lock()
        let activeList = Array(state.activeShortcuts)
        state.lock.unlock()
        for raw in activeList {
            if let b = bindings.first(where: { $0.raw == raw }) {
                if b.isModifierOnly {
                    if keyCode == b.keyCode && !flags.contains(b.requiredFlags) {
                        state.lock.lock()
                        state.activeShortcuts.remove(raw)
                        let cancelled = state.otherKeyPressedDuringMod
                        if state.activeModPending == raw {
                            state.activeModPending = nil
                            state.otherKeyPressedDuringMod = false
                        }
                        state.lock.unlock()
                        if !cancelled {
                            emit(["type": "up", "shortcut": raw, "ts": nowMs()])
                        }
                    }
                } else if !b.requiredFlags.isEmpty && !masked.contains(b.requiredFlags) {
                    state.lock.lock()
                    state.activeShortcuts.remove(raw)
                    state.lock.unlock()
                    emit(["type": "up", "shortcut": raw, "ts": nowMs()])
                }
            }
        }

        // Check modifier-only shortcut press
        for b in bindings where b.isModifierOnly {
            if keyCode == b.keyCode && flags.contains(b.requiredFlags) {
                // Only fire when no other conflicting modifier is held
                let otherMods = masked.subtracting(b.requiredFlags)
                if otherMods.isEmpty {
                    state.lock.lock()
                    let already = state.activeShortcuts.contains(b.raw)
                    if !already {
                        state.activeShortcuts.insert(b.raw)
                        state.activeModPending = b.raw
                        state.otherKeyPressedDuringMod = false
                    }
                    state.lock.unlock()
                    if !already {
                        emit(["type": "down", "shortcut": b.raw, "ts": nowMs()])
                    }
                }
            }
        }
        return false
    }

    if type == .keyDown {
        // If user pressed a regular key while holding a bare modifier (e.g. RightOption+E), cancel bare mod!
        state.lock.lock()
        if let pending = state.activeModPending {
            state.otherKeyPressedDuringMod = true
            state.activeShortcuts.remove(pending)
            state.activeModPending = nil
            state.lock.unlock()
            emit(["type": "cancel", "shortcut": pending, "ts": nowMs()])
        } else {
            state.lock.unlock()
        }

        for b in bindings where !b.isModifierOnly {
            if keyCode == b.keyCode && masked == b.requiredFlags {
                if isRepeat { return true }
                state.lock.lock()
                let already = state.activeShortcuts.contains(b.raw)
                if !already { state.activeShortcuts.insert(b.raw) }
                state.lock.unlock()
                if !already {
                    emit(["type": "down", "shortcut": b.raw, "ts": nowMs()])
                }
                return true
            }
        }
        return false
    }

    if type == .keyUp {
        state.lock.lock()
        let activeList = Array(state.activeShortcuts)
        state.lock.unlock()
        for raw in activeList {
            if bindings.contains(where: { $0.raw == raw && !$0.isModifierOnly && $0.keyCode == keyCode }) {
                state.lock.lock()
                state.activeShortcuts.remove(raw)
                state.lock.unlock()
                emit(["type": "up", "shortcut": raw, "ts": nowMs()])
                return true
            }
        }
        return false
    }

    return false
}

// Stdin reader thread for live config updates
DispatchQueue.global(qos: .utility).async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let msg = try? JSONDecoder().decode(ConfigMsg.self, from: data),
              msg.type == "config" else { continue }
        let parsed = msg.shortcuts.compactMap(parseBinding)
        state.lock.lock()
        state.bindings = parsed
        state.activeShortcuts.removeAll()
        state.activeModPending = nil
        state.otherKeyPressedDuringMod = false
        state.lock.unlock()
    }
    exit(0)
}

var eventTap: CFMachPort? = nil

func tryStartActiveTap() -> Bool {
    guard AXIsProcessTrusted() else { return false }
    let mask = (1 << CGEventType.keyDown.rawValue)
             | (1 << CGEventType.keyUp.rawValue)
             | (1 << CGEventType.flagsChanged.rawValue)
             | (1 << CGEventType.leftMouseDown.rawValue)
    let callback: CGEventTapCallBack = { _, type, event, _ in
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap = eventTap { CGEvent.tapEnable(tap: tap, enable: true) }
            return Unmanaged.passUnretained(event)
        }
        if type == .leftMouseDown {
            emit(["type": "mouse-down", "ts": nowMs()])
            return Unmanaged.passUnretained(event)
        }
        let code = event.getIntegerValueField(.keyboardEventKeycode)
        let isRep = event.getIntegerValueField(.keyboardEventAutorepeat) != 0
        let swallow = handleEvent(type: type, keyCode: code, flags: event.flags, isRepeat: isRep)
        return swallow ? nil : Unmanaged.passUnretained(event)
    }
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        options: .defaultTap,
        eventsOfInterest: CGEventMask(mask),
        callback: callback,
        userInfo: nil
    ) else { return false }
    eventTap = tap
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    return true
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

if tryStartActiveTap() {
    emit(["type": "ready", "mode": "active-tap"])
} else {
    // Works even WITHOUT Accessibility for bare modifiers (Right Option, Fn, etc.) and keyUp release tracking!
    NSEvent.addGlobalMonitorForEvents(matching: [.flagsChanged, .keyDown, .keyUp, .leftMouseDown]) { ev in
        if ev.type == .leftMouseDown {
            emit(["type": "mouse-down", "ts": nowMs()])
            return
        }
        let cgType: CGEventType
        switch ev.type {
        case .flagsChanged: cgType = .flagsChanged
        case .keyDown: cgType = .keyDown
        case .keyUp: cgType = .keyUp
        default: return
        }
        let cgFlags = CGEventFlags(rawValue: UInt64(ev.modifierFlags.rawValue))
        _ = handleEvent(type: cgType, keyCode: Int64(ev.keyCode), flags: cgFlags, isRepeat: ev.type == .keyDown ? ev.isARepeat : false)
    }
    emit(["type": "ready", "mode": "global-monitor"])
}

RunLoop.current.run()
`;

function ensureCompiledBinary(userDataDir: string, log: (msg: string, details?: Record<string, unknown>) => void): string | null {
  if (process.platform !== "darwin") return null;
  const binPath = Path.join(userDataDir, "uno-hotkey-helper");
  const hashPath = Path.join(userDataDir, "uno-hotkey-helper.sha256");
  const srcPath = Path.join(userDataDir, "uno-hotkey-helper.swift");
  const expectedHash = Crypto.createHash("sha256").update(SWIFT_HELPER_SOURCE).digest("hex").slice(0, 16);

  try {
    if (
      FS.existsSync(binPath) &&
      FS.existsSync(hashPath) &&
      FS.readFileSync(hashPath, "utf8").trim() === expectedHash
    ) {
      return binPath;
    }
    FS.mkdirSync(userDataDir, { recursive: true });
    FS.writeFileSync(srcPath, SWIFT_HELPER_SOURCE, "utf8");
    ChildProcess.execFileSync(
      "swiftc",
      ["-O", "-framework", "AppKit", "-framework", "ApplicationServices", "-framework", "Carbon", srcPath, "-o", binPath],
      { timeout: 30_000, stdio: "pipe" },
    );
    FS.chmodSync(binPath, 0o755);
    FS.writeFileSync(hashPath, `${expectedHash}\n`, "utf8");
    try {
      FS.unlinkSync(srcPath);
    } catch {
      // ignore temp cleanup errors
    }
    log("[desktop] compiled native macOS hotkey helper", { binPath });
    return binPath;
  } catch (error) {
    log("[desktop] failed to compile native macOS hotkey helper (falling back to Electron shortcuts)", {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function createMacosHotkeyHelper(deps: {
  readonly userDataDir: string;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
  readonly onEvent: (
    event:
      | NativeHotkeyEvent
      | { readonly type: "cancel"; readonly shortcut: string; readonly ts: number }
      | { readonly type: "mouse-down"; readonly ts: number },
  ) => void;
  readonly onModeChange?: (mode: NativeHotkeyMode) => void;
}): MacosHotkeyHelper {
  let child: ChildProcess.ChildProcess | null = null;
  let mode: NativeHotkeyMode = "fallback";
  let currentShortcuts: readonly string[] = [];
  let disposed = false;
  let lineBuffer = "";

  function writeConfig(): void {
    if (!child?.stdin || child.stdin.destroyed) return;
    try {
      child.stdin.write(`${JSON.stringify({ type: "config", shortcuts: currentShortcuts })}\n`);
    } catch {
      // ignore pipe write errors
    }
  }

  function start(): void {
    if (disposed || process.platform !== "darwin") return;
    if (child && !child.killed) return;
    const binPath = ensureCompiledBinary(deps.userDataDir, deps.log);
    if (!binPath) {
      mode = "fallback";
      deps.onModeChange?.(mode);
      return;
    }

    const proc = ChildProcess.spawn(binPath, [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    child = proc;
    lineBuffer = "";

    proc.stdout?.on("data", (chunk: Buffer) => {
      lineBuffer += chunk.toString("utf8");
      let nlIdx: number;
      while ((nlIdx = lineBuffer.indexOf("\n")) >= 0) {
        const line = lineBuffer.slice(0, nlIdx).trim();
        lineBuffer = lineBuffer.slice(nlIdx + 1);
        if (!line) continue;
        try {
          const parsed = JSON.parse(line) as {
            type?: string;
            mode?: string;
            shortcut?: string;
            ts?: number;
          };
          if (parsed.type === "ready") {
            mode =
              parsed.mode === "active-tap"
                ? "active-tap"
                : parsed.mode === "global-monitor"
                  ? "global-monitor"
                  : "fallback";
            deps.log("[desktop] native macOS hotkey helper ready", { mode });
            deps.onModeChange?.(mode);
            writeConfig();
          } else if (parsed.type === "mouse-down") {
            deps.onEvent({
              type: "mouse-down",
              ts: typeof parsed.ts === "number" ? parsed.ts : Date.now(),
            });
          } else if (
            (parsed.type === "down" || parsed.type === "up" || parsed.type === "cancel") &&
            typeof parsed.shortcut === "string"
          ) {
            deps.onEvent({
              type: parsed.type,
              shortcut: parsed.shortcut,
              ts: typeof parsed.ts === "number" ? parsed.ts : Date.now(),
            });
          }
        } catch {
          // ignore malformed line
        }
      }
    });

    proc.on("exit", (code, signal) => {
      if (child === proc) {
        child = null;
      }
      if (!disposed) {
        deps.log("[desktop] native macOS hotkey helper exited", { code, signal });
      }
    });

    writeConfig();
  }

  function setShortcuts(shortcuts: readonly string[]): void {
    currentShortcuts = [...new Set(shortcuts.map((s) => s.trim().toLowerCase()).filter(Boolean))];
    writeConfig();
  }

  function dispose(): void {
    disposed = true;
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        // ignore
      }
    }
    child = null;
  }

  return {
    start,
    setShortcuts,
    getMode: () => mode,
    dispose,
  };
}
