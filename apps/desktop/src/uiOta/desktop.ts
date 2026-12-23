/**
 * Interface over the air — the shell side that main.ts calls. Keeps main.ts
 * thin; everything that decides trust lives in `manifest.ts` / `cache.ts`.
 *
 * - `prepareUiForLaunch` — before the 2.0 daemon starts: pick the verified
 *   cached UI or the built-in one and point `<root>/current` at it. The daemon
 *   serves `<root>/current`, so a later swap needs no daemon restart.
 * - `checkForUiUpdate` — at content-ready and every 10 minutes: the account's
 *   channel manifest → install a newer signed version → swap the pointer. The
 *   page then shows "Updated · Reload"; an idle window reloads by itself.
 * - `recordUiLoad` (cache.ts) — a version that never mounted and fails two
 *   loads in a row is marked bad; the pointer goes back to the built-in UI.
 *
 * Nothing here shows a dialog; failures are log lines.
 */
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  chooseUiRoot,
  installUiVersion,
  readBuiltinUiSerial,
  pointUiCurrent,
  pruneUiCache,
  readUiOtaState,
  recordActiveUiVersion,
  uiPointerTarget,
  versionDir,
  type UiRootChoice,
} from "./cache.ts";
import { UI_PUBLIC_KEYS, uiPublicKeysConfigured } from "./keys.ts";
import { sha256Hex, UiOtaError, type UiRuntimeEnvironment } from "./manifest.ts";

export const UI_SAFE_MODE_FLAG = "--safe-mode";
export const UI_UPDATE_INTERVAL_MS = 10 * 60_000;
export const UI_MOUNT_TIMEOUT_MS = 20_000;
/** First load after launch: the 2.0 daemon may take up to a minute to answer. */
export const UI_FIRST_MOUNT_TIMEOUT_MS = 60_000;
const SAFE_MODE_NEXT_FILE = "safe-mode-next";
const MAX_MANIFEST_RESPONSE_BYTES = 6 * 1024 * 1024;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;
const RETRY_FAILED_MANIFEST_MS = 6 * 60 * 60_000;

type Log = (message: string, details?: Record<string, unknown>) => void;

export function uiOtaRoot(stateDir: string): string {
  return Path.join(stateDir, "ui-ota");
}

/** Safe mode: `--safe-mode`, UNO_WORK_UI_SAFE_MODE=1, or a one-shot request from the menu. */
export function consumeUiSafeModeRequest(root: string, argv: ReadonlyArray<string>): boolean {
  let requested = argv.includes(UI_SAFE_MODE_FLAG) || process.env.UNO_WORK_UI_SAFE_MODE === "1";
  const flag = Path.join(root, SAFE_MODE_NEXT_FILE);
  try {
    if (FS.existsSync(flag)) {
      FS.rmSync(flag, { force: true });
      requested = true;
    }
  } catch {
    // a stuck flag must not keep the person in safe mode forever
  }
  return requested;
}

export function requestUiSafeModeOnNextLaunch(root: string): void {
  FS.mkdirSync(root, { recursive: true });
  FS.writeFileSync(Path.join(root, SAFE_MODE_NEXT_FILE), `${new Date().toISOString()}\n`);
}

/** Over-the-air UI is on only for the packaged shell with real keys. */
export function uiOtaEnabled(input: { readonly isPackaged: boolean }): boolean {
  return (
    input.isPackaged && uiPublicKeysConfigured() && process.env.UNO_WORK_UI_OTA_DISABLE !== "1"
  );
}

/**
 * Returns the dir for the daemon (`<root>/current`) and the choice, or null
 * when the pointer could not be made (the daemon then uses its built-in UI).
 */
