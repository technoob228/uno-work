/**
 * The daemon routes behind the guided setup's real features (onboarding v3):
 * connectors with OAuth, a remote MCP server check, reading the project's
 * material, Telegram through Uno's shared bot, and "Add to Slack". The
 * machine talks to the console with its own identity; this interface only
 * asks its daemon. Shapes: reports/day_2026-09-25/onboarding-v3/CONTRACT.md §C.
 */
import type { EnvironmentId, ManagerSlackRoutingStatus } from "@t3tools/contracts";

import {
  AccountHttpError,
  AccountSignInRequiredError,
  accountRequest,
  accountTransport,
} from "~/account/unoAccount";
import { demoDesktop } from "~/demo/demoFlag";
import { readPrimaryEnvironmentDescriptor } from "~/environments/primary";
import { EnvironmentHttpError, environmentFetchJson } from "~/environments/http/target";

import {
  type DeviceSlackDeps,
  type DeviceSlackSyncResult,
  readDeviceSlack,
  removeDeviceSlack,
  startDeviceSlack,
} from "./deviceSlack";

interface EnvironmentScoped {
  readonly environmentId: EnvironmentId;
}

// ── Connectors ────────────────────────────────────────────────────────

/** `microsoft` (Outlook & Teams calendar) only where the console offers it. */
export type ConnectorProvider = "google-drive" | "gmail" | "notion" | "github" | "microsoft";

export interface SetupConnector {
  /** Multi-account row id from migration 327 (optional on single-account pre-migration consoles). */
  readonly id?: number | string | null;
  readonly provider: ConnectorProvider;
  readonly name: string;
  readonly description: string;
  /** The console has this provider's OAuth app; false = "Soon". */
  readonly available: boolean;
  readonly connected: boolean;
  /** The signed-in account (email, login or workspace). */
  readonly account: string | null;
  readonly accountKey?: string | null;
  readonly label?: string | null;
  readonly isDefault?: boolean;
  readonly connectedAt: string | null;
  readonly toolCount: number;
  /** The provider refused the grant: connect again. */
  readonly needsReconnect?: boolean;
}

/**
 * Why the list is unavailable (daemon `connectors.ts`):
 * - `sign_in_required` — no machine token and no account key on that
 *   computer (an older daemon says `not_cloud_computer`);
 * - `console_outdated` — the console doesn't serve a Mac's account routes yet;
 * - `console_unreachable` — the console didn't answer;
 * - `unavailable` — the daemon itself didn't answer (set by the web).
 */
export type ConnectorsUnavailableReason =
  | "sign_in_required"
  | "not_cloud_computer"
  | "console_outdated"
  | "console_unreachable"
  | "unavailable";

export interface SetupConnectorsState {
  /** False when this computer can't reach its Uno account (see `reason`). */
  readonly available: boolean;
  readonly reason: ConnectorsUnavailableReason | (string & {}) | null;
  readonly connectors: ReadonlyArray<SetupConnector>;
}

