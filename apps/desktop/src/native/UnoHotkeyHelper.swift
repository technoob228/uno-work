// Uno Work hotkey helper — a listen-only keyboard monitor for the summon hotkeys.
//
// It never blocks, delays or swallows a key: macOS only asks for "Input Monitoring"
// (Privacy & Security → Input Monitoring), not Accessibility. Electron's
// globalShortcut still owns combos like ⌘/ (that is what keeps them out of the
// frontmost app); this helper adds what Electron cannot see:
//   - key-up, so "hold to talk, release to send" works;
//   - lone modifiers (Right ⌘, Right ⌥, Fn) and whether another key joined them
//     (Right ⌘ + C is a copy, not a summon → "chord").
// Mouse clicks are reported with their position (click-away hides the Quick Bar);
// that part needs no permission at all.
//
// Built at app build time by apps/desktop/scripts/build-hotkey-helper.mjs (universal
// binary in dist-electron/native/); dev builds compile it on first launch.
//
// Protocol — newline-delimited JSON:
//   stdin : {"type":"config","shortcuts":["meta+/","right-cmd"]}
//           {"type":"request-permission"}   macOS adds the app to Input Monitoring
//           {"type":"recheck"}
//   stdout: {"type":"status","mode":"listen-tap"|"no-permission","inputMonitoring":Bool,
//            "accessibility":Bool,"tapFailed":Bool}
//           {"type":"down"|"up"|"chord","shortcut":"right-cmd","ts":1734400000000}
//           {"type":"mouse-down","x":120,"y":40,"ts":…}   (global points, top-left origin)

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct InMsg: Decodable {
    let type: String
    let shortcuts: [String]?
}

struct Binding {
    let raw: String
    let isModifierOnly: Bool
    let keyCode: Int64
    let flags: CGEventFlags
    /// NX_DEVICE* bit of a lone left/right modifier (0 for Fn and combos).
    let deviceMask: UInt64
}

// Physical macOS virtual key codes (Carbon HIToolbox Events.h).
let KEY_TOKEN_TO_CODE: [String: Int64] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
    "section": 10, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26,
    "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35,
    "enter": 36, "return": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "`": 50,
    "backspace": 51, "esc": 53, "escape": 53,
    "f17": 64, "numdec": 65, "nummult": 67, "numadd": 69, "numdiv": 75, "numsub": 78,
    "f18": 79, "f19": 80, "num0": 82, "num1": 83, "num2": 84, "num3": 85, "num4": 86,
    "num5": 87, "num6": 88, "num7": 89, "f20": 90, "num8": 91, "num9": 92,
    "f5": 96, "f6": 97, "f7": 98, "f3": 99, "f8": 100, "f9": 101, "f11": 103,
    "f13": 105, "f16": 106, "f14": 107, "f10": 109, "f12": 111, "f15": 113,
    "insert": 114, "home": 115, "pageup": 116, "delete": 117, "f4": 118, "end": 119,
    "f2": 120, "pagedown": 121, "f1": 122, "left": 123, "right": 124, "down": 125, "up": 126,
]

// NX_DEVICE* masks (IOKit/hidsystem/IOLLEvent.h): which side of a modifier is down.
let DEV_LCTL: UInt64 = 0x0000_0001
let DEV_LSHIFT: UInt64 = 0x0000_0002
let DEV_RSHIFT: UInt64 = 0x0000_0004
let DEV_LCMD: UInt64 = 0x0000_0008
let DEV_RCMD: UInt64 = 0x0000_0010
let DEV_LALT: UInt64 = 0x0000_0020
let DEV_RALT: UInt64 = 0x0000_0040
let DEV_RCTL: UInt64 = 0x0000_2000
let ALL_DEVICE_MODS: UInt64 =
    DEV_LCTL | DEV_LSHIFT | DEV_RSHIFT | DEV_LCMD | DEV_RCMD | DEV_LALT | DEV_RALT | DEV_RCTL

let MODIFIER_ONLY: [String: (Int64, CGEventFlags, UInt64)] = [
    "right-option": (61, .maskAlternate, DEV_RALT),
    "left-option": (58, .maskAlternate, DEV_LALT),
    "right-cmd": (54, .maskCommand, DEV_RCMD),
    "left-cmd": (55, .maskCommand, DEV_LCMD),
    "right-ctrl": (62, .maskControl, DEV_RCTL),
    "left-ctrl": (59, .maskControl, DEV_LCTL),
    "right-shift": (60, .maskShift, DEV_RSHIFT),
    "left-shift": (56, .maskShift, DEV_LSHIFT),
    "fn": (63, .maskSecondaryFn, 0),
]