export function prepareUiForLaunch(input: {
  readonly root: string;
  readonly builtinDir: string;
  readonly env: UiRuntimeEnvironment;
  readonly safeMode: boolean;
  readonly log: Log;
}): { readonly staticDir: string; readonly choice: UiRootChoice } | null {
  try {
    const choice = chooseUiRoot({
      root: input.root,
      builtinDir: input.builtinDir,
      keys: UI_PUBLIC_KEYS,
      env: input.env,
      safeMode: input.safeMode,
    });
    const staticDir = pointUiCurrent(input.root, uiPointerTarget(choice));
    recordActiveUiVersion(input.root, choice.source === "cache" ? choice.serial : undefined);
    pruneUiCache(input.root);
    input.log("[ui-ota] interface for this launch", {
      source: choice.source,
      serial: choice.serial,
      version: choice.version ?? null,
      safeMode: input.safeMode,
      skipped: choice.skipped.slice(0, 5),
    });
    return { staticDir, choice };
  } catch (error) {
    input.log("[ui-ota] could not prepare, the daemon uses its built-in UI", {
      error: String(error),
    });
    return null;
  }
}

/** Back to the built-in UI after a version was marked bad. */
export function fallBackToBuiltinUi(root: string, builtinDir: string, log: Log): UiRootChoice {
  pointUiCurrent(root, null);
  recordActiveUiVersion(root, undefined);
  log("[ui-ota] back on the built-in interface");
  return {
    source: "builtin",
    dir: builtinDir,
    serial: readBuiltinUiSerial(builtinDir),
    skipped: ["previous version marked bad"],
  };
}

