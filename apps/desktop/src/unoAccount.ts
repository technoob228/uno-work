/**
 * "Sign in with Uno" for the desktop app — the Uno account belongs to the
 * interface (this app, on the person's computer), not to any machine.
 *
 *   1. listen on 127.0.0.1:<random port>;
 *   2. open the console page /work/desktop?port&state&device in the browser —
 *      the person is (or gets) logged in there and presses Allow;
 *   3. the console redirects the browser to 127.0.0.1:<port>/uno-callback
 *      with a single-use code (120 s) bound to our random state;
 *   4. we exchange the code for a user token with the single `work:interface`
 *      scope (console: POST /api/v1/work/desktop-token).
 *
 * The token is encrypted with Electron safeStorage (the macOS Keychain) and
 * never leaves the main process: the renderer asks for account calls through
 * `request`, which only accepts the same allowlist the console enforces.
 */
import * as Crypto from "node:crypto";
import * as FS from "node:fs";
import * as Http from "node:http";
import * as OS from "node:os";
import * as Path from "node:path";

import type {
  DesktopUnoAccountRequest,
  DesktopUnoAccountResponse,
  DesktopUnoAccountStatus,
} from "@t3tools/contracts";
import {
  UNO2_DESKTOP_BOTS_PROBE_PATH,
  type Uno2BotsProbeResponse,
} from "@t3tools/shared/uno2Eligibility";

import { UnoAiKey } from "./unoAiKey.ts";

export const UNO_CONSOLE_URL = (
  process.env.UNO_WORK_DEV_CONSOLE_URL?.trim() || "https://console.uno.place"
).replace(/\/+$/, "");

const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const SIGN_OUT_TIMEOUT_MS = 10_000;

export interface SecretCodec {
  readonly isEncryptionAvailable: () => boolean;
  readonly encryptString: (value: string) => Buffer;
  readonly decryptString: (value: Buffer) => string;
}

export interface UnoAccountDeps {
  readonly filePath: string;
  readonly codec: SecretCodec;
  readonly openExternal: (url: string) => Promise<void>;
  readonly fetch: typeof fetch;
  readonly consoleUrl?: string;
  readonly deviceName?: string;
  /** Temporary stage-only 0600 JSON `{ url, key }` override for `/api/v1/work/bots/*` before console proxy rollout. */
  readonly directBotsConfigPath?: string;
  /** Debug-only localhost override (`http://127.0.0.1:PORT`) for `/api/v1/work/bots/*` when Spark is unavailable. */
  readonly localBotsUrl?: string;
  /** Optional key for `localBotsUrl` (never sends the real Uno account token to localhost). */
  readonly localBotsKey?: string;
  /** Returns whether Uno Work 2.0 is currently enabled (default false: release-only routes & responses). */
  readonly isUno2Enabled?: () => boolean;
  /** The local server's settings.json: gets this sign-in's Uno AI key (unoAiKey.ts). */
  readonly serverSettingsPath?: string;
  /** Called when a 401 from the console wipes the stored desktop account token. */
  readonly onAuthLost?: () => void;
}

interface DirectBotsConfig {
  readonly url: string;
  readonly key: string;
}

interface StoredAccount {
  readonly token: string;
  readonly email: string | null;
  readonly userId?: number | null;
}

export interface AllowedAccountRouteRule {
  readonly method: string;
  readonly pattern: RegExp;
  readonly query?: RegExp;
}

