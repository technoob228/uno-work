/**
 * Interface over the air — the shell side that main.ts calls. Keeps main.ts
 * thin; everything that decides trust lives in `manifest.ts` / `cache.ts`.
 *
 * - `prepareUiForLaunch` — before the 2.0 daemon starts: pick the verified
 *   cached UI or the built-in one; the dir goes to apps/server2 via bootstrap.
 * - `UiHealthWatch` — a cached UI that does not reach content-ready in 20 s or
 *   crashes twice in 10 min is marked bad; the shell relaunches on built-in.
 * - `checkForUiUpdate` — after content-ready, quietly fetch the account's
 *   channel manifest and install a newer signed version for the NEXT launch.
 *
 * Nothing here shows anything to the person; failures are log lines.
 */
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  chooseUiRoot,
  installUiVersion,
  markUiVersionBad,
  pruneUiCache,
  readUiOtaState,
  recordActiveUiVersion,
  writeUiOtaState,
  type UiRootChoice,
} from "./cache.ts";
import { UI_PUBLIC_KEYS, uiPublicKeysConfigured } from "./keys.ts";
import { UiOtaError, type UiRuntimeEnvironment } from "./manifest.ts";

export const UI_SAFE_MODE_FLAG = "--safe-mode";
const SAFE_MODE_NEXT_FILE = "safe-mode-next";
const CONTENT_READY_TIMEOUT_MS = 20_000;
const CRASH_WINDOW_MS = 10 * 60_000;
const MAX_BLOB_BYTES = 64 * 1024 * 1024;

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

/** Over-the-air UI is on only for the packaged 2.0 shell with real keys. */
export function uiOtaEnabled(input: {
  readonly isPackaged: boolean;
  readonly uno2Running: boolean;
}): boolean {
  return (
    input.isPackaged &&
    input.uno2Running &&
    uiPublicKeysConfigured() &&
    process.env.UNO_WORK_UI_OTA_DISABLE !== "1"
  );
}

export function prepareUiForLaunch(input: {
  readonly root: string;
  readonly builtinDir: string;
  readonly env: UiRuntimeEnvironment;
  readonly safeMode: boolean;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}): UiRootChoice {
  let choice: UiRootChoice;
  try {
    choice = chooseUiRoot({
      root: input.root,
      builtinDir: input.builtinDir,
      keys: UI_PUBLIC_KEYS,
      env: input.env,
      safeMode: input.safeMode,
    });
  } catch (error) {
    input.log("[ui-ota] choice failed, using built-in", { error: String(error) });
    return { source: "builtin", dir: input.builtinDir, serial: 0, skipped: [String(error)] };
  }
  recordActiveUiVersion(input.root, choice.source === "cache" ? choice.serial : undefined);
  pruneUiCache(input.root);
  input.log("[ui-ota] interface for this launch", {
    source: choice.source,
    serial: choice.serial,
    version: choice.version ?? null,
    safeMode: input.safeMode,
    skipped: choice.skipped.slice(0, 5),
  });
  return choice;
}

/**
 * Watches a cached UI after launch. `onBad` must relaunch the app (the daemon
 * serves the static dir chosen at its start).
 */
export interface UiHealthWatchInput {
  readonly root: string;
  readonly choice: UiRootChoice;
  readonly onBad: (reason: string) => void;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}

export class UiHealthWatch {
  private readonly crashes: number[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private settled = false;

  private readonly input: UiHealthWatchInput;

  constructor(input: UiHealthWatchInput) {
    this.input = input;
    if (input.choice.source !== "cache") {
      this.settled = true;
      return;
    }
    this.timer = setTimeout(() => this.fail("no content-ready in 20 s"), CONTENT_READY_TIMEOUT_MS);
    this.timer.unref?.();
  }

  contentReady(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  rendererGone(now = Date.now()): void {
    if (this.input.choice.source !== "cache" || this.settled) return;
    this.crashes.push(now);
    while (this.crashes.length > 0 && now - (this.crashes[0] ?? 0) > CRASH_WINDOW_MS) {
      this.crashes.shift();
    }
    if (this.crashes.length >= 2) this.fail("renderer crashed twice in 10 min");
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.settled = true;
  }

  private fail(reason: string): void {
    if (this.settled) return;
    this.settled = true;
    if (this.timer) clearTimeout(this.timer);
    const serial = this.input.choice.serial;
    writeUiOtaState(this.input.root, markUiVersionBad(readUiOtaState(this.input.root), serial));
    this.input.log("[ui-ota] interface version marked bad, back to the previous one", {
      serial,
      reason,
    });
    this.input.onBad(reason);
  }
}

interface ManifestAnswer {
  readonly channel?: unknown;
  readonly version?: unknown;
  readonly manifest?: unknown;
  readonly sig_slhdsa?: unknown;
  readonly sig_ed25519?: unknown;
}

/**
 * Quiet background update. Installs a newer signed version for the next
 * launch; returns its serial or null. Never throws.
 */
export async function checkForUiUpdate(input: {
  readonly root: string;
  readonly current: UiRootChoice;
  readonly env: UiRuntimeEnvironment;
  readonly fetchManifest: () => Promise<{ readonly status: number; readonly body: unknown }>;
  readonly blobUrl: (sha256: string) => string;
  readonly fetch: (url: string) => Promise<Response>;
  readonly log: (message: string, details?: Record<string, unknown>) => void;
}): Promise<number | null> {
  try {
    const answer = await input.fetchManifest();
    if (answer.status !== 200 || typeof answer.body !== "object" || answer.body === null) {
      input.log("[ui-ota] no manifest", { status: answer.status });
      return null;
    }
    const body = answer.body as ManifestAnswer;
    if (body.channel === "builtin" || typeof body.manifest !== "string") return null;
    if (typeof body.sig_slhdsa !== "string" || typeof body.sig_ed25519 !== "string") {
      input.log("[ui-ota] manifest without signatures ignored");
      return null;
    }
    const manifestBytes = new Uint8Array(Buffer.from(body.manifest, "base64"));
    const installed = await installUiVersion({
      root: input.root,
      keys: UI_PUBLIC_KEYS,
      manifestBytes,
      sigs: { slhdsa: body.sig_slhdsa, ed25519: body.sig_ed25519 },
      env: input.env,
      now: new Date(),
      fetchBlob: async (sha256, size) => {
        if (size > MAX_BLOB_BYTES) throw new UiOtaError("download-failed", "file too large");
        const res = await input.fetch(input.blobUrl(sha256));
        if (!res.ok) throw new UiOtaError("download-failed", `blob ${sha256}: HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      },
    });
    if (installed.serial <= input.current.serial) return null;
    input.log("[ui-ota] new interface ready for the next launch", {
      version: installed.version,
      serial: installed.serial,
      channel: typeof body.channel === "string" ? body.channel : null,
    });
    return installed.serial;
  } catch (error) {
    input.log("[ui-ota] update skipped", {
      code: error instanceof UiOtaError ? error.code : "error",
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
