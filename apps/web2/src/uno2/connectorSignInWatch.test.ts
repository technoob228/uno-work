import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CONNECTOR_WATCH_POLL_FOR_MS,
  CONNECTOR_WATCH_POLL_MS,
  type ConnectorGrantRow,
  newGrantLanded,
  watchConnectorSignIn,
} from "./connectorSignInWatch";

const personal: ConnectorGrantRow = {
  id: 2,
  provider: "gmail",
  connected: true,
  account: "me@example.com",
  connectedAt: "2026-10-01T00:00:00Z",
};
const work: ConnectorGrantRow = { ...personal, id: 12, account: "me@work.example" };

describe("newGrantLanded", () => {
  it("sees a first, a second and a renewed account, not one that was there", () => {
    expect(newGrantLanded([], [personal], "gmail")).toBe(true);
    expect(newGrantLanded([personal], [personal, work], "gmail")).toBe(true);
    expect(newGrantLanded([personal], [personal], "gmail")).toBe(false);
    expect(newGrantLanded([personal, work], [personal], "gmail")).toBe(false);
    expect(
      newGrantLanded(
        [{ ...personal, needsReconnect: true }],
        [{ ...personal, connectedAt: "2026-12-22T00:00:00Z" }],
        "gmail",
      ),
    ).toBe(true);
    expect(newGrantLanded([personal], [personal, work], "google-drive")).toBe(false);
  });
});

describe("watchConnectorSignIn", () => {
  let doc: EventTarget & { visibilityState: string };
  let win: EventTarget;
  beforeEach(() => {
    vi.useFakeTimers();
    doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    win = Object.assign(new EventTarget(), {
      setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
      clearInterval: (id: number) => clearInterval(id),
      setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
      clearTimeout: (id: number) => clearTimeout(id),
    });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", doc);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("finds a second account that lands long after the old 8 seconds, then goes quiet", async () => {
    let rows: ConnectorGrantRow[] = [personal];
    const read = vi.fn(async () => rows);
    const onLanded = vi.fn();
    watchConnectorSignIn({ provider: "gmail", read, onLanded });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onLanded).not.toHaveBeenCalled();
    rows = [personal, work];
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_MS);
    expect(onLanded).toHaveBeenCalledTimes(1);
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    win.dispatchEvent(new Event("focus"));
    expect(read).toHaveBeenCalledTimes(calls);
  });

  it("looks at once on window focus, even after the polling is over", async () => {
    let rows: ConnectorGrantRow[] = [personal];
    const read = vi.fn(async () => rows);
    const onLanded = vi.fn();
    watchConnectorSignIn({ provider: "gmail", read, onLanded });
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_FOR_MS + 1);
    const calls = read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(calls);
    rows = [personal, work];
    win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("goes on after a failed read and doesn't take it for an empty list", async () => {
    const onLanded = vi.fn();
    const read = vi
      .fn<() => Promise<ConnectorGrantRow[] | null>>()
      .mockResolvedValueOnce([personal])
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce([personal])
      .mockResolvedValue([personal, work]);
    watchConnectorSignIn({ provider: "gmail", read, onLanded });
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_MS * 3);
    expect(onLanded).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_MS);
    expect(onLanded).toHaveBeenCalledTimes(1);
  });

  it("asks nothing while hidden or after the stop", async () => {
    const read = vi.fn(async () => [personal]);
    const stop = watchConnectorSignIn({ provider: "gmail", read });
    await vi.advanceTimersByTimeAsync(0);
    doc.visibilityState = "hidden";
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(read).toHaveBeenCalledTimes(2);
    stop();
    win.dispatchEvent(new Event("focus"));
    await vi.advanceTimersByTimeAsync(CONNECTOR_WATCH_POLL_MS * 3);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
