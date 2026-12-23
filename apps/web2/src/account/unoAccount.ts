/**
 * The Uno account lives in the INTERFACE — the person signed in here — not on
 * a machine. Everything account-level (the list of computers, adding one,
 * waking or connecting one) goes from this interface to the console on the
 * person's behalf:
 *
 * - browser on app.uno4.work → same-origin `/_account/...`, served by the
 *   console itself with the person's entry session (HttpOnly cookie; no token
 *   ever reaches this page's JS). `X-Uno-Account` is the CSRF guard;
 * - desktop app → the main process, which holds the person's token from
 *   "Sign in with Uno" in the OS keychain (the renderer never sees it);
 * - anything else (a computer's own address, a self-hosted daemon in a
 *   browser) → not available here: open app.uno4.work instead.
 *
 * A machine never holds the account key; it has its own narrow identity.
 */
import type { QueryClient } from "@tanstack/react-query";
import type {
  UnoBoxConnection,
  UnoBoxCreateJobStatus,
  UnoCloudBoxPowerInput,
  UnoCloudConnectBoxInput,
  UnoCloudCreateBoxInput,
  UnoCloudCreateBoxResult,
  UnoCloudCreateBoxStatusInput,
  UnoCloudState,
} from "@t3tools/contracts";
import {
  ControlPlaneHttpError,
  asNullableString,
  asNumber,
  asString,
  parseUnoBoxConnection,
  parseUnoBoxList,
  retryWhileWorkMachineStarts,
} from "@t3tools/shared/unoCloud";
import {
  isTerminalUnoBoxCreateJobState,
  runUnoBoxProvisionJob,
  type UnoBoxProvisionClient,
} from "@t3tools/shared/unoBoxProvision";

import { DEMO } from "../demo/demoFlag";
import { isWorkProxyHost } from "../hooks/useDirectMachineAddress";
import { isWebLite } from "../lite/flag";
import { samplesOnly } from "../uno2/sampleData";
import {
  recordAccountIdentity,
  registerAccountBridge,
  resetAccountIdentity,
  runAccountSignOutHooks,
} from "./accountIdentity";

export const UNO_WORK_URL = "https://app.uno4.work";

export type AccountTransport = "work-proxy" | "desktop" | "none";

export function accountTransport(): AccountTransport {
  if (typeof window === "undefined") return "none";
  // `?demo=1`: made-up bots and accounts on the screen, so nothing real is read or changed.
  if (!DEMO && samplesOnly()) return "none";
  if (window.desktopBridge?.unoAccount) return "desktop";
  // The mock (?demo=w0138) answers /_account in the page (demo/demoBoot.ts).
  if (DEMO) return "work-proxy";
  if (window.location?.hostname && isWorkProxyHost(window.location.hostname)) return "work-proxy";
  // The lite build is only ever served by the Work proxy itself (same origin as
  // /_account: app.uno4.work or the account's own <label>.uno4.work), whatever
  // name the host goes by.
  if (isWebLite) return "work-proxy";
  return "none";
}

export class AccountSignInRequiredError extends Error {
  constructor(message = "Sign in with Uno to see and add your computers.") {
    super(message);
    this.name = "AccountSignInRequiredError";
  }
}

