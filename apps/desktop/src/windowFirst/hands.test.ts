import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";

import type { DesktopHandsState } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createHands,
  HANDS_REASON,
  HANDS_SILENT_CHECKS,
  HANDS_START_DEADLINE_MS,
} from "./hands.ts";

class FakeServer extends EventEmitter {
  connected = true;
  send = vi.fn(() => true);
  opensSockets() {
    this.emit("message", { type: "uno-work:sockets-open" });
  }
}

function setup() {
  const door = { openTo: vi.fn(), hold: vi.fn(), refuse: vi.fn() };
  const published: DesktopHandsState[] = [];
  const ask = vi.fn(async () => true);
  const stopHanging = vi.fn();
  const hands = createHands({
    door,
    publish: (state) => published.push(state),
    ask,
    stopHanging,
    log: () => {},
  });
  const start = (options?: { ownsPort?: boolean }) => {
    const server = new FakeServer();
    hands.processStarted(server as unknown as ChildProcess, options);
    return server;
  };
  const up = () => {
    const server = start();
    server.opensSockets();
    hands.listening(server);
    return server;
  };
  return { door, published, ask, stopHanging, hands, start, up };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the state of this computer's server", () => {
  it("is ready only when the server takes connections AND says it serves", () => {
    const { door, hands, start } = setup();
    const server = start();
    hands.listening(server);
    expect(hands.state().status).toBe("starting");
    expect(door.openTo).not.toHaveBeenCalled();
    server.opensSockets();
    expect(hands.state().status).toBe("ready");
    expect(door.openTo).toHaveBeenCalledWith(server);
  });

  it("never believes a process that is already gone", () => {
    const { door, hands, start } = setup();
    const first = start();
    hands.restarting(1, "stopped");
    const second = start();
    first.opensSockets();
    hands.listening(first);
    expect(hands.state().status).toBe("restarting");
    expect(door.openTo).not.toHaveBeenCalled();
    second.opensSockets();
    hands.listening(second);
    expect(hands.state()).toMatchObject({ status: "ready", attempt: 0, reason: null });
  });

  it("counts one wait from its beginning, however many restarts it takes", () => {
    const { hands, up, start } = setup();
    up();
    vi.advanceTimersByTime(5_000);
    hands.restarting(1, "stopped");
    const { since } = hands.state();
    vi.advanceTimersByTime(3_000);
    start();
    hands.restarting(2, "stopped");
    expect(hands.state()).toMatchObject({ status: "restarting", attempt: 2, since });
  });

  it("stops saying 'starting' after a minute, and still welcomes a late server", () => {
    const { door, hands, start } = setup();
    const server = start();
    vi.advanceTimersByTime(HANDS_START_DEADLINE_MS);
    expect(hands.state()).toMatchObject({ status: "down", reason: HANDS_REASON.slow });
    expect(door.refuse).toHaveBeenCalledWith(HANDS_REASON.slow);
    server.opensSockets();
    hands.listening(server);
    expect(hands.state().status).toBe("ready");
    expect(door.openTo).toHaveBeenCalledWith(server);
  });

  it("a server that dies again and again before it is up doesn't keep the window hoping", () => {
    const { door, hands, start, published } = setup();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      start();
      vi.advanceTimersByTime(50_000);
      hands.restarting(attempt, "stopped");
    }
    expect(hands.state()).toMatchObject({ status: "down", reason: HANDS_REASON.slow });
    // Said once, not "starting" and "down" in turns.
    expect(published.filter((state) => state.status === "down")).toHaveLength(1);
    expect(door.hold).toHaveBeenCalledTimes(1);
  });

  it("the person's own try is a new wait", () => {
    const { door, hands, up } = setup();
    up();
    hands.down(HANDS_REASON.keepsStopping);
    hands.retrying();
    expect(door.hold).toHaveBeenCalledTimes(1);
    expect(hands.state()).toMatchObject({ status: "starting", attempt: 0, reason: null });
    vi.advanceTimersByTime(HANDS_START_DEADLINE_MS);
    expect(hands.state()).toMatchObject({ status: "down", reason: HANDS_REASON.slow });
  });

  it("goes down for good and comes back only by a new start", () => {
    const { hands, up } = setup();
    up();
    hands.down(HANDS_REASON.keepsStopping);
    expect(hands.state()).toMatchObject({ status: "down", reason: HANDS_REASON.keepsStopping });
    vi.advanceTimersByTime(HANDS_START_DEADLINE_MS * 2);
    expect(hands.state().reason).toBe(HANDS_REASON.keepsStopping);
    up();
    expect(hands.state().status).toBe("ready");
  });

  it("an older server that listens by itself counts as ready when it says so", () => {
    const { hands, start } = setup();
    const server = start({ ownsPort: true });
    hands.listening(server);
    expect(hands.state().status).toBe("ready");
  });
});

describe("after the computer slept", () => {
  it("one late answer is enough: a busy server is not stopped", async () => {
    const { ask, hands, stopHanging, up } = setup();
    up();
    ask.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const checked = hands.check();
    await vi.runAllTimersAsync();
    await checked;
    expect(ask).toHaveBeenCalledTimes(3);
    expect(stopHanging).not.toHaveBeenCalled();
  });

  it("a server that never answers is stopped once", async () => {
    const { ask, hands, stopHanging, up } = setup();
    up();
    ask.mockResolvedValue(false);
    const checks = [hands.check(), hands.check()];
    await vi.runAllTimersAsync();
    await Promise.all(checks);
    expect(stopHanging).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls.length).toBeLessThanOrEqual(HANDS_SILENT_CHECKS + 1);
  });

  it("a window that keeps asking doesn't start the count over", async () => {
    const { ask, hands, stopHanging, up } = setup();
    up();
    // Every question runs into its time limit, as with a server that hangs.
    ask.mockImplementation(
      () => new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 10_000)),
    );
    void hands.check({ woke: true });
    for (let asked = 0; asked < 6; asked += 1) {
      await vi.advanceTimersByTimeAsync(9_000);
      void hands.check();
    }
    expect(stopHanging).toHaveBeenCalledTimes(1);
  });

  it("asks anew once the last check has ended", async () => {
    const { ask, hands, up } = setup();
    up();
    await hands.check();
    await hands.check();
    expect(ask).toHaveBeenCalledTimes(2);
    ask.mockImplementation(() => new Promise<boolean>(() => {}));
    void hands.check();
    hands.restarting(1, "stopped");
    up();
    ask.mockResolvedValue(true);
    await hands.check();
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("a restart meanwhile ends the check", async () => {
    const { ask, hands, stopHanging, up } = setup();
    up();
    ask.mockResolvedValue(false);
    const checked = hands.check();
    await vi.advanceTimersByTimeAsync(1_000);
    hands.restarting(1, "stopped");
    up();
    await vi.runAllTimersAsync();
    await checked;
    expect(stopHanging).not.toHaveBeenCalled();
  });
});