function parseAccountConnectorsState(raw: unknown): SetupConnectorsState {
  const list =
    raw !== null &&
    typeof raw === "object" &&
    Array.isArray((raw as { readonly connectors?: unknown }).connectors)
      ? ((raw as { readonly connectors: ReadonlyArray<unknown> }).connectors)
      : [];
  const connectors: SetupConnector[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const provider = typeof rec["provider"] === "string" ? rec["provider"].trim() : "";
    if (!provider) continue;
    const tools = Array.isArray(rec["tools"]) ? rec["tools"] : [];
    const connectedAt =
      typeof rec["connected_at"] === "string"
        ? rec["connected_at"]
        : typeof rec["connectedAt"] === "string"
          ? rec["connectedAt"]
          : null;
    const needsReconnect =
      rec["needs_reconnect"] === true || rec["needsReconnect"] === true;
    const rawId = rec["id"];
    const id =
      typeof rawId === "number" || typeof rawId === "string" ? rawId : undefined;
    const accountKey =
      typeof rec["account_key"] === "string"
        ? rec["account_key"]
        : typeof rec["accountKey"] === "string"
          ? rec["accountKey"]
          : undefined;
    const label =
      typeof rec["account_label"] === "string"
        ? rec["account_label"]
        : typeof rec["display_label"] === "string"
          ? rec["display_label"]
          : typeof rec["label"] === "string"
            ? rec["label"]
            : undefined;
    const isDefault =
      typeof rec["is_default"] === "boolean"
        ? rec["is_default"]
        : typeof rec["isDefault"] === "boolean"
          ? rec["isDefault"]
          : undefined;
    connectors.push({
      ...(id !== undefined ? { id } : {}),
      provider: provider as ConnectorProvider,
      name: typeof rec["name"] === "string" ? rec["name"] : provider,
      description: typeof rec["description"] === "string" ? rec["description"] : "",
      available: rec["available"] === true,
      connected: rec["connected"] === true,
      account: typeof rec["account"] === "string" ? rec["account"] : null,
      ...(accountKey !== undefined ? { accountKey } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(isDefault !== undefined ? { isDefault } : {}),
      connectedAt,
      toolCount:
        typeof rec["toolCount"] === "number"
          ? rec["toolCount"]
          : typeof rec["tool_count"] === "number"
            ? rec["tool_count"]
            : tools.length,
      ...(needsReconnect ? { needsReconnect: true } : {}),
    });
  }
  return { available: true, reason: null, connectors };
}

function isLocalDaemonUnauthenticated(reason: string | null | undefined): boolean {
  return reason === "sign_in_required" || reason === "not_cloud_computer";
}

function isDaemonSignInError(error: unknown): boolean {
  if (error instanceof EnvironmentHttpError) {
    return error.status === 401 || error.status === 403 || error.status === 409;
  }
  return false;
}

export async function listConnectors(
  input: EnvironmentScoped & {
    /** Past the server's 30-second copy: while a sign-in is awaited. */
    readonly refresh?: boolean;
  },
): Promise<SetupConnectorsState> {
  let daemonState: SetupConnectorsState | null = null;
  try {
    daemonState = await environmentFetchJson<SetupConnectorsState>({
      environmentId: input.environmentId,
      pathname: "/api/manager/connectors",
      ...(input.refresh ? { searchParams: { refresh: "1" } } : {}),
    });
    if (daemonState.available || !isLocalDaemonUnauthenticated(daemonState.reason)) {
      return daemonState;
    }
  } catch (error) {
    if (accountTransport() === "none") throw error;
  }

  if (accountTransport() === "none") {
    return daemonState ?? { available: false, reason: "sign_in_required", connectors: [] };
  }

  try {
    const raw = await accountRequest("GET", "/api/v1/work/connectors");
    return parseAccountConnectorsState(raw);
  } catch (error) {
    if (error instanceof AccountSignInRequiredError) {
      return { available: false, reason: "sign_in_required", connectors: [] };
    }
    if (error instanceof AccountHttpError && error.status === 404) {
      return { available: false, reason: "console_outdated", connectors: [] };
    }
    // The computer has no key of its own and the account didn't answer: that is
    // not "sign in", the person is signed in.
    return { available: false, reason: "console_unreachable", connectors: [] };
  }
}

export async function startConnector(
  input: EnvironmentScoped & {
    readonly provider: ConnectorProvider;
    readonly connectorId?: number | string | null;
  },
): Promise<{ readonly authorizeUrl: string }> {
  const body = input.connectorId != null ? { connector_id: input.connectorId } : {};
  try {
    return await environmentFetchJson<{ readonly authorizeUrl: string }>({
      environmentId: input.environmentId,
      pathname: `/api/manager/connectors/${input.provider}/start`,
      method: "POST",
      body,
    });
  } catch (error) {
    if (!isDaemonSignInError(error) || accountTransport() === "none") {
      throw error;
    }
    const raw = (await accountRequest(
      "POST",
      `/api/v1/work/connectors/${encodeURIComponent(input.provider)}/start`,
      body,
    )) as { readonly authorize_url?: unknown; readonly authorizeUrl?: unknown } | null;
    const authorizeUrl =
      typeof raw?.authorize_url === "string"
        ? raw.authorize_url
        : typeof raw?.authorizeUrl === "string"
          ? raw.authorizeUrl
          : "";
    if (!/^https?:\/\//.test(authorizeUrl)) {
      throw new Error("The Uno console didn't return a sign-in link.", { cause: error });
    }
    return { authorizeUrl };
  }
}

export async function updateConnectorById(input: {
  readonly connectorId: number | string;
  readonly label?: string;
  readonly isDefault?: boolean;
}): Promise<Record<string, unknown>> {
  const body: Record<string, unknown> = {};
  if (input.label !== undefined) {
    body["label"] = input.label;
    body["display_label"] = input.label;
  }
  if (input.isDefault !== undefined) {
    body["is_default"] = input.isDefault;
  }
  return (await accountRequest(
    "PATCH",
    `/api/v1/work/connectors/by-id/${encodeURIComponent(String(input.connectorId))}`,
    body,
  )) as Record<string, unknown>;
}

export async function disconnectConnector(
  input: EnvironmentScoped & {
    readonly provider: ConnectorProvider;
    readonly account?: string | null;
    readonly connectorId?: number | string | null;
  },
): Promise<{ readonly ok: boolean }> {
  // Prefer direct multi-account DELETE /api/v1/work/connectors/by-id/{id} when signed in & id is present;
  // fall back cleanly to legacy daemon query params on pre-migration consoles or local-only transports.
  if (
    input.connectorId != null &&
    String(input.connectorId).trim() !== "" &&
    accountTransport() !== "none"
  ) {
    try {
      await accountRequest(
        "DELETE",
        `/api/v1/work/connectors/by-id/${encodeURIComponent(String(input.connectorId))}`,
      );
      return { ok: true };
    } catch (cause) {
      const status = cause instanceof AccountHttpError ? cause.status : null;
      if (status !== 404 && status !== 405 && status !== 501) {
        throw cause;
      }
    }
  }
  const params = new URLSearchParams();
  if (input.connectorId != null && String(input.connectorId).trim() !== "") {
    params.set("connector_id", String(input.connectorId));
  }
  if (input.account) {
    params.set("account", input.account);
  }
  const qs = params.toString();
  const query = qs ? `?${qs}` : "";
  try {
    return await environmentFetchJson<{ readonly ok: boolean }>({
      environmentId: input.environmentId,
      pathname: `/api/manager/connectors/${input.provider}${query}`,
      method: "DELETE",
    });
  } catch (error) {
    if (!isDaemonSignInError(error) || accountTransport() === "none") {
      throw error;
    }
    await accountRequest(
      "DELETE",
      `/api/v1/work/connectors/${encodeURIComponent(input.provider)}${query}`,
    );
    return { ok: true };
  }
}

// ── GitHub of the account (git on every computer) ─────────────────────

/**
 * The account's GitHub — the Uno GitHub App, connected once and used by git
 * on every cloud computer, by site deploys and by assistants the person
 * allowed. Not the same thing as this computer's own `gh` sign-in.
 */
export interface GithubAccountState {
  /** False: "Connect GitHub" can't be offered here (not a cloud computer, older console). */
  readonly available: boolean;
  readonly reason: string | null;
  readonly connected: boolean;
  /** GitHub accounts / organisations Uno is installed on. */
  readonly accounts: ReadonlyArray<string>;
  readonly permission: "none" | "read" | "write";
}

export function getGithubAccount(input: EnvironmentScoped): Promise<GithubAccountState> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/github",
  });
}

