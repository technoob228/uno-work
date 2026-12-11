/**
 * Computers lifecycle (Misha 02.11, reports/day_2026-11-02/computers-lifecycle/
 * SPEC.md, CONTRACT.md §1): one "Add computer" window from every entry, "What
 * is it for?" after a computer connects, "Bring your work?", one computer menu
 * with Remove / Delete, chats "on MacBook" (brain in the cloud).
 *
 * Server-controlled, off by default: the cloud computer's `computers.state`
 * says `lifecycle` (console flag COMPUTERS_LIFECYCLE_USERS per account, or the
 * daemon's UNO_WORK_COMPUTERS_LIFECYCLE). `ComputersLifecycleSync` (mounted in
 * the root) keeps `useLifecycleFlag` up to date. One device can force it with
 * `localStorage["uno:computers-lifecycle"] = "1"` (or "0").
 *
 * In the demo build (`VITE_DEMO=assist`) it is on unless `?lc=off`; `?lc=fresh`
 * — the MacBook isn't connected yet, `?lc=connected` — it already is a full
 * computer. Kept in this browser: the password page drops the address.
 */
import { create } from "zustand";

import { DEMO_ASSIST } from "../demo/demoFlag";

export type LcStart = "fresh" | "connected" | "off";

export const LC_START_KEY = "demo:lc";
const DEVICE_FLAG_KEY = "uno:computers-lifecycle";

function param(name: string): string | null {
  try {
    return new URLSearchParams(location.search).get(name);
  } catch {
    return null;
  }
}

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // a locked-down browser: this page only
  }
}

function readStart(): LcStart {
  if (!DEMO_ASSIST || typeof window === "undefined") return "off";
  const asked = param("lc");
  if (asked === "fresh" || asked === "connected" || asked === "off") {
    remember(LC_START_KEY, asked);
    return asked;
  }
  const saved = stored(LC_START_KEY);
  return saved === "connected" || saved === "off" ? saved : "fresh";
}

/** How the demo starts (always "off" outside it). */
export const LC_START: LcStart = readStart();

function readDeviceOverride(): boolean | null {
  if (DEMO_ASSIST) return LC_START !== "off";
  if (typeof window === "undefined") return null;
  const value = stored(DEVICE_FLAG_KEY);
  return value === "1" ? true : value === "0" ? false : null;
}

interface FlagState {
  /** What the cloud computer said last (false until it answers). */
  readonly server: boolean;
  readonly device: boolean | null;
}

export const useLifecycleFlag = create<FlagState>(() => ({
  server: false,
  device: readDeviceOverride(),
}));

export function setLifecycleServerFlag(server: boolean) {
  if (useLifecycleFlag.getState().server !== server) useLifecycleFlag.setState({ server });
}

/** Explicit opt-in / opt-out toggle for existing users on this device (Settings). */
export function setLifecycleDeviceOverride(device: boolean | null) {
  try {
    if (device === null) localStorage.removeItem(DEVICE_FLAG_KEY);
    else localStorage.setItem(DEVICE_FLAG_KEY, device ? "1" : "0");
  } catch {
    // locked-down browser
  }
  useLifecycleFlag.setState({ device });
}

/**
 * Enable the new harness/execution split by default for brand-new users
 * entering onboarding, without overriding an explicit choice or existing users.
 */
export function enableLifecycleForNewUser() {
  if (DEMO_ASSIST || typeof window === "undefined") return;
  if (stored(DEVICE_FLAG_KEY) !== null) return;
  setLifecycleDeviceOverride(true);
}

const resolve = (state: FlagState) => state.device ?? state.server;

/** For code outside React (store actions). */
export function computersLifecycleOn(): boolean {
  return resolve(useLifecycleFlag.getState());
}

export function useComputersLifecycleOn(): boolean {
  return useLifecycleFlag(resolve);
}

export function useLifecycleFlagState(): {
  readonly enabled: boolean;
  readonly server: boolean;
  readonly device: boolean | null;
} {
  const server = useLifecycleFlag((state) => state.server);
  const device = useLifecycleFlag((state) => state.device);
  return { enabled: device ?? server, server, device };
}

/** After this long without the computer, a waiting chat offers "Continue in the cloud". */
export const CONTINUE_OFFER_MS = DEMO_ASSIST ? 15_000 : 5 * 60_000;