/** Reads a response body, refusing more than `max` bytes (a hostile server must not exhaust memory). */
export async function readCappedBody(response: Response, max: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) {
    await response.body?.cancel().catch(() => {});
    throw new UiOtaError("download-failed", `response larger than ${max} bytes`);
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new UiOtaError("download-failed", `response larger than ${max} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export type UiFetch = (url: string, init?: RequestInit) => Promise<Response>;

interface ManifestAnswer {
  readonly channel?: unknown;
  readonly manifest?: unknown;
  readonly sig_slhdsa?: unknown;
  readonly sig_ed25519?: unknown;
}

/**
 * Quiet update check. Installs a newer signed version and points `current`
 * at it; returns the new choice or null. Never throws.
 */
export async function checkForUiUpdate(input: {
  readonly root: string;
  readonly current: UiRootChoice;
  readonly env: UiRuntimeEnvironment;
  readonly manifestUrl: string;
  readonly authToken: string | null;
  readonly blobUrl: (sha256: string) => string;
  readonly fetch: UiFetch;
  readonly log: Log;
  /** Manifests (sha256 of bytes) that failed recently: not downloaded again. */
  readonly recentlyFailed?: Map<string, number>;
}): Promise<UiRootChoice | null> {
  let manifestKey: string | null = null;
  try {
    if (!input.authToken) return null;
    const res = await input.fetch(input.manifestUrl, {
      headers: { Authorization: `Bearer ${input.authToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => {});
      input.log("[ui-ota] no manifest", { status: res.status });
      return null;
    }
    let body: ManifestAnswer;
    try {
      body = JSON.parse(
        new TextDecoder().decode(await readCappedBody(res, MAX_MANIFEST_RESPONSE_BYTES)),
      ) as ManifestAnswer;
    } catch (error) {
      if (error instanceof UiOtaError) throw error;
      return null;
    }
    if (typeof body !== "object" || body === null) return null;
    if (body.channel === "builtin" || typeof body.manifest !== "string") return null;
    if (typeof body.sig_slhdsa !== "string" || typeof body.sig_ed25519 !== "string") {
      input.log("[ui-ota] manifest without signatures ignored");
      return null;
    }
    const manifestBytes = new Uint8Array(Buffer.from(body.manifest, "base64"));
    manifestKey = sha256Hex(manifestBytes);
    const failedAt = input.recentlyFailed?.get(manifestKey);
    if (failedAt !== undefined && Date.now() - failedAt < RETRY_FAILED_MANIFEST_MS) return null;
    const installed = await installUiVersion({
      root: input.root,
      keys: UI_PUBLIC_KEYS,
      manifestBytes,
      sigs: { slhdsa: body.sig_slhdsa, ed25519: body.sig_ed25519 },
      env: input.env,
      now: new Date(),
      fetchBlob: async (sha256, size) => {
        if (size > MAX_BLOB_BYTES) throw new UiOtaError("download-failed", "file too large");
        const blob = await input.fetch(input.blobUrl(sha256), {
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        });
        if (!blob.ok) {
          await blob.body?.cancel().catch(() => {});
          throw new UiOtaError("download-failed", `blob ${sha256}: HTTP ${blob.status}`);
        }
        return readCappedBody(blob, size);
      },
    });
    if (installed.serial <= input.current.serial) return null;
    if (readUiOtaState(input.root).bad.includes(installed.serial)) return null;
    const dir = versionDir(input.root, installed.serial);
    // Not switched yet: the shell swaps the pointer right before the next
    // main-window load, so open pages keep their own chunks.
    input.log("[ui-ota] new interface installed; the page will offer a reload", {
      version: installed.version,
      serial: installed.serial,
      channel: typeof body.channel === "string" ? body.channel : null,
    });
    return {
      source: "cache",
      dir,
      serial: installed.serial,
      version: installed.version,
      skipped: [],
    };
  } catch (error) {
    if (manifestKey) input.recentlyFailed?.set(manifestKey, Date.now());
    input.log("[ui-ota] update skipped", {
      code: error instanceof UiOtaError ? error.code : "error",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Run in the page by the shell after a load: the real app shell sets
 * `data-uno-mounted` on <html> when it mounts (apps/web2 __root.tsx). A dead
 * bundle or the error screen never sets it. Returns null until mounted, then
 * the src of the page's module script — the shell checks it against the
 * version's index.html, so another build mounting never proves this one.
 */
export const UI_MOUNTED_PROBE = `(() => {
  if (document.documentElement.dataset.unoMounted !== "1") return null;
  const entry = document.querySelector('script[type="module"][src]');
  return entry ? entry.getAttribute("src") || "" : "";
})()`;

/** Tells the page a new interface is live ("Updated · Reload", apps/web2 UiUpdatedNotice). */
export const UI_UPDATED_EVENT_SCRIPT = `window.dispatchEvent(new CustomEvent("uno-ui-updated")); true`;

/**
 * Would loading the page again lose something unsent (a recording, a dictation,
 * an attached file)? Answered by `reloadGuards.ts` of both interfaces.
 */
const UI_RELOAD_LOSES_WORK_PROBE = `(() => {
  const ask = window.__unoReloadLosesWork;
  return typeof ask === "function" ? ask() : null;
})()`;

interface ReloadableWindow {
  readonly isDestroyed: () => boolean;
  readonly webContents: {
    readonly executeJavaScript: (code: string, userGesture?: boolean) => Promise<unknown>;
    readonly reload: () => void;
  };
}

/** Only a clear "no" counts: a page that doesn't know or can't answer is left alone. */
async function reloadLosesNothing(window: ReloadableWindow): Promise<boolean> {
  try {
    return (await window.webContents.executeJavaScript(UI_RELOAD_LOSES_WORK_PROBE, true)) === false;
  } catch {
    return false;
  }
}

/**
 * Loads the waiting interface in a window nobody uses; true when it did.
 * "Nobody" is a guess: a person recording their screen is in another app
 * (23.12), so the page is asked first. "Updated · Reload" stays in it anyway.
 */
export async function reloadIdleWindow(input: {
  readonly window: ReloadableWindow;
  readonly saveDrafts: () => Promise<unknown>;
  /** A new interface still waits to be shown. */
  readonly stillWaiting: () => boolean;
}): Promise<boolean> {
  const { window } = input;
  if (!(await reloadLosesNothing(window))) return false;
  await input.saveDrafts().catch(() => undefined);
  if (window.isDestroyed() || !(await reloadLosesNothing(window))) return false;
  if (window.isDestroyed() || !input.stillWaiting()) return false;
  window.webContents.reload();
  return true;
}

/** Switch the live UI to `choice` (right before a main-window load). */
export function activateUiChoice(root: string, choice: UiRootChoice): void {
  pointUiCurrent(root, uiPointerTarget(choice));
  recordActiveUiVersion(root, choice.source === "cache" ? choice.serial : undefined);
}