/** The install page of the Uno GitHub App: open it with `openAuthWindow`. */
export function connectGithubAccount(
  input: EnvironmentScoped,
): Promise<{ readonly authorizeUrl: string }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/github/connect",
    method: "POST",
    body: {},
  });
}

// ── Email for your AI (the computer's own mailbox) ────────────────────

/**
 * The AI's own address on uno4.me (one per computer): for sign-ups, codes
 * and mail it writes as itself. Shown first in Connectors; hidden entirely
 * while `available` is false (the account's flag is off, not a cloud
 * computer, an older console).
 */
export interface AgentMailState {
  readonly available: boolean;
  readonly reason: string | null;
  readonly mailbox: {
    readonly address: string;
    readonly local: string;
    readonly createdAt: string | null;
    readonly dailyLimit: number | null;
    readonly sentToday: number | null;
  } | null;
}

export function getAgentMail(input: EnvironmentScoped): Promise<AgentMailState> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/mail",
  });
}

/** Rename the mailbox: 409 = taken, 422 = not allowed (the error's message says why). */
export function changeAgentMailAddress(
  input: EnvironmentScoped & { readonly local: string },
): Promise<{ readonly address: string }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/mail/address",
    method: "PUT",
    body: { local: input.local },
  });
}

// ── Your own MCP server ───────────────────────────────────────────────