let MODIFIER_KEYCODES: Set<Int64> = [54, 55, 56, 57, 58, 59, 60, 61, 62, 63]
let RELEVANT_MODS: CGEventFlags = [.maskCommand, .maskAlternate, .maskControl, .maskShift]

func parseBinding(_ raw: String) -> Binding? {
    let clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if clean.isEmpty { return nil }
    if let (code, flag, dev) = MODIFIER_ONLY[clean] {
        return Binding(raw: clean, isModifierOnly: true, keyCode: code, flags: flag, deviceMask: dev)
    }
    var flags: CGEventFlags = []
    var keyTok: String? = nil
    for part in clean.split(separator: "+").map({ String($0) }) {
        switch part {
        case "ctrl", "control": flags.insert(.maskControl)
        case "alt", "option": flags.insert(.maskAlternate)
        case "shift": flags.insert(.maskShift)
        case "meta", "cmd", "command", "super", "mod": flags.insert(.maskCommand)
        default: keyTok = part
        }
    }
    guard let tok = keyTok, let code = KEY_TOKEN_TO_CODE[tok] else { return nil }
    return Binding(raw: clean, isModifierOnly: false, keyCode: code, flags: flags, deviceMask: 0)
}

// All state lives on the main thread (tap callback, timers and stdin dispatch run there).
var bindings: [Binding] = []
var active = Set<String>()
var pendingModifier: Binding? = nil
var eventTap: CFMachPort? = nil
var mouseMonitor: Any? = nil
var lastTapFailed = false

func emit(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj),
          let line = String(data: data, encoding: .utf8),
          let bytes = (line + "\n").data(using: .utf8) else { return }
    FileHandle.standardOutput.write(bytes)
}

func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000.0) }

func listenAccess() -> Bool { CGPreflightListenEventAccess() }

func emitStatus() {
    emit([
        "type": "status",
        "mode": eventTap != nil ? "listen-tap" : "no-permission",
        "inputMonitoring": listenAccess(),
        "accessibility": AXIsProcessTrusted(),
        "tapFailed": lastTapFailed,
    ])
}

func cancelPendingAsChord() {
    guard let pending = pendingModifier else { return }
    pendingModifier = nil
    active.remove(pending.raw)
    emit(["type": "chord", "shortcut": pending.raw, "ts": nowMs()])
}

func modifierIsDown(_ b: Binding, _ raw: UInt64, _ flags: CGEventFlags) -> Bool {
    if b.deviceMask != 0 { return (raw & b.deviceMask) != 0 }
    return flags.contains(b.flags)
}

func handleFlagsChanged(keyCode: Int64, flags: CGEventFlags) {
    let raw = flags.rawValue
    let masked = flags.intersection(RELEVANT_MODS)

    // Releases: a lone modifier let go, or a combo lost one of its modifiers.
    for name in Array(active) {
        guard let b = bindings.first(where: { $0.raw == name }) else { continue }
        if b.isModifierOnly {
            if keyCode == b.keyCode && !modifierIsDown(b, raw, flags) {
                active.remove(name)
                if pendingModifier?.raw == name { pendingModifier = nil }
                emit(["type": "up", "shortcut": name, "ts": nowMs()])
            }
        } else if !masked.isSuperset(of: b.flags) {
            active.remove(name)
            emit(["type": "up", "shortcut": name, "ts": nowMs()])
        }
    }

    // Another modifier joined a held lone modifier (Right ⌘ then ⇧ …): not a summon.
    if let pending = pendingModifier, keyCode != pending.keyCode, MODIFIER_KEYCODES.contains(keyCode) {
        cancelPendingAsChord()
    }

    // Presses of a lone modifier: only when it is the only modifier down.
    for b in bindings where b.isModifierOnly && keyCode == b.keyCode && modifierIsDown(b, raw, flags) {
        if active.contains(b.raw) { continue }
        let otherDevice = raw & ALL_DEVICE_MODS & ~b.deviceMask
        let otherMods = masked.subtracting(b.flags)
        let fnHeld = b.raw != "fn" && flags.contains(.maskSecondaryFn) && keyCode != 63
        if otherDevice != 0 || !otherMods.isEmpty || fnHeld { continue }
        active.insert(b.raw)
        pendingModifier = b
        emit(["type": "down", "shortcut": b.raw, "ts": nowMs()])
    }
}

