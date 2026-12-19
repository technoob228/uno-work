import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL,
  FLUSH_UNSAVED_DRAFTS_CHANNEL,
  QUIT_DRAFT_FLUSH_TIMEOUT_MS,
  flushWindowsBeforeQuit,
  flushWindowsBeforeSwitch,
  type FlushIpcEvent,
  type FlushIpcMain,
  type FlushableWebContents,
  type FlushableWindow,
} from "./quitDraftFlush.ts";

class FakeIpcMain extends EventEmitter implements FlushIpcMain {
  emitAck(event: FlushIpcEvent, payload: unknown): void {
    this.emit(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, event, payload);
  }
}

function makeWindow(
  id: number,
  options: {
    destroyed?: boolean;
    crashed?: boolean;
    onSend?: (channel: string, requestId: string) => void;
  } = {},
) {
  let destroyed = options.destroyed ?? false;
  const crashed = options.crashed ?? false;
  const emitter = new EventEmitter();
  const sent: Array<{ channel: string; args: unknown[] }> = [];

  const webContents: FlushableWebContents = {
    id,
    isDestroyed: () => destroyed,
    isCrashed: () => crashed,
    send: (channel, ...args) => {
      sent.push({ channel, args });
      if (typeof args[0] === "string") {
        options.onSend?.(channel, args[0]);
      }
    },
    once: (event, listener) => emitter.once(event, listener),
    removeListener: (event, listener) => emitter.removeListener(event, listener),
  };

  const window: FlushableWindow = {
    isDestroyed: () => destroyed,
    webContents,
  };

  return {
    window,
    sent,
    destroy: () => {
      destroyed = true;
      emitter.emit("destroyed");
    },
  };
}

describe("flushWindowsBeforeQuit", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("uses a 1.5s default hard timeout and returns immediately when no live windows exist", async () => {
    expect(QUIT_DRAFT_FLUSH_TIMEOUT_MS).toBe(1_500);

    const ipcMain = new FakeIpcMain();
    const dead = makeWindow(1, { destroyed: true });
    const crashed = makeWindow(2, { crashed: true });

    const result = await flushWindowsBeforeQuit({
      windows: [dead.window, crashed.window],
      ipcMain,
      isTrustedSender: () => true,
    });

    expect(result).toEqual({
      totalWindows: 0,
      acknowledgedWindows: 0,
      timedOut: false,
      durationMs: 0,
    });
    expect(dead.sent).toHaveLength(0);
    expect(crashed.sent).toHaveLength(0);
  });

  it("broadcasts uno:flush-unsaved-drafts to all live windows and resolves once all ack", async () => {
    const ipcMain = new FakeIpcMain();
    const w1 = makeWindow(10, {
      onSend: (channel, requestId) => {
        expect(channel).toBe(FLUSH_UNSAVED_DRAFTS_CHANNEL);
        queueMicrotask(() => {
          ipcMain.emitAck({ sender: { id: 10 }, senderFrame: { url: "t3://app" } }, requestId);
        });
      },
    });
    const w2 = makeWindow(20, {
      onSend: (_channel, requestId) => {
        setTimeout(() => {
          ipcMain.emitAck({ sender: { id: 20 }, senderFrame: { url: "t3://app" } }, { requestId });
        }, 10);
      },
    });

    const result = await flushWindowsBeforeQuit({
      windows: [w1.window, w2.window],
      ipcMain,
      isTrustedSender: () => true,
      timeoutMs: 1_500,
    });

    expect(result.totalWindows).toBe(2);
    expect(result.acknowledgedWindows).toBe(2);
    expect(result.timedOut).toBe(false);
    expect(ipcMain.listenerCount(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL)).toBe(0);
  });

  it("ignores untrusted or mismatched-sender acks and enforces the hard timeout", async () => {
    vi.useFakeTimers();
    const ipcMain = new FakeIpcMain();
    let capturedRequestId = "";
    const hung = makeWindow(42, {
      onSend: (_channel, requestId) => {
        capturedRequestId = requestId;
      },
    });

    const promise = flushWindowsBeforeQuit({
      windows: [hung.window],
      ipcMain,
      isTrustedSender: (event) => event.senderFrame?.url === "t3://app",
      timeoutMs: QUIT_DRAFT_FLUSH_TIMEOUT_MS,
    });

    // Untrusted frame must be ignored.
    ipcMain.emitAck(
      { sender: { id: 42 }, senderFrame: { url: "https://evil.example" } },
      capturedRequestId,
    );
    // Wrong sender id must be ignored.
    ipcMain.emitAck({ sender: { id: 99 }, senderFrame: { url: "t3://app" } }, capturedRequestId);

    await vi.advanceTimersByTimeAsync(QUIT_DRAFT_FLUSH_TIMEOUT_MS);
    const result = await promise;

    expect(result.totalWindows).toBe(1);
    expect(result.acknowledgedWindows).toBe(0);
    expect(result.timedOut).toBe(true);
    expect(ipcMain.listenerCount(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL)).toBe(0);
  });

  it("resolves cleanly without hanging if a window is destroyed mid-flush", async () => {
    const ipcMain = new FakeIpcMain();
    const w1 = makeWindow(55);

    const promise = flushWindowsBeforeQuit({
      windows: [w1.window],
      ipcMain,
      isTrustedSender: () => true,
      timeoutMs: 1_500,
    });

    w1.destroy();
    const result = await promise;

    expect(result.totalWindows).toBe(1);
    expect(result.acknowledgedWindows).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(ipcMain.listenerCount(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL)).toBe(0);
  });

  it("reports failure reason from flushWindowsBeforeSwitch when a window cannot save open documents", async () => {
    const ipcMain = new FakeIpcMain();
    const w1 = makeWindow(77, {
      onSend: (_channel, requestId) => {
        queueMicrotask(() => {
          ipcMain.emitAck(
            { sender: { id: 77 }, senderFrame: { url: "t3://app" } },
            { requestId, ok: false, error: "Disk full while saving README.md" },
          );
        });
      },
    });

    const result = await flushWindowsBeforeSwitch({
      windows: [w1.window],
      ipcMain,
      isTrustedSender: () => true,
      timeoutMs: 1_500,
    });

    expect(result).toEqual({
      ok: false,
      timedOut: false,
      error: "Disk full while saving README.md",
    });
  });

  it("reports timeout from flushWindowsBeforeSwitch when a window does not ack in time", async () => {
    vi.useFakeTimers();
    const ipcMain = new FakeIpcMain();
    const hung = makeWindow(88);

    const promise = flushWindowsBeforeSwitch({
      windows: [hung.window],
      ipcMain,
      isTrustedSender: () => true,
      timeoutMs: 500,
    });

    await vi.advanceTimersByTimeAsync(500);
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.error).toContain("Timed out");
  });
});
