/**
 * Active-chat and pending-send detection for safe Uno Work 2.0 switching.
 *
 * Combines two complementary sources without modifying `apps/server` or
 * `apps/server2`:
 * 1. Main-process query directly to the running local backend's existing
 *    `GET /api/orchestration/snapshot` (using the same working-turn predicate as
 *    `apps/server/src/selfUpdateTurns.ts:workingTurnsOf` and
 *    `serverRuntimeStartup.ts:reconcileProviderSessions`).
 * 2. Renderer-side unfinished sends (`uno.outbox.v1` waiting/sending entries and
 *    `uno.queued-messages.v1` unheld queued messages for the local environment),
 *    collected via IPC from live windows and/or passed by the switch UI.
 *
 * Distinct thread IDs from both sources are unioned so a chat that is both
 * running on the server and has a queued follow-up is counted once.
 *
 * @module uno2WorkProbe
 */
import Crypto from "node:crypto";

import {
  UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL,
  UNO2_PROBE_CLIENT_WORK_CHANNEL,
} from "./uno2Channels.ts";

export const UNO2_CLIENT_WORK_PROBE_TIMEOUT_MS = 500;
export const UNO2_BACKEND_WORK_QUERY_TIMEOUT_MS = 2_000;
/** Matches `QUEUED_MESSAGE_HOLD_AFTER_MS` in `queuedMessageStore.ts` (12h). */
export const UNO2_QUEUED_MESSAGE_MAX_AGE_MS = 12 * 60 * 60_000;

export interface ProbeableWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
}

export interface ProbeableWindow {
  isDestroyed(): boolean;
  readonly webContents: ProbeableWebContents;
}

export interface ProbeIpcEvent {
  readonly sender: { readonly id: number };
  readonly senderFrame?: { readonly url?: string } | null;
}

export interface ProbeIpcMain {
  on(channel: string, listener: (event: ProbeIpcEvent, ...args: unknown[]) => void): unknown;
  removeListener(
    channel: string,
    listener: (event: ProbeIpcEvent, ...args: unknown[]) => void,
  ): unknown;
}

/**
 * Extracts active working thread IDs from a `GET /api/orchestration/snapshot`
 * payload using the exact same predicate as `workingTurnsOf` and startup
 * session reconciliation: non-deleted threads whose session is `starting`,
 * `running`, or has a non-null `activeTurnId`.
 */
export function extractWorkingThreadIdsFromSnapshot(snapshot: unknown): string[] {
  if (typeof snapshot !== "object" || snapshot === null) {
    return [];
  }
  const threads = (snapshot as { threads?: unknown }).threads;
  if (!Array.isArray(threads)) {
    return [];
  }
  const ids = new Set<string>();
  for (const rawThread of threads) {
    if (typeof rawThread !== "object" || rawThread === null) continue;
    const thread = rawThread as {
      id?: unknown;
      deletedAt?: unknown;
      session?: { status?: unknown; activeTurnId?: unknown } | null;
    };
    if (typeof thread.id !== "string" || thread.id.length === 0) continue;
    if (thread.deletedAt !== null && thread.deletedAt !== undefined) continue;
    const session = thread.session;
    if (!session || typeof session !== "object") continue;
    const isWorking =
      session.status === "starting" ||
      session.status === "running" ||
      (session.activeTurnId !== null && session.activeTurnId !== undefined);
    if (isWorking) {
      ids.add(thread.id);
    }
  }
  return Array.from(ids);
}

/**
 * Parses Zustand persisted `localStorage` blobs (`uno.outbox.v1` and
 * `uno.queued-messages.v1`) and returns distinct thread IDs belonging to the
 * local environment that have unfinished sends (`waiting`/`sending` in outbox,
 * or non-held queued messages younger than 12h).
 */