/** Console routes the release interface may call (mirrors the console's release allowlist). */
export const RELEASE_ALLOWED_ACCOUNT_ROUTES: ReadonlyArray<AllowedAccountRouteRule> = [
  { method: "GET", pattern: /^\/auth\/me$/ },
  { method: "GET", pattern: /^\/api\/v1\/box-subscription$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/(wake|sleep|start|stop)$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/work\/session$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/ports$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/ports$/ },
  { method: "GET", pattern: /^\/api\/v1\/work\/image$/ },
  { method: "POST", pattern: /^\/api\/v1\/images\/\d+\/launch$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/machine-access$/ },
  { method: "PUT", pattern: /^\/api\/v1\/boxes\/\d+\/machine-access$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/machine-access\/revoke$/ },
  { method: "GET", pattern: /^\/api\/v1\/security\/summary$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/security\/access-log$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/security\/network$/ },
  { method: "PUT", pattern: /^\/api\/v1\/boxes\/\d+\/security\/network$/ },
  // "My Uno": the whole account in one window — plans, sites, cloud, payments,
  // roles and servers without Uno Work. Money still moves only in the console.
  { method: "GET", pattern: /^\/api\/v1\/work\/(plans|sites)$/ },
  // "Your site" from a cloud computer (18.10): a one-time link to show its
  // localhost port in the panel (web/…/preview/portPreview.ts).
  { method: "POST", pattern: /^\/api\/v1\/work\/port-preview$/ },
  { method: "POST", pattern: /^\/api\/v1\/work\/servers$/ },
  { method: "GET", pattern: /^\/api\/v1\/buckets$/ },
  { method: "GET", pattern: /^\/pay\/(history|spending)$/ },
  { method: "PATCH", pattern: /^\/api\/v1\/boxes\/\d+$/ },
  // Home's one next step, the same answer the console's Overview shows, and
  // the goal picked in Uno Work written to the account (27.09).
  { method: "GET", pattern: /^\/api\/v1\/account\/next-step$/ },
  // What the person already started: Home's next step opens the same chat (B2).
  { method: "GET", pattern: /^\/api\/v1\/account\/resume$/ },
  { method: "PUT", pattern: /^\/api\/v1\/account\/goal$/ },
  // Machine class (19.11): which class a new computer gets, and whether the
  // plan includes Performance (Max). Read only; the class goes with the launch.
  { method: "GET", pattern: /^\/api\/v1\/account\/machine-class$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/(metrics|apps)$/ },
  // "Use your own tools" (onboarding v3): a key for an agent pinned to this
  // computer, and SSH (the command, adding a public key).
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/work\/agent-keys$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/work\/agent-keys$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/boxes\/\d+\/work\/agent-keys\/\d+$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/work\/ssh$/ },
  { method: "POST", pattern: /^\/api\/v1\/boxes\/\d+\/work\/ssh-keys$/ },
  // Uno AI without a computer (28.09): the chats (the console's /ask history),
  // a turn that runs on the server and its progress, the AI meter by the
  // composer, confirming the account's email and a trial code from the chat.
  { method: "GET", pattern: /^\/api\/v1\/ai\/chats$/ },
  { method: "GET", pattern: /^\/api\/v1\/ai\/chats\/[A-Za-z0-9_-]{1,64}$/ },
  {
    method: "GET",
    pattern: /^\/api\/v1\/ai\/chats\/[A-Za-z0-9_-]{1,64}\/live$/,
    query: /^after=\d{1,5}$/,
  },
  { method: "POST", pattern: /^\/api\/v1\/ai\/chats\/[A-Za-z0-9_-]{1,64}\/turn$/ },
  { method: "GET", pattern: /^\/api\/v1\/ai\/meter$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/verify-email$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/computer\/trial$/ },
  // "Add to Slack" for this desktop app itself (21.10): Uno's Slack app answers
  // here while Uno Work is open. The console's target is this sign-in's token,
  // never a computer; the local server only gets the relay token.
  { method: "POST", pattern: /^\/api\/v1\/work\/slack\/device\/(install|relay)$/ },
  { method: "GET", pattern: /^\/api\/v1\/work\/slack\/device$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/work\/slack\/device$/ },
  // Uno Drive (w0139): "Share with a link…" for a file on this Mac uploads a
  // copy through a one-time upload address and links to it (driveShareFile.ts).
  { method: "GET", pattern: /^\/api\/v1\/drive$/ },
  { method: "POST", pattern: /^\/api\/v1\/drive\/(upload-link|shares)$/ },
  // A link the console didn't protect as asked is taken back at once — by the
  // main process itself (`revokeDriveShare`), never from the window: here it
  // would let the window revoke any Drive link of the account (review 18.12).
  // "Connect my computer" and the computers lifecycle (CONTRACT.md §4): the
  // person's own computers — list, pairing, its state, mode / name, remove —
  // and deleting a cloud computer from its menu (the console refuses the
  // plan's last one). The channel to a computer stays the machine token's.
  { method: "GET", pattern: /^\/api\/v1\/work\/computers$/ },
  { method: "POST", pattern: /^\/api\/v1\/work\/computers\/pair$/ },
  { method: "GET", pattern: /^\/api\/v1\/work\/computers\/pair\/[A-Za-z0-9-]{4,32}$/ },
  { method: "PATCH", pattern: /^\/api\/v1\/work\/computers\/\d+$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/work\/computers\/\d+$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/boxes\/\d+$/ },
  {
    method: "GET",
    pattern: /^\/api\/v1\/boxes\/\d+\/applogs$/,
    query: /^source=(auto|journal|docker)&tail=\d{1,4}$/,
  },
  // Deploy-window requests in the Inbox (13.11): see them, and the safe
  // answers — deny, close a window now, freeze all. Opening a window is not
  // here: it needs Touch ID on the gate page the console serves itself.
  { method: "GET", pattern: /^\/api\/v1\/ops-gate\/inbox$/ },
  { method: "POST", pattern: /^\/api\/v1\/ops-gate\/inbox\/\d{1,12}\/(deny|close)$/ },
  { method: "POST", pattern: /^\/api\/v1\/ops-gate\/inbox\/freeze$/ },
];