func handleKeyDown(keyCode: Int64, flags: CGEventFlags, isRepeat: Bool) {
    if pendingModifier != nil { cancelPendingAsChord() }
    let masked = flags.intersection(RELEVANT_MODS)
    for b in bindings where !b.isModifierOnly && keyCode == b.keyCode && masked == b.flags {
        if isRepeat || active.contains(b.raw) { continue }
        active.insert(b.raw)
        emit(["type": "down", "shortcut": b.raw, "ts": nowMs()])
    }
}

func handleKeyUp(keyCode: Int64) {
    for name in Array(active) {
        guard let b = bindings.first(where: { $0.raw == name }), !b.isModifierOnly, b.keyCode == keyCode else {
            continue
        }
        active.remove(name)
        emit(["type": "up", "shortcut": name, "ts": nowMs()])
    }
}

func emitMouseDown(x: Double, y: Double) {
    if pendingModifier != nil { cancelPendingAsChord() }
    emit(["type": "mouse-down", "x": Int(x.rounded()), "y": Int(y.rounded()), "ts": nowMs()])
}

let tapCallback: CGEventTapCallBack = { _, type, event, _ in
    switch type {
    case .tapDisabledByTimeout, .tapDisabledByUserInput:
        if let tap = eventTap { CGEvent.tapEnable(tap: tap, enable: true) }
    case .leftMouseDown, .rightMouseDown, .otherMouseDown:
        let p = event.location
        emitMouseDown(x: Double(p.x), y: Double(p.y))
    case .flagsChanged:
        handleFlagsChanged(keyCode: event.getIntegerValueField(.keyboardEventKeycode), flags: event.flags)
    case .keyDown:
        handleKeyDown(
            keyCode: event.getIntegerValueField(.keyboardEventKeycode),
            flags: event.flags,
            isRepeat: event.getIntegerValueField(.keyboardEventAutorepeat) != 0)
    case .keyUp:
        handleKeyUp(keyCode: event.getIntegerValueField(.keyboardEventKeycode))
    default:
        break
    }
    // Listen-only: the event always continues untouched.
    return Unmanaged.passUnretained(event)
}

func startMouseMonitorIfNeeded() {
    if mouseMonitor != nil || eventTap != nil { return }
    // Mouse clicks of other apps need no permission.
    mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .otherMouseDown]) { _ in
        let p = NSEvent.mouseLocation
        let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
        emitMouseDown(x: Double(p.x), y: Double(primaryHeight - p.y))
    }
}

func stopMouseMonitor() {
    if let monitor = mouseMonitor { NSEvent.removeMonitor(monitor) }
    mouseMonitor = nil
}

@discardableResult
func tryStartTap() -> Bool {
    if eventTap != nil { return true }
    guard listenAccess() || AXIsProcessTrusted() else { return false }
    var mask: CGEventMask = 0
    for t in [CGEventType.keyDown, .keyUp, .flagsChanged, .leftMouseDown, .rightMouseDown, .otherMouseDown] {
        mask |= (1 << CGEventMask(t.rawValue))
    }
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .tailAppendEventTap,
        options: .listenOnly,
        eventsOfInterest: mask,
        callback: tapCallback,
        userInfo: nil
    ) else {
        lastTapFailed = true
        return false
    }
    lastTapFailed = false
    eventTap = tap
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    stopMouseMonitor()
    return true
}

func recheck() {
    let before = eventTap != nil
    if !before { tryStartTap() }
    if eventTap == nil { startMouseMonitorIfNeeded() }
    if before != (eventTap != nil) { emitStatus() }
}

func applyConfig(_ shortcuts: [String]) {
    bindings = shortcuts.compactMap(parseBinding)
    active.removeAll()
    pendingModifier = nil
}

// stdin reader: config and commands, handled on the main thread.
DispatchQueue.global(qos: .utility).async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8),
              let msg = try? JSONDecoder().decode(InMsg.self, from: data) else { continue }
        DispatchQueue.main.async {
            switch msg.type {
            case "config":
                applyConfig(msg.shortcuts ?? [])
            case "request-permission":
                _ = CGRequestListenEventAccess()
                recheck()
                emitStatus()
            case "recheck":
                recheck()
                emitStatus()
            default:
                break
            }
        }
    }
    // The app went away: nothing left to listen for.
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

tryStartTap()
startMouseMonitorIfNeeded()
emitStatus()

// Granted later in System Settings → start listening without restarting the app.
Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { _ in
    if eventTap == nil { recheck() }
}

app.run()