export interface McpProbeResult {
  readonly ok: boolean;
  readonly toolCount: number;
  readonly toolNames: ReadonlyArray<string>;
  readonly needsAuth: boolean;
  readonly error: string | null;
}

export function probeMcpServer(
  input: EnvironmentScoped & { readonly url: string },
): Promise<McpProbeResult> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/mcp/probe",
    method: "POST",
    body: { url: input.url },
  });
}

// ── An assistant's own MCP servers (assistants D, 28.10) ──────────────

/** A server given to one assistant; only the host shows (the address may carry its key). */
export interface AssistantMcpServerView {
  readonly name: string;
  readonly host: string;
  readonly enabled: boolean;
}

export function listAssistantMcp(
  input: EnvironmentScoped & { readonly projectId: string },
): Promise<{ readonly servers: ReadonlyArray<AssistantMcpServerView> }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/assistant/mcp",
    searchParams: { projectId: input.projectId },
  });
}

export function addAssistantMcp(
  input: EnvironmentScoped & {
    readonly projectId: string;
    readonly url: string;
    readonly name?: string;
  },
): Promise<{ readonly name: string; readonly servers: ReadonlyArray<AssistantMcpServerView> }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/assistant/mcp",
    method: "POST",
    body: {
      projectId: input.projectId,
      url: input.url,
      ...(input.name ? { name: input.name } : {}),
    },
  });
}

export function removeAssistantMcp(
  input: EnvironmentScoped & { readonly projectId: string; readonly name: string },
): Promise<{ readonly servers: ReadonlyArray<AssistantMcpServerView> }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/assistant/mcp",
    searchParams: { projectId: input.projectId, name: input.name },
    method: "DELETE",
  });
}

// ── Material ──────────────────────────────────────────────────────────

export type MaterialItemState = "queued" | "reading" | "read" | "skipped" | "failed";

export interface MaterialReadItem {
  readonly name: string;
  readonly kind: "file" | "link";
  readonly state: MaterialItemState;
  readonly note: string | null;
}

export interface MaterialReadJob {
  readonly state: "running" | "done" | "failed";
  readonly items: ReadonlyArray<MaterialReadItem>;
  /** What the AI learned, one line each, naming the source. */
  readonly learned: ReadonlyArray<string>;
  /** "<project>/materials" in Cloud storage, when every file got there. */
  readonly savedToCloud: string | null;
  readonly summaryPath: string | null;
  readonly error: string | null;
}

export function startMaterialsRead(
  input: EnvironmentScoped & {
    readonly projectPath: string;
    readonly links: ReadonlyArray<string>;
  },
): Promise<{ readonly jobId: string }> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/materials/read",
    method: "POST",
    body: { projectPath: input.projectPath, links: input.links },
  });
}

export function getMaterialsRead(
  input: EnvironmentScoped & { readonly jobId: string },
): Promise<MaterialReadJob> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: `/api/manager/materials/read/${encodeURIComponent(input.jobId)}`,
  });
}

