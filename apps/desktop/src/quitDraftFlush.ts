/**
 * Safe quit draft flush coordinator for the Electron desktop shell.
 *
 * On `before-quit`, before stopping the local backend daemon, main broadcasts
 * {@link FLUSH_UNSAVED_DRAFTS_CHANNEL} to every live BrowserWindow and waits
 * for each window to acknowledge on {@link FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL},
 * bounded by a hard 1.5s timeout so quitting can never hang.
 *
 * @module desktop/quitDraftFlush
 */
import Crypto from "node:crypto";

import {
  FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL,
  FLUSH_UNSAVED_DRAFTS_CHANNEL,
} from "./uno2Channels.ts";

export { FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, FLUSH_UNSAVED_DRAFTS_CHANNEL };
export const QUIT_DRAFT_FLUSH_TIMEOUT_MS = 1_500;

export interface FlushableWebContents {
  readonly id: number;
  isDestroyed(): boolean;
  isCrashed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  once(event: "destroyed", listener: () => void): unknown;
  removeListener(event: "destroyed", listener: () => void): unknown;
}

export interface FlushableWindow {
  isDestroyed(): boolean;
  readonly webContents: FlushableWebContents;
}

export interface FlushIpcEvent {
  readonly sender: { readonly id: number };
  readonly senderFrame?: { readonly url?: string } | null;
}

export interface FlushIpcMain {
  on(channel: string, listener: (event: FlushIpcEvent, ...args: unknown[]) => void): unknown;
  removeListener(
    channel: string,
    listener: (event: FlushIpcEvent, ...args: unknown[]) => void,
  ): unknown;
}

export interface QuitDraftFlushResult {
  readonly totalWindows: number;
  readonly acknowledgedWindows: number;
  readonly timedOut: boolean;
  readonly durationMs: number;
}

function parseAckRequestId(payload: unknown): string | null {
  if (typeof payload === "string" && payload.length > 0) {
    return payload;
  }
  if (
    typeof payload === "object" &&
    payload !== null &&
    "requestId" in payload &&
    typeof (payload as { requestId?: unknown }).requestId === "string" &&
    (payload as { requestId: string }).requestId.length > 0
  ) {
    return (payload as { requestId: string }).requestId;
  }
  return null;
}

export function isLiveFlushableWindow(win: FlushableWindow): boolean {
  return !win.isDestroyed() && !win.webContents.isDestroyed() && !win.webContents.isCrashed();
}

export function flushWindowsBeforeQuit(input: {
  readonly windows: ReadonlyArray<FlushableWindow>;
  readonly ipcMain: FlushIpcMain;
  readonly isTrustedSender: (event: FlushIpcEvent) => boolean;
  readonly timeoutMs?: number;
  readonly now?: () => number;
}): Promise<QuitDraftFlushResult> {
  const now = input.now ?? Date.now;
  const startedAt = now();
  const targets = input.windows.filter(isLiveFlushableWindow);
  if (targets.length === 0) {
    return Promise.resolve({
      totalWindows: 0,
      acknowledgedWindows: 0,
      timedOut: false,
      durationMs: 0,
    });
  }

  const timeoutMs = input.timeoutMs ?? QUIT_DRAFT_FLUSH_TIMEOUT_MS;
  const batchId = Crypto.randomBytes(6).toString("hex");
  const pending = new Map<string, FlushableWebContents>();
  const destroyedCleanups: Array<() => void> = [];
  let acknowledgedWindows = 0;

  return new Promise<QuitDraftFlushResult>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (timedOut: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      input.ipcMain.removeListener(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, onAck);
      for (const cleanup of destroyedCleanups) {
        cleanup();
      }
      resolve({
        totalWindows: targets.length,
        acknowledgedWindows,
        timedOut,
        durationMs: Math.max(0, now() - startedAt),
      });
    };

    const onAck = (event: FlushIpcEvent, payload: unknown) => {
      if (!input.isTrustedSender(event)) return;
      const requestId = parseAckRequestId(payload);
      if (!requestId) return;
      const expectedContents = pending.get(requestId);
      if (!expectedContents || expectedContents.id !== event.sender.id) return;
      pending.delete(requestId);
      acknowledgedWindows += 1;
      if (pending.size === 0) {
        finish(false);
      }
    };

    input.ipcMain.on(FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, onAck);

    for (const target of targets) {
      const requestId = `${batchId}:${target.webContents.id}`;
      pending.set(requestId, target.webContents);

      const onDestroyed = () => {
        if (pending.delete(requestId) && pending.size === 0) {
          finish(false);
        }
      };
      target.webContents.once("destroyed", onDestroyed);
      destroyedCleanups.push(() => {
        target.webContents.removeListener("destroyed", onDestroyed);
      });
    }

    timer = setTimeout(() => {
      finish(true);
    }, timeoutMs);

    for (const [requestId, contents] of Array.from(pending.entries())) {
      try {
        if (contents.isDestroyed() || contents.isCrashed()) {
          pending.delete(requestId);
          continue;
        }
        contents.send(FLUSH_UNSAVED_DRAFTS_CHANNEL, requestId);
      } catch {
        pending.delete(requestId);
      }
    }

    if (pending.size === 0) {
      finish(false);
    }
  });
}