/** Additional console routes permitted only when the Uno Work 2.0 switch is enabled. */
export const UNO2_ALLOWED_ACCOUNT_ROUTES: ReadonlyArray<AllowedAccountRouteRule> = [
  // Uno Work 2.0 AI Sources, routing policy & personal cloud session (mirrors
  // `isAISourcesPath` in the console's work_interface allowlist).
  { method: "GET", pattern: /^\/api\/v1\/ai\/sources$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/sources$/ },
  { method: "PUT", pattern: /^\/api\/v1\/ai\/sources\/policy$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/sources\/chat$/ },
  { method: "GET", pattern: /^\/api\/v1\/ai\/sources\/token-vm$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/sources\/token-vm$/ },
  { method: "POST", pattern: /^\/api\/v1\/ai\/sources\/token-vm\/session$/ },
  {
    method: "PATCH",
    pattern:
      /^\/api\/v1\/ai\/sources\/(?!(?:policy|chat|scoped-tokens|token-vm)$)[A-Za-z0-9_-]{1,64}$/,
  },
  {
    method: "DELETE",
    pattern:
      /^\/api\/v1\/ai\/sources\/(?!(?:policy|chat|scoped-tokens|token-vm)$)[A-Za-z0-9_-]{1,64}$/,
  },
  {
    method: "GET",
    pattern:
      /^\/api\/v1\/ai\/sources\/(?!(?:policy|chat|scoped-tokens|token-vm)\/)[A-Za-z0-9_-]{1,64}\/models$/,
    query: /^refresh=1$/,
  },
  {
    method: "POST",
    pattern:
      /^\/api\/v1\/ai\/sources\/(?!(?:policy|chat|scoped-tokens|token-vm)\/)[A-Za-z0-9_-]{1,64}\/report-quota$/,
  },
  // Account-level connectors (Gmail, Drive, Notion, GitHub — including Wave 2 multi-account by-id).
  { method: "GET", pattern: /^\/api\/v1\/work\/connectors$/ },
  { method: "POST", pattern: /^\/api\/v1\/work\/connectors\/[a-z0-9_-]{1,32}\/(start|call)$/ },
  {
    method: "DELETE",
    pattern: /^\/api\/v1\/work\/connectors\/[a-z0-9_-]{1,32}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,256}$/,
  },
  { method: "PATCH", pattern: /^\/api\/v1\/work\/connectors\/by-id\/\d+$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/work\/connectors\/by-id\/\d+$/ },
  // Clean IP and custom proxies (Network settings).
  { method: "GET", pattern: /^\/api\/v1\/exit-ip$/ },
  { method: "POST", pattern: /^\/api\/v1\/exit-ip\/addresses\/\d+\/replace$/ },
  { method: "GET", pattern: /^\/api\/v1\/proxies$/ },
  { method: "POST", pattern: /^\/api\/v1\/proxies$/ },
  { method: "DELETE", pattern: /^\/api\/v1\/proxies\/[A-Za-z0-9_-]{1,64}$/ },
  { method: "POST", pattern: /^\/api\/v1\/proxies\/[A-Za-z0-9_-]{1,64}\/check$/ },
  { method: "PUT", pattern: /^\/api\/v1\/boxes\/\d+\/exit-ip$/ },
  { method: "GET", pattern: /^\/api\/v1\/boxes\/\d+\/egress-proxy$/ },
  { method: "PUT", pattern: /^\/api\/v1\/boxes\/\d+\/egress-proxy$/ },
  // Uno Work 2.0 Fluid Bots proxy on the console (same server-side bots key
  // as `/_bots` on web, authenticated by the desktop token).
  { method: "GET", pattern: /^\/api\/v1\/work\/bots\/health$/ },
  {
    method: "GET",
    pattern: /^\/api\/v1\/work\/bots\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "POST",
    pattern: /^\/api\/v1\/work\/bots\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "PATCH",
    pattern: /^\/api\/v1\/work\/bots\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "DELETE",
    pattern: /^\/api\/v1\/work\/bots\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  // Uno Work 2.0 Wave 2 Proactivity proxy (`/v1/proactive/*`, `/v1/deliverables`, `/v1/board`).
  { method: "GET", pattern: /^\/api\/v1\/work\/proactive\/health$/ },
  {
    method: "GET",
    pattern: /^\/api\/v1\/work\/proactive\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "POST",
    pattern: /^\/api\/v1\/work\/proactive\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "PATCH",
    pattern: /^\/api\/v1\/work\/proactive\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  {
    method: "DELETE",
    pattern: /^\/api\/v1\/work\/proactive\/v1\/[A-Za-z0-9_./:%-]{1,256}$/,
    query: /^[A-Za-z0-9_=&.%+-]{0,512}$/,
  },
  // Projects living in the account's cloud (fishcode work_projects.go): Files
  // reads and writes them with every computer off. `advance` and `hands` are
  // for computers only and are not here.
  { method: "GET", pattern: /^\/api\/v1\/work\/projects$/ },
  { method: "POST", pattern: /^\/api\/v1\/work\/projects$/ },
  {
    method: "GET",
    pattern:
      /^\/api\/v1\/work\/projects\/(?:[a-z0-9][a-z0-9._-]{0,63}|~[1-9][0-9]{0,14})(?:\/(?:tree|file|versions))?$/,
    query: /^[A-Za-z0-9_=&.%+~-]{0,2048}$/,
  },
  {
    method: "POST",
    pattern:
      /^\/api\/v1\/work\/projects\/(?:[a-z0-9][a-z0-9._-]{0,63}|~[1-9][0-9]{0,14})\/(?:changes|restore|versions\/[0-9a-f]{40}\/mark)$/,
  },
  {
    method: "DELETE",
    pattern:
      /^\/api\/v1\/work\/projects\/(?:[a-z0-9][a-z0-9._-]{0,63}|~[1-9][0-9]{0,14})\/versions\/[0-9a-f]{40}\/mark$/,
  },
  // Uno Work 2.0 Wave 2 Canonical Onboarding (compute pool, BYOS SSH, workspace synthesis, handover plan).
  { method: "POST", pattern: /^\/api\/v1\/work\/onboarding\/synthesize$/ },
  { method: "POST", pattern: /^\/api\/v1\/work\/onboarding\/handover-plan$/ },
  { method: "GET", pattern: /^\/api\/v1\/compute\/pool$/ },
  { method: "GET", pattern: /^\/api\/v1\/computers\/ssh-public-key$/ },
  { method: "POST", pattern: /^\/api\/v1\/computers\/ssh$/ },
];

export function isAllowedAccountRequest(
  method: string,
  path: string,
  options?: { readonly uno2Enabled?: boolean },
): boolean {
  const lower = path.toLowerCase();
  if (
    path.includes("#") ||
    path.includes("..") ||
    lower.includes("%2e") ||
    path.includes("\\") ||
    lower.includes("%5c") ||
    lower.includes("%00")
  ) {
    return false;
  }
  const mark = path.indexOf("?");
  const pathname = mark === -1 ? path : path.slice(0, mark);
  const query = mark === -1 ? undefined : path.slice(mark + 1);
  const matches = (rule: AllowedAccountRouteRule) =>
    rule.method === method &&
    rule.pattern.test(pathname) &&
    (query === undefined || (rule.query !== undefined && rule.query.test(query)));
  if (RELEASE_ALLOWED_ACCOUNT_ROUTES.some(matches)) {
    return true;
  }
  if (options?.uno2Enabled === true) {
    return UNO2_ALLOWED_ACCOUNT_ROUTES.some(matches);
  }
  return false;
}

function defaultDeviceName(): string {
  return (OS.hostname().replace(/\.local$/i, "") || "this computer").slice(0, 64);
}

/** Whole seconds of a `Retry-After` header (an HTTP date is ignored), else null. */
export function retryAfterSeconds(header: string | null): number | null {
  if (!header || !/^\d{1,6}$/.test(header.trim())) return null;
  return Number(header.trim());
}

export class UnoAccountService {
  private signInInFlight: Promise<DesktopUnoAccountStatus> | null = null;
  private cancelSignIn: (() => void) | null = null;
  private readonly deps: UnoAccountDeps;
  private readonly aiKey: UnoAiKey | null;

  constructor(deps: UnoAccountDeps) {
    this.deps = deps;
    this.aiKey = deps.serverSettingsPath
      ? new UnoAiKey({
          settingsPath: deps.serverSettingsPath,
          fetch: deps.fetch,
          consoleUrl: this.consoleUrl,
          token: () => this.read()?.token ?? null,
          onSignInLost: (token) => {
            if (this.read()?.token !== token) return;
            this.deps.onAuthLost?.();
            this.write(null);
          },
        })
      : null;
  }

  /**
   * Main process only: the local server gets this sign-in's Uno AI key. Called
   * at start and after a sign-in; the key itself never goes to the window's
   * account calls. Never throws.
   */
  ensureAiKey(): Promise<void> {
    return this.aiKey?.ensure() ?? Promise.resolve();
  }

  private get consoleUrl(): string {
    return (this.deps.consoleUrl ?? UNO_CONSOLE_URL).replace(/\/+$/, "");
  }

  private read(): StoredAccount | null {
    try {
      if (!this.deps.codec.isEncryptionAvailable()) return null;
      const raw = FS.readFileSync(this.deps.filePath);
      const parsed = JSON.parse(this.deps.codec.decryptString(raw)) as Partial<StoredAccount>;
      if (typeof parsed.token !== "string" || parsed.token.length === 0) {
        return null;
      }
      const userId =
        typeof parsed.userId === "number" &&
        Number.isSafeInteger(parsed.userId) &&
        parsed.userId > 0
          ? parsed.userId
          : null;
      return {
        token: parsed.token,
        email: typeof parsed.email === "string" ? parsed.email : null,
        ...(userId !== null ? { userId } : {}),
      };
    } catch {
      return null;
    }
  }

  private write(account: StoredAccount | null): void {
    if (account === null) {
      FS.rmSync(this.deps.filePath, { force: true });
      // However the sign-in ended (sign-out, revoked at the console), its AI
      // key goes with it.
      this.aiKey?.drop();
      return;
    }
    if (!this.deps.codec.isEncryptionAvailable()) {
      throw new Error("This computer can't store the sign-in securely (no keychain).");
    }
    FS.mkdirSync(Path.dirname(this.deps.filePath), { recursive: true });
    FS.writeFileSync(this.deps.filePath, this.deps.codec.encryptString(JSON.stringify(account)), {
      mode: 0o600,
    });
  }

  status(): DesktopUnoAccountStatus {
    const account = this.read();
    return { signedIn: account !== null, email: account?.email ?? null };
  }

  /**
   * Stable non-secret identifier of the currently signed-in account (main process only).
   * Prefers the numeric console user ID, falling back to normalized email or a SHA-256
   * fingerprint of the token for legacy sign-ins stored before `userId` was captured.
   */
  accountId(): string | null {
    const account = this.read();
    if (!account) return null;
    if (
      typeof account.userId === "number" &&
      Number.isSafeInteger(account.userId) &&
      account.userId > 0
    ) {
      return `user:${account.userId}`;
    }
    const email = account.email?.trim().toLowerCase();
    if (email) {
      return `email:${email}`;
    }
    const digest = Crypto.createHash("sha256").update(account.token).digest("hex").slice(0, 24);
    return `token:${digest}`;
  }

  /**
   * "Sign out" revokes the token at the console (Misha, 21.10), not only here:
   * a forgotten-but-valid token would keep this desktop's Slack relay and
   * everything else it was allowed alive. The console removes Uno's Slack
   * app of this desktop with it. Offline or the console down: the sign-in is
   * still forgotten here (the person asked to sign out), the token can be
   * revoked on the console's Tokens page.
   */
  async signOut(): Promise<DesktopUnoAccountStatus> {
    const account = this.read();
    if (account) await this.revokeSignIn(account.token);
    this.write(null);
    return this.status();
  }

  private async revokeSignIn(token: string): Promise<void> {
    try {
      const response = await this.deps.fetch(`${this.consoleUrl}/api/v1/work/desktop-token`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS),
      });
      // 401: already revoked or deleted at the console — nothing to do.
      if (!response.ok && response.status !== 401) {
        console.warn("[uno-account] the console didn't revoke the sign-in", {
          status: response.status,
        });
      }
    } catch (error) {
      console.warn("[uno-account] couldn't reach the console to revoke the sign-in", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Each click on "Sign in" opens the console page again. The person may have
   * closed the tab or pressed Cancel there: the previous attempt would wait
   * for its redirect for 5 minutes and a new click did nothing (08.12). Now a
   * new click drops the waiting receiver and starts a fresh attempt; whoever
   * waited on the old one gets the result of the new one.
   */
  signIn(): Promise<DesktopUnoAccountStatus> {
    this.cancelSignIn?.();
    const controller = new AbortController();
    const attempt: Promise<DesktopUnoAccountStatus> = this.runSignIn(controller.signal).finally(
      () => {
        if (this.signInInFlight !== attempt) return;
        this.signInInFlight = null;
        this.cancelSignIn = null;
      },
    );
    this.signInInFlight = attempt;
    this.cancelSignIn = () => controller.abort();
    return attempt;
  }

  private async runSignIn(signal: AbortSignal): Promise<DesktopUnoAccountStatus> {
    const state = Crypto.randomBytes(24).toString("base64url");
    const { port, code, close } = await waitForCallback(state);
    try {
      if (signal.aborted) return await this.newerSignIn();
      console.info("[uno-account] loopback sign-in ready", { port });
      const url = new URL(`${this.consoleUrl}/work/desktop`);
      url.searchParams.set("port", String(port));
      url.searchParams.set("state", state);
      url.searchParams.set("device", this.deps.deviceName ?? defaultDeviceName());
      await this.deps.openExternal(url.toString());
      const received = await untilAborted(code, signal);
      if (received === SUPERSEDED) return await this.newerSignIn();
      console.info("[uno-account] loopback callback received, exchanging code", { port });
      const response = await this.deps.fetch(`${this.consoleUrl}/api/v1/work/desktop-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: received, state }),
      });
      const body = (await response.json().catch(() => null)) as {
        token?: unknown;
        user?: { id?: unknown; email?: unknown };
        error?: unknown;
      } | null;
      if (!response.ok || typeof body?.token !== "string") {
        throw new Error(
          `Uno didn't finish the sign-in (${typeof body?.error === "string" ? body.error : response.status}). Try again.`,
        );
      }
      const userId =
        typeof body.user?.id === "number" && Number.isSafeInteger(body.user.id) && body.user.id > 0
          ? body.user.id
          : null;
      const previous = this.read();
      const previousId = this.accountId();
      this.write({
        token: body.token,
        email: typeof body.user?.email === "string" ? body.user.email : null,
        ...(userId !== null ? { userId } : {}),
      });
      console.info("[uno-account] sign-in saved", {
        hasEmail: typeof body.user?.email === "string" && body.user.email.length > 0,
      });
      if (previous && previous.token !== body.token) {
        this.aiKey?.drop();
        // Someone else's account from now on: the old sign-in, and the AI key
        // it holds, are over — the same as signing out first.
        if (previousId !== this.accountId()) await this.revokeSignIn(previous.token);
      }
      return this.status();
    } finally {
      close();
    }
  }

  /** A superseded attempt follows the newer one (or reports where things stand). */
  private newerSignIn(): Promise<DesktopUnoAccountStatus> {
    return this.signInInFlight ?? Promise.resolve(this.status());
  }

  private readDirectBotsConfig(): DirectBotsConfig | null {
    const configPath = this.deps.directBotsConfigPath?.trim();
    if (!configPath) return null;
    try {
      const parsed = JSON.parse(FS.readFileSync(configPath, "utf8")) as {
        url?: unknown;
        key?: unknown;
      };
      const url = typeof parsed.url === "string" ? parsed.url.trim().replace(/\/+$/, "") : "";
      const key = typeof parsed.key === "string" ? parsed.key.trim() : "";
      return url ? { url, key } : null;
    } catch {
      return null;
    }
  }

  private resolveLocalBotsUrl(): string | null {
    const raw = this.deps.localBotsUrl?.trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      if (
        parsed.protocol === "http:" &&
        (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
      ) {
        return raw.replace(/\/+$/, "");
      }
    } catch {
      // ignore invalid URL
    }
    return null;
  }

  private uno2Enabled(): boolean {
    return this.deps.isUno2Enabled?.() === true;
  }

  async request(input: DesktopUnoAccountRequest): Promise<DesktopUnoAccountResponse> {
    const uno2 = this.uno2Enabled();
    if (!isAllowedAccountRequest(input.method, input.path, { uno2Enabled: uno2 })) {
      return { status: 403, body: { error: "NOT_ALLOWED" } };
    }
    return this.send(input, { uno2Enabled: uno2 });
  }

  /**
   * Main-process only (UI over the air, `src/uiOta`): where to ask for the
   * signed UI manifest of this account's channel, with the account token.
   * Never exposed to the renderer; the answer is trusted only after the
   * shell verifies both signatures.
   */
  uiManifestRequest(): { readonly url: string; readonly token: string } | null {
    const account = this.read();
    if (!account) return null;
    return { url: `${this.consoleUrl}/api/v1/work/ui/manifest`, token: account.token };
  }

  /** Public, content-addressed UI file (`/api/v1/work/ui/blobs/<sha256>`); no account token. */
  uiBlobUrl(sha256: string): string {
    return `${this.consoleUrl}/api/v1/work/ui/blobs/${sha256}`;
  }

  /**
   * Main-process-only eligibility check (`GET /api/v1/work/bots/health`): the
   * single non-release console call permitted while Uno Work 2.0 is disabled.
   * Never exposed directly to the renderer via `request()` when 2.0 is off.
   * Returns status, parsed body, and raw Content-Type so the caller can enforce
   * strict HTTP 200 + JSON + expected body validation.
   */
  async probeUno2BotsHealth(): Promise<Uno2BotsProbeResponse> {
    const account = this.read();
    if (!account) {
      return { status: 401, body: { error: "NOT_SIGNED_IN" }, contentType: null };
    }
    const localBotsUrl = this.resolveLocalBotsUrl();
    const directBots = !localBotsUrl ? this.readDirectBotsConfig() : null;
    const targetUrl = localBotsUrl
      ? `${localBotsUrl}${UNO2_DESKTOP_BOTS_PROBE_PATH.slice("/api/v1/work/bots".length)}`
      : directBots
        ? `${directBots.url}${UNO2_DESKTOP_BOTS_PROBE_PATH.slice("/api/v1/work/bots".length)}`
        : `${this.consoleUrl}${UNO2_DESKTOP_BOTS_PROBE_PATH}`;
    const authToken = localBotsUrl
      ? this.deps.localBotsKey?.trim() || ""
      : directBots
        ? directBots.key
        : account.token;
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    };
    let status: number;
    let contentType: string | null;
    let text: string;
    try {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(8_000)
          : undefined;
      const response = await this.deps.fetch(targetUrl, {
        redirect: "error",
        method: "GET",
        headers,
        ...(signal ? { signal } : {}),
      });
      status = response.status;
      contentType = response.headers.get("content-type");
      text = await response.text();
    } catch {
      return { status: 503, body: { error: "BOTS_UNAVAILABLE" }, contentType: null };
    }
    let body: unknown = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      // keep raw text so non-JSON responses fail strict eligibility validation
    }
    return { status, body, contentType };
  }

  /**
   * Main process only (driveShareFile.ts): takes back the Drive link the
   * share handler itself just made when the console didn't protect it as
   * asked. Not reachable from the window.
   */
  async revokeDriveShare(id: number): Promise<DesktopUnoAccountResponse> {
    if (!Number.isSafeInteger(id) || id <= 0) return { status: 400, body: { error: "BAD_ID" } };
    return this.send(
      { method: "DELETE", path: `/api/v1/drive/shares/${id}` },
      { uno2Enabled: this.uno2Enabled() },
    );
  }

  private async send(
    input: DesktopUnoAccountRequest,
    options: { readonly uno2Enabled: boolean },
  ): Promise<DesktopUnoAccountResponse> {
    const account = this.read();
    if (!account) return { status: 401, body: { error: "NOT_SIGNED_IN" } };

    // Release path (switch OFF): match release/0.0.213 request & response behavior identically.
    if (!options.uno2Enabled) {
      const response = await this.deps.fetch(`${this.consoleUrl}${input.path}`, {
        method: input.method,
        headers: {
          Authorization: `Bearer ${account.token}`,
          ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
      const text = await response.text();
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
      // A revoked or deleted token: forget it so the app offers "Sign in" again.
      if (response.status === 401 && this.read()?.token === account.token) {
        this.deps.onAuthLost?.();
        this.write(null);
      }
      return { status: response.status, body };
    }

    const isBotsRoute = input.path.startsWith("/api/v1/work/bots/");
    const localBotsUrl = isBotsRoute ? this.resolveLocalBotsUrl() : null;
    const directBots = isBotsRoute && !localBotsUrl ? this.readDirectBotsConfig() : null;
    const targetUrl = localBotsUrl
      ? `${localBotsUrl}${input.path.slice("/api/v1/work/bots".length)}`
      : directBots
        ? `${directBots.url}${input.path.slice("/api/v1/work/bots".length)}`
        : `${this.consoleUrl}${input.path}`;
    const authToken = localBotsUrl
      ? this.deps.localBotsKey?.trim() || ""
      : directBots
        ? directBots.key
        : account.token;
    const idempotencyKey = options.uno2Enabled ? input.headers?.["Idempotency-Key"] : undefined;
    const headers: Record<string, string> = {
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
      // The only extra header passed on: the console replays a retried write.
      ...(typeof idempotencyKey === "string" && /^[A-Za-z0-9._:-]{8,128}$/.test(idempotencyKey)
        ? { "Idempotency-Key": idempotencyKey }
        : {}),
    };
    let response: Response;
    try {
      const signal =
        isBotsRoute &&
        typeof AbortSignal !== "undefined" &&
        typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(input.method === "GET" ? 8_000 : 25_000)
          : undefined;
      response = await this.deps.fetch(targetUrl, {
        method: input.method,
        headers,
        ...(signal ? { signal } : {}),
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
    } catch {
      if (isBotsRoute) {
        return { status: 503, body: { error: "BOTS_UNAVAILABLE" } };
      }
      throw new Error("Unable to reach Uno right now.");
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    let body: unknown;
    // A bot's stored file (a table, a PDF) must arrive byte for byte, like a picture.
    const isBotFile = isBotsRoute && input.path.includes("/v1/artifacts/") && response.ok;
    if (options.uno2Enabled && (contentType.startsWith("image/") || isBotFile)) {
      const mime = contentType.split(";")[0]?.trim() || "application/octet-stream";
      const bytes = Buffer.from(await response.arrayBuffer());
      body = { dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
    } else {
      const text = await response.text();
      body = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
    }
    // A revoked or deleted token: forget it so the app offers "Sign in" again.
    // Never wipe the desktop login on a bots upstream 401.
    if (response.status === 401 && !isBotsRoute && this.read()?.token === account.token) {
      this.deps.onAuthLost?.();
      this.write(null);
    }
    const retryAfterS = options.uno2Enabled
      ? retryAfterSeconds(response.headers.get("retry-after"))
      : null;
    return { status: response.status, body, ...(retryAfterS === null ? {} : { retryAfterS }) };
  }

  /**
   * Streams an allowlisted SSE/HTTP response chunk-by-chunk back to the caller
   * without buffering the entire reply (used for word-by-word bot streaming).
   * Permitted only while Uno Work 2.0 is enabled.
   */
  async stream(
    input: DesktopUnoAccountRequest,
    emit: (event: {
      readonly chunk?: string;
      readonly status?: number;
      readonly contentType?: string;
      readonly done?: boolean;
      readonly error?: string;
    }) => void,
    lifetime?: AbortSignal,
  ): Promise<void> {
    if (
      !this.uno2Enabled() ||
      !isAllowedAccountRequest(input.method, input.path, { uno2Enabled: true })
    ) {
      emit({ status: 403, error: "NOT_ALLOWED", done: true });
      return;
    }
    const account = this.read();
    if (!account) {
      emit({ status: 401, error: "NOT_SIGNED_IN", done: true });
      return;
    }
    const isBotsRoute = input.path.startsWith("/api/v1/work/bots/");
    const localBotsUrl = isBotsRoute ? this.resolveLocalBotsUrl() : null;
    const directBots = isBotsRoute && !localBotsUrl ? this.readDirectBotsConfig() : null;
    const targetUrl = localBotsUrl
      ? `${localBotsUrl}${input.path.slice("/api/v1/work/bots".length)}`
      : directBots
        ? `${directBots.url}${input.path.slice("/api/v1/work/bots".length)}`
        : `${this.consoleUrl}${input.path}`;
    const authToken = localBotsUrl
      ? this.deps.localBotsKey?.trim() || ""
      : directBots
        ? directBots.key
        : account.token;
    const headers: Record<string, string> = {
      Accept: "text/event-stream, application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...(input.body === undefined ? {} : { "Content-Type": "application/json" }),
    };
    let response: Response;
    try {
      const signal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(120_000)
          : undefined;
      response = await this.deps.fetch(targetUrl, {
        method: input.method,
        headers,
        signal:
          lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal ?? null),
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
      });
    } catch {
      emit({ status: 503, error: "BOTS_UNAVAILABLE", done: true });
      return;
    }
    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    emit({ status: response.status, contentType });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      emit({ status: response.status, chunk: text, error: `HTTP_${response.status}`, done: true });
      return;
    }
    if (!response.body) {
      const text = await response.text().catch(() => "");
      if (text) emit({ chunk: text });
      emit({ done: true });
      return;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const text = decoder.decode(value, { stream: true });
          if (text) emit({ chunk: text });
        }
      }
      const tail = decoder.decode();
      if (tail) emit({ chunk: tail });
      emit({ done: true });
    } catch {
      emit({ error: "STREAM_ABORTED", done: true });
    } finally {
      reader.releaseLock();
    }
  }
}

const SUPERSEDED = Symbol("superseded");

/** Waits for the redirect, or gives up as soon as a newer sign-in starts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | typeof SUPERSEDED> {
  if (signal.aborted) return Promise.resolve(SUPERSEDED);
  return new Promise((resolve, reject) => {
    const onAbort = () => resolve(SUPERSEDED);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

const CALLBACK_PAGE = (title: string, text: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:16px -apple-system,system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#222">` +
  `<div style="text-align:center"><h2>${title}</h2><p>${text}</p></div></body>`;

/** Loopback receiver for the one redirect from the console. */
export function waitForCallback(state: string): Promise<{
  port: number;
  code: Promise<string>;
  close: () => void;
}> {
  return new Promise((resolveServer, rejectServer) => {
    let settle: { resolve: (code: string) => void; reject: (error: Error) => void } | null = null;
    const code = new Promise<string>((resolve, reject) => {
      settle = { resolve, reject };
    });
    const server = Http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/uno-callback") {
        res.writeHead(404).end();
        return;
      }
      const got = url.searchParams.get("code");
      const gotState = url.searchParams.get("state");
      if (!got || gotState !== state) {
        res
          .writeHead(400, { "Content-Type": "text/html; charset=utf-8" })
          .end(CALLBACK_PAGE("Sign-in link doesn't match", "Start again from the Uno Work app."));
        return;
      }
      res
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end(CALLBACK_PAGE("You're signed in", "You can close this tab and go back to Uno Work."));
      settle?.resolve(got);
    });
    const timer = setTimeout(
      () => settle?.reject(new Error("Sign-in timed out. Try again.")),
      SIGN_IN_TIMEOUT_MS,
    );
    const close = () => {
      clearTimeout(timer);
      server.close();
    };
    code.catch(() => undefined);
    server.on("error", rejectServer);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        rejectServer(new Error("Couldn't open the sign-in receiver."));
        return;
      }
      resolveServer({ port: address.port, code, close });
    });
  });
}