export class AccountUnavailableError extends Error {
  constructor() {
    super("Your computers are managed at app.uno4.work or in the Uno Work app.");
    this.name = "AccountUnavailableError";
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * A refusal from the console with its whole answer: the message keeps the
 * first 200 characters (what older callers match codes in), `body` keeps all
 * of it for answers that carry more than a code (409 PEAK_EXCEEDED with
 * `run_on_boosts`).
 */
export class AccountHttpError extends ControlPlaneHttpError {
  readonly body: unknown;
  /** The console's `Retry-After`, in ms, when it sent one. */
  readonly retryAfterMs: number | null;
  constructor(status: number, message: string, body: unknown, retryAfterMs: number | null = null) {
    super(status, message);
    this.name = "AccountHttpError";
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Whole seconds of a `Retry-After` header (an HTTP date is ignored) in ms, else null. */
function retryAfterMsOf(seconds: string | number | null | undefined): number | null {
  if (typeof seconds === "number")
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null;
  if (!seconds || !/^\d{1,6}$/.test(seconds.trim())) return null;
  return Number(seconds.trim()) * 1000;
}

function errorFrom(status: number, body: unknown, retryAfterMs: number | null = null): Error {
  if (status === 401) return new AccountSignInRequiredError();
  // After "Stop everything & report" nothing wakes the computers in the
  // background (Settings → Security); the server says so in plain words.
  if (
    body &&
    typeof body === "object" &&
    (body as { error?: unknown }).error === "SECURITY_HOLD" &&
    typeof (body as { detail?: unknown }).detail === "string"
  ) {
    return new AccountHttpError(status, (body as { detail: string }).detail, body, retryAfterMs);
  }
  const detail =
    typeof body === "string" ? body : body && typeof body === "object" ? JSON.stringify(body) : "";
  return new AccountHttpError(
    status,
    detail ? `${status}: ${detail.slice(0, 200)}` : `HTTP ${status}`,
    body,
    retryAfterMs,
  );
}

/**
 * GET /auth/me is asked by five places at once when a fresh computer opens
 * (account state, setup steps, assistants, default AI): four parallel calls of
 * 0.4–0.75 s each through the console held Home back (16.10, Create → Home).
 * One request in flight serves them all; its answer is reused for a moment.
 */
const AUTH_ME_REUSE_MS = 2_000;
let authMeShared: { readonly at: number; readonly answer: Promise<unknown> } | null = null;

function recordAuthMeIdentity(me: unknown): void {
  if (!me || typeof me !== "object") return;
  const id = (me as { readonly id?: unknown }).id;
  if (typeof id !== "number" || !Number.isFinite(id)) return;
  recordAccountIdentity(String(id));
}

async function runSignOutCleanup(): Promise<void> {
  authMeShared = null;
  await runAccountSignOutHooks();
}

/** Extra request headers the console reads (only `Idempotency-Key` today). */
export interface AccountRequestOptions {
  readonly headers?: Readonly<Record<string, string>>;
}

/** One call to the console API as the signed-in person. */
export async function accountRequest(
  method: Method,
  path: string,
  body?: unknown,
  options?: AccountRequestOptions,
): Promise<unknown> {
  if (method === "GET" && path === "/auth/me" && body === undefined) {
    const now = Date.now();
    if (authMeShared === null || now - authMeShared.at > AUTH_ME_REUSE_MS) {
      const answer = sendAccountRequest(method, path, body).then((me) => {
        recordAuthMeIdentity(me);
        return me;
      });
      const entry = { at: now, answer };
      authMeShared = entry;
      // A refusal is never reused: the next caller asks again.
      answer.catch((error) => {
        if (error instanceof AccountSignInRequiredError) resetAccountIdentity();
        if (authMeShared === entry) authMeShared = null;
      });
    }
    // Callers read the profile; each gets its own copy to be safe.
    return authMeShared.answer.then((me) => (me === null ? me : structuredClone(me)));
  }
  return sendAccountRequest(method, path, body, options);
}

/** Forget the shared /auth/me answer (sign-in changed, tests). */
export function resetAccountAuthMeCache(): void {
  authMeShared = null;
  resetAccountIdentity();
}

registerAccountBridge({
  getTransport: accountTransport,
  fetchMe: () => accountRequest("GET", "/auth/me"),
});

/** Query roots that hold answers from the Uno account (menus, Settings, Security, computers, Work 2.0). */
const ACCOUNT_QUERY_ROOTS = [
  ["workspace"],
  ["account"],
  ["computers"],
  ["myComputer"],
  ["uno2"],
] as const;

/**
 * The interface signed in or out: forget the shared /auth/me answer and every
 * cached account answer, so Settings → Computer, Security and the menus stop
 * showing "Sign in with Uno" (or stop showing the old account). Sign-out
 * resets (drops the data at once), sign-in refetches.
 */
export async function refreshAccountQueries(
  queryClient: QueryClient,
  change: "signed-in" | "signed-out",
): Promise<void> {
  if (change === "signed-out") {
    await runSignOutCleanup();
  } else {
    resetAccountAuthMeCache();
  }
  await Promise.all(
    ACCOUNT_QUERY_ROOTS.map((queryKey) =>
      change === "signed-in"
        ? queryClient.invalidateQueries({ queryKey })
        : queryClient.resetQueries({ queryKey }),
    ),
  );
  if (change === "signed-in" && accountTransport() !== "none") {
    void accountRequest("GET", "/auth/me").catch(() => undefined);
  }
}

/** Browser sign-out: clear local account files first, then navigate to /logout. */
export async function signOutWebAccount(logoutUrl = "/logout"): Promise<void> {
  // Never let a stalled browser database block signing out.
  await Promise.race([
    runSignOutCleanup(),
    new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
  ]);
  if (typeof window !== "undefined") {
    window.location.href = logoutUrl;
  }
}

async function sendAccountRequest(
  method: Method,
  path: string,
  body?: unknown,
  options?: AccountRequestOptions,
): Promise<unknown> {
  const transport = accountTransport();
  const extraHeaders = options?.headers;
  if (transport === "desktop") {
    const bridge = window.desktopBridge!.unoAccount!;
    const result = await bridge.request({
      method,
      path,
      ...(body === undefined ? {} : { body }),
      ...(extraHeaders ? { headers: extraHeaders } : {}),
    });
    if (result.status < 200 || result.status >= 300) {
      throw errorFrom(result.status, result.body, retryAfterMsOf(result.retryAfterS));
    }
    return result.body;
  }
  if (transport === "work-proxy") {
    const response = await fetch(`/_account${path}`, {
      method,
      credentials: "same-origin",
      headers: {
        ...extraHeaders,
        "X-Uno-Account": "1",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // keep text
    }
    if (!response.ok) {
      throw errorFrom(response.status, parsed, retryAfterMsOf(response.headers.get("retry-after")));
    }
    return parsed;
  }
  throw new AccountUnavailableError();
}

function disconnected(error: string | null): UnoCloudState {
  return { connected: false, account: null, boxes: [], fetchedAt: new Date().toISOString(), error };
}

async function loadState(): Promise<UnoCloudState> {
  if (accountTransport() === "none") return disconnected(null);
  let me: Record<string, unknown>;
  try {
    me = (await accountRequest("GET", "/auth/me")) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AccountSignInRequiredError) return disconnected(null);
    return disconnected(error instanceof Error ? error.message : String(error));
  }
  let boxesError: string | null = null;
  const boxes = await accountRequest("GET", "/api/v1/boxes").then(parseUnoBoxList, (error) => {
    boxesError = error instanceof Error ? error.message : String(error);
    return [];
  });
  return {
    connected: true,
    account: {
      userId: asNumber(me["id"], -1),
      username: asString(me["username"]),
      email: asNullableString(me["email"]),
      balance: asNumber(me["balance"]),
      llmBalance: asNumber(me["llm_balance"]),
      ...(me["one_wallet"] === true ? { oneWallet: true } : {}),
      role: asString(me["role"]) || "user",
    },
    boxes,
    fetchedAt: new Date().toISOString(),
    error: boxesError,
  };
}

const provisionClient: UnoBoxProvisionClient = {
  getWorkImage: () => accountRequest("GET", "/api/v1/work/image"),
  launchImage: (imageId, body) => accountRequest("POST", `/api/v1/images/${imageId}/launch`, body),
  createPlainBox: () =>
    Promise.reject(new Error("Uno Work computers are created from the Uno Work image only.")),
  getBox: (boxId) => accountRequest("GET", `/api/v1/boxes/${boxId}`),
  listPorts: (boxId) => accountRequest("GET", `/api/v1/boxes/${boxId}/ports`),
  openPort: (boxId, port) => accountRequest("POST", `/api/v1/boxes/${boxId}/ports`, { port }),
  createWorkSession: (boxId) => accountRequest("POST", `/api/v1/boxes/${boxId}/work/session`, {}),
  probeDaemonAddress: async (baseUrl) => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      const response = await fetch(`${baseUrl}/.well-known/t3/environment`, {
        signal: controller.signal,
        cache: "no-store",
      }).finally(() => clearTimeout(timer));
      return response.ok;
    } catch {
      return false;
    }
  },
};

interface CreateJobRecord {
  readonly name: string;
  status: UnoBoxCreateJobStatus;
}
const createJobs = new Map<string, CreateJobRecord>();

/** Same shape as the daemon's `uno.cloud.*`, served by the interface's account. */
export const interfaceUnoCloud = {
  getState: (_input?: { readonly refresh?: boolean | undefined }): Promise<UnoCloudState> =>
    loadState(),
  boxPower: async (input: UnoCloudBoxPowerInput): Promise<UnoCloudState> => {
    await accountRequest("POST", `/api/v1/boxes/${input.boxId}/${input.action}`, {});
    return loadState();
  },
  connectBox: async (input: UnoCloudConnectBoxInput): Promise<UnoBoxConnection> => {
    // A computer that was just created or woken answers "still starting":
    // wait for it instead of failing the person's click.
    const raw = await retryWhileWorkMachineStarts(() =>
      accountRequest("POST", `/api/v1/boxes/${input.boxId}/work/session`, {}),
    );
    const connection = parseUnoBoxConnection(raw, input.boxId);
    if (!connection) throw new Error("Uno did not return a link to the computer.");
    return connection;
  },
  createBox: async (input: UnoCloudCreateBoxInput): Promise<UnoCloudCreateBoxResult> => {
    const name = input.name.trim();
    if (!name) throw new Error("Give the computer a name.");
    for (const [jobId, record] of createJobs) {
      if (record.name === name && !isTerminalUnoBoxCreateJobState(record.status.state)) {
        return { jobId };
      }
    }
    const jobId = crypto.randomUUID();
    const record: CreateJobRecord = { name, status: { jobId, state: "creating" } };
    createJobs.set(jobId, record);
    void runUnoBoxProvisionJob(
      {
        jobId,
        name,
        ramMb: input.ramMb,
        vcpu: input.vcpu,
        diskGb: input.diskGb,
        computerRole: input.computerRole,
        assistant: input.assistant,
        machineClass: input.machineClass,
      },
      {
        client: provisionClient,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
        onStatus: (status) => {
          record.status = status;
        },
      },
    ).catch((cause: unknown) => {
      record.status = {
        jobId,
        state: "failed",
        message: cause instanceof Error ? cause.message : String(cause),
      };
    });
    return { jobId };
  },
  createBoxStatus: async (input: UnoCloudCreateBoxStatusInput): Promise<UnoBoxCreateJobStatus> => {
    const record = createJobs.get(input.jobId);
    if (!record) throw new Error("The computer is no longer being created here. Check the list.");
    return record.status;
  },
};
