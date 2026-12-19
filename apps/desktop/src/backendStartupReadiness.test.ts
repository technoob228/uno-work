import { describe, expect, it, vi } from "vitest";

import { BackendReadinessAbortedError } from "./backendReadiness.ts";
import {
  waitForBackendInstanceReady,
  waitForBackendStartupReady,
} from "./backendStartupReadiness.ts";

describe("waitForBackendStartupReady", () => {
  it("falls back to the HTTP probe when no listening signal exists", async () => {
    const waitForHttpReady = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    const cancelHttpWait = vi.fn();

    await expect(
      waitForBackendStartupReady({
        waitForHttpReady,
        cancelHttpWait,
      }),
    ).resolves.toBe("http");

    expect(waitForHttpReady).toHaveBeenCalledTimes(1);
    expect(cancelHttpWait).not.toHaveBeenCalled();
  });

  it("uses the listening signal and cancels the HTTP probe", async () => {
    let rejectHttpWait: ((error: unknown) => void) | null = null;
    const waitForHttpReady = vi.fn(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectHttpWait = reject;
        }),
    );
    const cancelHttpWait = vi.fn(() => {
      rejectHttpWait?.(new BackendReadinessAbortedError());
    });

    await expect(
      waitForBackendStartupReady({
        listeningPromise: Promise.resolve(),
        waitForHttpReady,
        cancelHttpWait,
      }),
    ).resolves.toBe("listening");

    expect(waitForHttpReady).toHaveBeenCalledTimes(1);
    expect(cancelHttpWait).toHaveBeenCalledTimes(1);
  });

  it("rejects when the listening signal fails before HTTP readiness", async () => {
    const error = new Error("backend exited");
    const waitForHttpReady = vi.fn(() => new Promise<void>(() => {}));

    await expect(
      waitForBackendStartupReady({
        listeningPromise: Promise.reject(error),
        waitForHttpReady,
        cancelHttpWait: vi.fn(),
      }),
    ).rejects.toBe(error);
  });
});

describe("waitForBackendInstanceReady", () => {
  it("does not resolve from an already-responding HTTP endpoint until the new child announces listening", async () => {
    let resolveListening!: () => void;
    const listeningPromise = new Promise<void>((resolve) => {
      resolveListening = resolve;
    });
    const waitForHttpReady = vi.fn(async () => undefined);

    let done = false;
    const readyPromise = waitForBackendInstanceReady({
      listeningPromise,
      isInstanceAlive: () => true,
      waitForHttpReady,
      cancelHttpWait: vi.fn(),
      timeoutMs: 5_000,
    }).then((source) => {
      done = true;
      return source;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false);
    expect(waitForHttpReady).not.toHaveBeenCalled();

    resolveListening();
    await expect(readyPromise).resolves.toBe("listening-and-http");
    expect(waitForHttpReady).toHaveBeenCalledTimes(1);
  });

  it("rejects immediately when the new child exits during HTTP verification", async () => {
    let resolveExited!: () => void;
    const exitedPromise = new Promise<void>((resolve) => {
      resolveExited = resolve;
    });
    const cancelHttpWait = vi.fn();

    const readyPromise = waitForBackendInstanceReady({
      listeningPromise: Promise.resolve(),
      exitedPromise,
      isInstanceAlive: () => true,
      waitForHttpReady: () => new Promise<void>(() => {}),
      cancelHttpWait,
      timeoutMs: 5_000,
    });

    const expectation = expect(readyPromise).rejects.toThrow(
      "New backend instance exited during HTTP readiness verification.",
    );
    await Promise.resolve();
    resolveExited();
    await expectation;
    expect(cancelHttpWait).toHaveBeenCalledTimes(1);
  });
});