// ── Channels ──────────────────────────────────────────────────────────

export interface SharedTelegramLink {
  readonly code: string;
  readonly expiresAt: string;
  readonly botUsername: string | null;
  readonly link: string | null;
}

/** Telegram through Uno's own bot: no BotFather, just press Start. */
export function connectSharedTelegram(
  input: EnvironmentScoped & { readonly projectId: string },
): Promise<SharedTelegramLink> {
  return environmentFetchJson({
    environmentId: input.environmentId,
    pathname: "/api/manager/assistant/telegram/shared",
    method: "POST",
    body: { projectId: input.projectId },
  });
}

export interface SlackInstallState {
  /** Uno's Slack app is set up on the console. */
  readonly available: boolean;
  readonly installed: boolean;
  readonly teamName: string | null;
  readonly botUserName: string | null;
  /** The computer is listening to the installation. */
  readonly connected: boolean;
  /**
   * The desktop app on a laptop (21.10): Uno's app answers it only while Uno
   * Work is open, messages wait at Uno up to `queueTtlHours`.
   */
  readonly device?: boolean;
  readonly queueTtlHours?: number;
  /** On the desktop: sign in with Uno first. */
  readonly signInRequired?: boolean;
  /** Several computers (or Uno accounts) in the workspace; absent on an older console. */
  readonly routing?: ManagerSlackRoutingStatus;
}

/**
 * "Answer direct messages here" (true) for this account's computers in the
 * Slack workspace, or back to the cloud computer (false).
 */
export function setSlackDefault(
  input: EnvironmentScoped & { readonly projectId: string; readonly isDefault: boolean },
): Promise<ManagerSlackRoutingStatus> {
  const { environmentId, ...body } = input;
  return environmentFetchJson({
    environmentId,
    pathname: "/api/manager/assistant/slack/default",
    method: "POST",
    body,
  });
}

/**
 * The daemon said "not a cloud computer" and this window is the desktop app
 * looking at its own laptop: "Add to Slack" then goes through the desktop's
 * own sign-in (lib/deviceSlack.ts). A remote environment that isn't a cloud
 * computer (a self-hosted daemon) keeps the plain 409.
 */
function takesDeviceSlackPath(error: unknown, environmentId: EnvironmentId): boolean {
  return (
    error instanceof EnvironmentHttpError &&
    error.status === 409 &&
    error.message.includes("not_cloud_computer") &&
    // The demo's "desktop app" switch (?demo=assist&platform=desktop) has no desktop bridge.
    (accountTransport() === "desktop" || demoDesktop()) &&
    readPrimaryEnvironmentDescriptor()?.environmentId === environmentId
  );
}

function deviceSlackDeps(environmentId: EnvironmentId): DeviceSlackDeps {
  return {
    account: (method, path, body) => accountRequest(method, path, body),
    sync: (body) =>
      environmentFetchJson<DeviceSlackSyncResult>({
        environmentId,
        pathname: "/api/manager/assistant/slack/device",
        method: "POST",
        body,
      }),
    forget: (projectId) =>
      environmentFetchJson({
        environmentId,
        pathname: "/api/manager/assistant/slack/device",
        method: "DELETE",
        searchParams: { projectId },
      }),
    isSignInRequired: (error) => error instanceof AccountSignInRequiredError,
    statusOf: (error) => (error instanceof AccountHttpError ? error.status : null),
  };
}

export async function startSlackInstall(
  input: EnvironmentScoped & { readonly projectId: string },
): Promise<{ readonly available: boolean; readonly authorizeUrl: string | null }> {
  try {
    return await environmentFetchJson({
      environmentId: input.environmentId,
      pathname: "/api/manager/assistant/slack/install",
      method: "POST",
      body: { projectId: input.projectId },
    });
  } catch (error) {
    if (!takesDeviceSlackPath(error, input.environmentId)) throw error;
    return startDeviceSlack(deviceSlackDeps(input.environmentId));
  }
}