export function extractClientBusyThreadIdsFromStorage(input: {
  readonly outboxRaw: string | null | undefined;
  readonly queuedRaw: string | null | undefined;
  readonly localEnvironmentId: string | null;
  readonly now?: number;
}): string[] {
  const now = input.now ?? Date.now();
  const ids = new Set<string>();

  if (typeof input.outboxRaw === "string" && input.outboxRaw.length > 0) {
    try {
      const parsed = JSON.parse(input.outboxRaw) as {
        state?: { entries?: unknown };
        entries?: unknown;
      } | null;
      const entries = parsed?.state?.entries ?? parsed?.entries;
      if (Array.isArray(entries)) {
        for (const rawEntry of entries) {
          if (typeof rawEntry !== "object" || rawEntry === null) continue;
          const entry = rawEntry as {
            environmentId?: unknown;
            threadId?: unknown;
            status?: unknown;
          };
          if (entry.status !== "waiting" && entry.status !== "sending") continue;
          if (
            input.localEnvironmentId &&
            typeof entry.environmentId === "string" &&
            entry.environmentId !== input.localEnvironmentId
          ) {
            continue;
          }
          if (typeof entry.threadId === "string" && entry.threadId.length > 0) {
            ids.add(entry.threadId);
          }
        }
      }
    } catch {
      // Ignore malformed storage JSON.
    }
  }

  if (typeof input.queuedRaw === "string" && input.queuedRaw.length > 0) {
    try {
      const parsed = JSON.parse(input.queuedRaw) as {
        state?: { queuesByThreadKey?: unknown };
        queuesByThreadKey?: unknown;
      } | null;
      const queues = parsed?.state?.queuesByThreadKey ?? parsed?.queuesByThreadKey;
      if (typeof queues === "object" && queues !== null && !Array.isArray(queues)) {
        for (const [threadKey, rawMessages] of Object.entries(queues as Record<string, unknown>)) {
          if (!Array.isArray(rawMessages) || rawMessages.length === 0) continue;
          const sep = threadKey.indexOf(":");
          const envId = sep > 0 ? threadKey.slice(0, sep) : null;
          const threadId = sep > 0 ? threadKey.slice(sep + 1) : threadKey;
          if (!threadId) continue;
          if (input.localEnvironmentId && envId && envId !== input.localEnvironmentId) {
            continue;
          }
          const hasAutoSendMessage = rawMessages.some((rawMsg) => {
            if (typeof rawMsg !== "object" || rawMsg === null) return false;
            const msg = rawMsg as { hold?: unknown; createdAt?: unknown };
            if (msg.hold === true) return false;
            if (typeof msg.createdAt === "string") {
              const createdAtMs = Date.parse(msg.createdAt);
              if (
                Number.isFinite(createdAtMs) &&
                now - createdAtMs >= UNO2_QUEUED_MESSAGE_MAX_AGE_MS
              ) {
                return false;
              }
            }
            return true;
          });
          if (hasAutoSendMessage) {
            ids.add(threadId);
          }
        }
      }
    } catch {
      // Ignore malformed storage JSON.
    }
  }

  return Array.from(ids);
}

export interface BackendActiveWorkQueryResult {
  readonly serverReachable: boolean;
  readonly localEnvironmentId: string | null;
  readonly workingThreadIds: ReadonlyArray<string>;
}

/**
 * Queries the running local desktop backend (`apps/server` or `apps/server2`)
 * for its local `environmentId` and currently working thread IDs via its
 * existing `/.well-known/t3/environment` and `/api/orchestration/snapshot`
 * endpoints.
 */
