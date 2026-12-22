/**
 * The Uno AI key of the local server (Misha, 22.12): asked for right after
 * "Sign in with Uno", gone with the sign-out.
 *
 * On a cloud computer the console writes the key into the server's
 * settings.json itself (fishcode `box/work_llm_key.go`); on the person's own
 * computer nobody did, so Uno answered "This computer has no Uno AI key yet"
 * to someone who had just signed in. Here the app does the same with a key the
 * console issues to this very sign-in (`POST /api/v1/work/desktop-ai-key`):
 * it buys AI only, within the account's own limits, and the console treats it
 * as revoked as soon as the sign-in is.
 *
 * Main process only: the route is not on the window's allowlist, and the key
 * is never logged. A key the person pasted in Settings is never touched.
 */
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  DESKTOP_AI_KEY_NOTE_FILE,
  EMPTY_DESKTOP_AI_KEY_NOTE,
  parseDesktopAiKeyNote,
  type DesktopAiKeyNote,
} from "@t3tools/shared/desktopAiKey";

const AI_KEY_ROUTE = "/api/v1/work/desktop-ai-key";
const REQUEST_TIMEOUT_MS = 15_000;
/** The open part of a key, as the console stores it (fishcode `llm/keys.go`). */
const KEY_PREFIX_LENGTH = 13;
const AI_KEY_PATTERN = /^unollm_[A-Za-z0-9]{16,128}$/;
/** No network at start is common (the lid just opened): try again, ever rarer. */
const RETRY_DELAYS_MS = [15_000, 60_000, 5 * 60_000, 30 * 60_000] as const;
/** The server may have been saving its settings at that very moment. */
const RECHECK_DELAY_MS = 5_000;
const REMEMBERED_KEYS = 8;

const sha256 = (value: string) => Crypto.createHash("sha256").update(value).digest("hex");

export interface UnoAiKeyDeps {
  /** The local server's settings.json; the note lives next to it. */
  readonly settingsPath: string;
  readonly fetch: typeof fetch;
  readonly consoleUrl: string;
  /** The current sign-in's token, or null when signed out. */
  readonly token: () => string | null;
  /** The console said the sign-in itself is gone (401). */
  readonly onSignInLost: (token: string) => void;
  readonly schedule?: (run: () => void, delayMs: number) => void;
}

type SettingsFile = { readonly data: Record<string, unknown>; readonly apiKey: string } | null;

export class UnoAiKey {
  private readonly deps: UnoAiKeyDeps;
  private running: { readonly token: string; readonly done: Promise<void> } | null = null;

  constructor(deps: UnoAiKeyDeps) {
    this.deps = deps;
  }

  /** Makes sure the local server has this sign-in's key. Never throws. */
  ensure(attempt = 0): Promise<void> {
    const token = this.deps.token();
    if (token === null) return Promise.resolve();
    if (this.running?.token === token) return this.running.done;
    const done = this.run(token, attempt)
      .catch((error: unknown) => {
        this.note({ pendingSince: undefined });
        console.warn("[uno-ai-key] couldn't set up the key", { error: describe(error) });
      })
      .finally(() => {
        if (this.running?.done === done) this.running = null;
      });
    this.running = { token, done };
    return done;
  }

  /** Signed out, or signed in as someone else: takes this app's key back out. */
  drop(): void {
    try {
      this.note({ pendingSince: undefined });
      this.removeOwn();
      this.later(() => {
        // Only a leftover of a past sign-in: the current one's key stays.
        const token = this.deps.token();
        if (token === null || this.readNote().signIn !== sha256(token)) this.removeOwn();
      }, RECHECK_DELAY_MS);
    } catch (error) {
      console.warn("[uno-ai-key] couldn't remove the key", { error: describe(error) });
    }
  }

