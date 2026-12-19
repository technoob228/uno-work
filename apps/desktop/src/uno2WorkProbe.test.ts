import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL,
  UNO2_PROBE_CLIENT_WORK_CHANNEL,
} from "./uno2Channels.ts";
import {
  extractClientBusyThreadIdsFromStorage,
  extractWorkingThreadIdsFromSnapshot,
  mergeActiveWorkThreadIds,
  probeClientBusyThreadsFromWindows,
  queryBackendActiveWork,
  type ProbeIpcEvent,
  type ProbeIpcMain,
  type ProbeableWindow,
} from "./uno2WorkProbe.ts";

class FakeIpcMain extends EventEmitter implements ProbeIpcMain {
  emitAck(event: ProbeIpcEvent, payload: unknown): void {
    this.emit(UNO2_PROBE_CLIENT_WORK_ACK_CHANNEL, event, payload);
  }
}

describe("uno2WorkProbe", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("extracts active working threads from orchestration snapshot matching server reconciliation", () => {
    const ids = extractWorkingThreadIdsFromSnapshot({
      threads: [
        { id: "t-running", deletedAt: null, session: { status: "running", activeTurnId: null } },
        { id: "t-starting", deletedAt: null, session: { status: "starting", activeTurnId: null } },
        { id: "t-turn", deletedAt: null, session: { status: "ready", activeTurnId: "turn-1" } },
        { id: "t-idle", deletedAt: null, session: { status: "ready", activeTurnId: null } },
        {
          id: "t-deleted",
          deletedAt: "2026-12-19T00:00:00Z",
          session: { status: "running", activeTurnId: "turn-2" },
        },
        { id: "t-no-session", deletedAt: null, session: null },
      ],
    });
    expect(ids).toEqual(["t-running", "t-starting", "t-turn"]);
  });

  it("extracts local pending outbox sends and unheld queued messages from storage", () => {
    const now = 1_700_000_000_000;
    const recentIso = new Date(now - 60_000).toISOString();
    const staleIso = new Date(now - 13 * 60 * 60_000).toISOString();

    const ids = extractClientBusyThreadIdsFromStorage({
      localEnvironmentId: "env-local",
      now,
      outboxRaw: JSON.stringify({
        state: {
          entries: [
            { environmentId: "env-local", threadId: "t-outbox-wait", status: "waiting" },
            { environmentId: "env-local", threadId: "t-outbox-send", status: "sending" },
            { environmentId: "env-local", threadId: "t-outbox-fail", status: "failed" },
            { environmentId: "env-remote", threadId: "t-remote-outbox", status: "waiting" },
          ],
        },
      }),
      queuedRaw: JSON.stringify({
        state: {
          queuesByThreadKey: {
            "env-local:t-queued-live": [{ id: "q1", text: "hi", createdAt: recentIso }],
            "env-local:t-queued-held": [{ id: "q2", text: "hi", createdAt: recentIso, hold: true }],
            "env-local:t-queued-stale": [{ id: "q3", text: "hi", createdAt: staleIso }],
            "env-remote:t-remote-queued": [{ id: "q4", text: "hi", createdAt: recentIso }],
          },
        },
      }),
    });

    expect(ids).toEqual(["t-outbox-wait", "t-outbox-send", "t-queued-live"]);
  });

  it("queries local backend environment descriptor and orchestration snapshot with session cookie", async () => {
    const fetchSpy = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/.well-known/t3/environment")) {
        return new Response(JSON.stringify({ environmentId: "env-desktop-1" }), { status: 200 });
      }
      if (url.endsWith("/api/orchestration/snapshot")) {
        expect((init?.headers as Record<string, string>)?.Cookie).toBe("t3_session=abc");
        return new Response(
          JSON.stringify({
            threads: [
              {
                id: "t-1",
                deletedAt: null,
                session: { status: "running", activeTurnId: "turn-1" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const result = await queryBackendActiveWork({
      backendHttpUrl: "http://127.0.0.1:13773",
      cookieHeader: "t3_session=abc",
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });

    expect(result).toEqual({
      serverReachable: true,
      localEnvironmentId: "env-desktop-1",
      workingThreadIds: ["t-1"],
    });
  });

  it("probes live windows over IPC and deduplicates merged thread IDs", async () => {
    const ipcMain = new FakeIpcMain();
    const emitter = new EventEmitter();
    const win: ProbeableWindow = {
      isDestroyed: () => false,
      webContents: {
        id: 7,
        isDestroyed: () => false,
        isCrashed: () => false,
        send: (channel, payload) => {
          expect(channel).toBe(UNO2_PROBE_CLIENT_WORK_CHANNEL);
          const { requestId } = payload as { requestId: string };
          queueMicrotask(() => {
            ipcMain.emitAck(
              { sender: { id: 7 }, senderFrame: { url: "http://127.0.0.1:13773/" } },
              { requestId, busyThreadIds: ["t-1", "t-client"] },
            );
          });
        },
        once: (event, listener) => emitter.once(event, listener),
        removeListener: (event, listener) => emitter.removeListener(event, listener),
      },
    };

    const probed = await probeClientBusyThreadsFromWindows({
      windows: [win],
      ipcMain,
      isTrustedSender: () => true,
      localEnvironmentId: "env-desktop-1",
    });

    expect(probed).toEqual(["t-1", "t-client"]);
    expect(mergeActiveWorkThreadIds(["t-1", "t-server"], probed, ["t-client"])).toEqual({
      activeChats: 3,
      threadIds: ["t-1", "t-server", "t-client"],
    });
  });
});