export async function queryBackendActiveWork(input: {
  readonly backendHttpUrl: string;
  readonly cookieHeader: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<BackendActiveWorkQueryResult> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? UNO2_BACKEND_WORK_QUERY_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  let localEnvironmentId: string | null = null;
  try {
    try {
      const envRes = await fetchImpl(
        new URL("/.well-known/t3/environment", input.backendHttpUrl).toString(),
        { signal: controller.signal },
      );
      if (envRes.ok) {
        const envJson = (await envRes.json()) as { environmentId?: unknown } | null;
        if (typeof envJson?.environmentId === "string" && envJson.environmentId.length > 0) {
          localEnvironmentId = envJson.environmentId;
        }
      }
    } catch {
      // Continue to snapshot attempt even if environment descriptor probe failed.
    }

    if (!input.cookieHeader) {
      return {
        serverReachable: false,
        localEnvironmentId,
        workingThreadIds: [],
      };
    }

    const snapRes = await fetchImpl(
      new URL("/api/orchestration/snapshot", input.backendHttpUrl).toString(),
      {
        headers: { Cookie: input.cookieHeader },
        signal: controller.signal,
      },
    );
    if (!snapRes.ok) {
      return {
        serverReachable: false,
        localEnvironmentId,
        workingThreadIds: [],
      };
    }
    const snapshot = (await snapRes.json()) as unknown;
    return {
      serverReachable: true,
      localEnvironmentId,
      workingThreadIds: extractWorkingThreadIdsFromSnapshot(snapshot),
    };
  } catch {
    return {
      serverReachable: false,
      localEnvironmentId,
      workingThreadIds: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

function isLiveProbeableWindow(win: ProbeableWindow): boolean {
  return !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed();
}

/**
 * Asks live BrowserWindows (via preload) for pending outbound sends stored in
 * `localStorage` (`uno.outbox.v1` and `uno.queued-messages.v1`). Bounded by a
 * short hard timeout so switching never hangs on an unresponsive window.
 */
export function probeClientBusyThreadsFromWindows(input: {
  readonly windows: ReadonlyArray<ProbeableWindow>;
  readonly ipcMain: ProbeIpcMain;
  readonly isTrustedSender: (event: ProbeIpcEvent) => boolean;
  readonly localEnvironmentId: string | null;
  readonly timeoutMs?: number;
}): Promise<string[]> {
  const targets = input.windows.filter(isLiveProbeableWindow);
  if (targets.length === 0) {
    return Promise.resolve([]);
  }

  const timeoutMs = input.timeoutMs ?? UNO2_CLIENT_WORK_PROBE_TIMEOUT_MS;
  const batchId = Crypto.randomBytes(6).toString("hex");
  const pending = new Map<string, ProbeableWebContents>();
  const collected = new Set<string>();
  const cleanups: Array<() => void> = [];

  return new Promise<string[]>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      input.ipcMain.removeListener(UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL, onAck);
      for (const cleanup of cleanups) {
        cleanup();
      }
      resolve(Array.from(collected));
    };

    const onAck = (event: ProbeIpcEvent, payload: unknown): void => {
      if (!input.isTrustedSender(event)) return;
      if (typeof payload !== "object" || payload === null) return;
      const rec = payload as { requestId?: unknown; busyThreadIds?: unknown };
      if (typeof rec.requestId !== "string" || rec.requestId.length === 0) return;
      const expected = pending.get(rec.requestId);
      if (!expected || expected.id !== event.sender.id) return;
      pending.delete(rec.requestId);
      if (Array.isArray(rec.busyThreadIds)) {
        for (const id of rec.busyThreadIds) {
          if (typeof id === "string" && id.length > 0) {
            collected.add(id);
          }
        }
      }
      if (pending.size === 0) {
        finish();
      }
    };

    input.ipcMain.on(UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL, onAck);

    for (const target of targets) {
      const requestId = `${batchId}:${target.webContents.id}`;
      pending.set(requestId, target.webContents);
      const onDestroyed = () => {
        if (pending.delete(requestId) && pending.size === 0) {
          finish();
        }
      };
      target.webContents.once("destroyed", onDestroyed);
      cleanups.push(() => {
        target.webContents.removeListener("destroyed", onDestroyed);
      });
    }

    timer = setTimeout(finish, timeoutMs);
    timer.unref?.();

    for (const [requestId, contents] of Array.from(pending.entries())) {
      try {
        if (contents.isDestroyed() || contents.isCrashed()) {
          pending.delete(requestId);
          continue;
        }
        contents.send(UNO2_PROBE_CLIENT_WORK_CHANNEL, {
          requestId,
          localEnvironmentId: input.localEnvironmentId,
        });
      } catch {
        pending.delete(requestId);
      }
    }

    if (pending.size === 0) {
      finish();
    }
  });
}

export function mergeActiveWorkThreadIds(
  ...sources: ReadonlyArray<ReadonlyArray<string> | null | undefined>
): { readonly activeChats: number; readonly threadIds: ReadonlyArray<string> } {
  const merged = new Set<string>();
  for (const source of sources) {
    if (!source) continue;
    for (const id of source) {
      if (typeof id === "string" && id.length > 0) {
        merged.add(id);
      }
    }
  }
  const threadIds = Array.from(merged);
  return { activeChats: threadIds.length, threadIds };
}