  private async run(token: string, attempt: number): Promise<void> {
    const signIn = sha256(token);
    const note = this.readNote();
    if (note.revokedSignIn === signIn) return;
    const settings = this.readSettings();
    // Broken by hand: the server reads defaults, and we don't overwrite it.
    if (settings === null) return;
    const own = this.owns(settings.apiKey, note);
    if (settings.apiKey !== "" && !own) return;
    const current = own && note.signIn === signIn ? settings.apiKey : "";
    if (current === "") this.note({ pendingSince: Date.now() });

    let response: Response;
    try {
      response = await this.deps.fetch(`${this.deps.consoleUrl}${AI_KEY_ROUTE}`, {
        method: "POST",
        redirect: "error",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(current ? { prefix: current.slice(0, KEY_PREFIX_LENGTH) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      this.retry(token, attempt, describe(error));
      return;
    }
    // Signed out or switched while the console was answering: whatever it
    // issued died with that sign-in.
    if (this.deps.token() !== token) return;

    if (response.status === 201) {
      const body = (await response.json().catch(() => null)) as { key?: unknown } | null;
      if (this.deps.token() !== token) return;
      const key = typeof body?.key === "string" ? body.key : "";
      if (!AI_KEY_PATTERN.test(key)) {
        this.retry(token, attempt, "unexpected answer");
        return;
      }
      this.put(key, signIn);
      this.later(() => {
        if (this.deps.token() === token && this.readSettings()?.apiKey === "") {
          this.put(key, signIn);
        }
      }, RECHECK_DELAY_MS);
      console.info("[uno-ai-key] this computer has its Uno AI key");
      return;
    }
    if (response.ok) {
      this.note({ pendingSince: undefined });
      return;
    }
    if (response.status === 401) {
      this.deps.onSignInLost(token);
      return;
    }
    if (response.status === 409) {
      // The owner revoked it in the console: respected until a new sign-in.
      this.note({ pendingSince: undefined, revokedSignIn: signIn });
      this.removeOwn();
      return;
    }
    if (response.status === 429 || response.status >= 500) {
      this.retry(token, attempt, `HTTP ${response.status}`);
      return;
    }
    // 403 / 404: AI is off for the account, or a console without this route.
    this.note({ pendingSince: undefined });
    console.warn("[uno-ai-key] the console gave no key", { status: response.status });
  }

  private retry(token: string, attempt: number, reason: string): void {
    // Nobody is kept waiting for a network that isn't there.
    this.note({ pendingSince: undefined });
    console.warn("[uno-ai-key] no key yet, will try again", { reason });
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
    this.later(() => {
      if (this.deps.token() === token) void this.ensure(attempt + 1);
    }, delay);
  }

  private later(run: () => void, delayMs: number): void {
    const guarded = () => {
      try {
        run();
      } catch (error) {
        console.warn("[uno-ai-key] recheck failed", { error: describe(error) });
      }
    };
    if (this.deps.schedule) this.deps.schedule(guarded, delayMs);
    else setTimeout(guarded, delayMs).unref();
  }

  private put(key: string, signIn: string): void {
    const settings = this.readSettings();
    if (settings === null) return;
    const note = this.readNote();
    // Pasted while we were asking: theirs wins.
    if (settings.apiKey !== "" && !this.owns(settings.apiKey, note)) {
      this.note({ pendingSince: undefined });
      return;
    }
    const hash = sha256(key);
    // The note first: a key in settings nobody owns could never be taken out.
    this.note({
      keys: [hash, ...note.keys.filter((entry) => entry !== hash)].slice(0, REMEMBERED_KEYS),
      signIn,
    });
    this.writeApiKey(settings.data, key);
    this.note({ pendingSince: undefined });
  }

  private removeOwn(): void {
    const settings = this.readSettings();
    if (settings !== null && this.owns(settings.apiKey, this.readNote())) {
      this.writeApiKey(settings.data, null);
    }
  }

  private owns(apiKey: string, note: DesktopAiKeyNote): boolean {
    return apiKey !== "" && note.keys.includes(sha256(apiKey));
  }

  private readSettings(): SettingsFile {
    let raw: string;
    try {
      raw = FS.readFileSync(this.deps.settingsPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { data: {}, apiKey: "" };
      throw error;
    }
    try {
      const data = JSON.parse(raw) as unknown;
      if (data === null || typeof data !== "object" || Array.isArray(data)) return null;
      const uno = (data as { uno?: { apiKey?: unknown } | null }).uno;
      return {
        data: data as Record<string, unknown>,
        apiKey: typeof uno?.apiKey === "string" ? uno.apiKey.trim() : "",
      };
    } catch {
      return null;
    }
  }

  /** The server watches the file: no restart, the key works at once. */
  private writeApiKey(data: Record<string, unknown>, key: string | null): void {
    const { apiKey: _previous, ...uno } = (data.uno ?? {}) as Record<string, unknown>;
    writePrivateJson(this.deps.settingsPath, {
      ...data,
      uno: key === null ? uno : { ...uno, apiKey: key },
    });
  }

  private get notePath(): string {
    return Path.join(Path.dirname(this.deps.settingsPath), DESKTOP_AI_KEY_NOTE_FILE);
  }

  private readNote(): DesktopAiKeyNote {
    try {
      return parseDesktopAiKeyNote(FS.readFileSync(this.notePath, "utf8"));
    } catch {
      return EMPTY_DESKTOP_AI_KEY_NOTE;
    }
  }

  private note(patch: { [K in keyof DesktopAiKeyNote]?: DesktopAiKeyNote[K] | undefined }): void {
    const before = this.readNote();
    const next = { ...before, ...patch };
    if (JSON.stringify(next) !== JSON.stringify(before)) writePrivateJson(this.notePath, next);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function writePrivateJson(filePath: string, value: unknown): void {
  FS.mkdirSync(Path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Crypto.randomBytes(4).toString("hex")}.tmp`;
  try {
    FS.writeFileSync(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    FS.renameSync(tempPath, filePath);
  } catch (error) {
    FS.rmSync(tempPath, { force: true });
    throw error;
  }
}
