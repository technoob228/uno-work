import { beforeEach, describe, expect, it, vi } from "vitest";

const electron = vi.hoisted(() => {
  const handlers = new Map<string, (event: unknown, payload: unknown) => void>();
  return {
    handlers,
    send: vi.fn<(channel: string, payload: unknown) => void>(),
    exposed: {} as Record<string, unknown>,
  };
});
vi.mock("electron", () => ({
  contextBridge: {
    exposeInMainWorld: (name: string, api: unknown) => {
      electron.exposed[name] = api;
    },
  },
  ipcRenderer: {
    on: (channel: string, handler: (event: unknown, payload: unknown) => void) => {
      electron.handlers.set(channel, handler);
    },
    removeListener: (channel: string) => electron.handlers.delete(channel),
    send: electron.send,
    sendSync: () => null,
    invoke: () => Promise.resolve(null),
  },
  webUtils: { getPathForFile: () => "" },
}));

import type { DesktopBridge } from "@t3tools/contracts";

import { FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL, FLUSH_UNSAVED_DRAFTS_CHANNEL } from "./uno2Channels.ts";

await import("./preload.ts");

const bridge = () => electron.exposed.desktopBridge as DesktopBridge;
const ask = (requestId: string) =>
  electron.handlers.get(FLUSH_UNSAVED_DRAFTS_CHANNEL)?.({}, requestId);
const answers = () =>
  electron.send.mock.calls
    .filter(([channel]) => channel === FLUSH_UNSAVED_DRAFTS_ACK_CHANNEL)
    .map(([, payload]) => payload);

describe("“are your documents saved?” before a quit", () => {
  beforeEach(() => electron.send.mockClear());

  it("is answered at once when no document was ever open", async () => {
    ask("quit-1");
    await vi.waitFor(() => expect(answers()).toEqual([{ requestId: "quit-1", ok: true }]));
  });

  it("waits for the documents that are open, and only for those", async () => {
    let saved = () => {};
    const stop = bridge().onFlushUnsavedDrafts?.(() => new Promise((done) => (saved = done)));
    ask("quit-2");
    await new Promise((done) => setTimeout(done, 20));
    expect(answers()).toEqual([]);
    saved();
    await vi.waitFor(() => expect(answers()).toEqual([{ requestId: "quit-2", ok: true }]));

    stop?.();
    ask("quit-3");
    await vi.waitFor(() => expect(answers()).toContainEqual({ requestId: "quit-3", ok: true }));
  });

  it("says so when a document could not be saved", async () => {
    const stop = bridge().onFlushUnsavedDrafts?.(() => Promise.reject(new Error("disk is full")));
    ask("quit-4");
    await vi.waitFor(() =>
      expect(answers()).toEqual([{ requestId: "quit-4", ok: false, error: "disk is full" }]),
    );
    stop?.();
  });
});