export async function getSlackInstall(
  input: EnvironmentScoped & { readonly projectId: string },
): Promise<SlackInstallState> {
  try {
    return await environmentFetchJson({
      environmentId: input.environmentId,
      pathname: "/api/manager/assistant/slack/install",
      searchParams: { projectId: input.projectId },
    });
  } catch (error) {
    if (!takesDeviceSlackPath(error, input.environmentId)) throw error;
    return readDeviceSlack(deviceSlackDeps(input.environmentId), input.projectId);
  }
}

export async function removeSlackInstall(
  input: EnvironmentScoped & { readonly projectId: string },
): Promise<unknown> {
  try {
    return await environmentFetchJson({
      environmentId: input.environmentId,
      pathname: "/api/manager/assistant/slack/install",
      method: "DELETE",
      searchParams: { projectId: input.projectId },
    });
  } catch (error) {
    if (!takesDeviceSlackPath(error, input.environmentId)) throw error;
    await removeDeviceSlack(deviceSlackDeps(input.environmentId), input.projectId);
    return { ok: true };
  }
}

/**
 * Origin the sign-in callback page will post from: the `redirect_uri` of the
 * provider's authorize URL (the console's OAuth callback), else the authorize
 * URL's own origin. Null when neither parses — then no message is trusted.
 */
export function expectedAuthCallbackOrigin(authorizeUrl: string): string | null {
  try {
    const url = new URL(authorizeUrl);
    const redirect = url.searchParams.get("redirect_uri");
    return new URL(redirect ?? url.href).origin;
  } catch {
    return null;
  }
}

/** A sign-in result only counts from our popup, posted by the expected origin. */
export function isTrustedAuthMessage(
  event: Pick<MessageEvent, "origin" | "source" | "data">,
  expected: {
    readonly origin: string | null;
    readonly popup: unknown;
    readonly messageType: string;
  },
): boolean {
  if (expected.origin === null || expected.origin === "null") return false;
  if (expected.popup === null || expected.popup === undefined) return false;
  if (event.origin !== expected.origin || event.source !== expected.popup) return false;
  const data = event.data as { readonly type?: unknown } | null;
  return typeof data === "object" && data !== null && data.type === expected.messageType;
}

/**
 * Opens a provider's sign-in in a small window (a popup keeps Uno Work
 * where it is). Resolves when the console's callback page reports back
 * (`postMessage` {type, ok} from that popup and the callback's origin) or
 * the window closes. Popup blocked → a new tab.
 *
 * `external`: no window of ours came up — the desktop app hands `window.open`
 * to the system browser, a blocker may refuse it. Then "closed" says nothing
 * about the person being done: they come back to this window when they are.
 */
export function openAuthWindow(
  url: string,
  messageType: "uno-connector" | "uno-slack",
): Promise<{ readonly ok: boolean; readonly closed: boolean; readonly external: boolean }> {
  return new Promise((resolve) => {
    const width = 520;
    const height = 680;
    const left = Math.max(0, window.screenX + (window.outerWidth - width) / 2);
    const top = Math.max(0, window.screenY + (window.outerHeight - height) / 2);
    const popup = window.open(
      url,
      "uno-auth",
      `popup=yes,width=${width},height=${height},left=${Math.round(left)},top=${Math.round(top)}`,
    );
    let done = false;
    const external = popup === null;
    const finish = (result: { ok: boolean; closed: boolean }) => {
      if (done) return;
      done = true;
      window.removeEventListener("message", onMessage);
      window.clearInterval(timer);
      resolve({ ...result, external });
    };
    const expectedOrigin = expectedAuthCallbackOrigin(url);
    const onMessage = (event: MessageEvent) => {
      if (!isTrustedAuthMessage(event, { origin: expectedOrigin, popup, messageType })) return;
      const data = event.data as { readonly ok?: unknown };
      finish({ ok: data.ok === true, closed: false });
    };
    window.addEventListener("message", onMessage);
    const timer = window.setInterval(() => {
      if (!popup || popup.closed) finish({ ok: false, closed: true });
    }, 700);
  });
}
