import { isBackendReadinessAborted } from "./backendReadiness.ts";

export interface WaitForBackendStartupReadyOptions {
  readonly listeningPromise?: Promise<void> | null;
  readonly waitForHttpReady: () => Promise<void>;
  readonly cancelHttpWait: () => void;
}

export interface WaitForBackendInstanceReadyOptions {
  /**
   * Readiness promise bound specifically to the NEW child process's stdout/stderr
   * (`ServerListeningDetector.promise`). Must reject immediately if that child
   * exits or errors before logging `"Listening on http://"`.
   */
  readonly listeningPromise: Promise<void>;
  /** Resolves when the new child process exits (used to abort HTTP verification immediately). */
  readonly exitedPromise?: Promise<void> | null;
  /** Returns false if the new child has exited or been superseded by another spawn. */
  readonly isInstanceAlive: () => boolean;
  /** Verifies the HTTP endpoint after the new child has announced it is listening. */
  readonly waitForHttpReady: () => Promise<void>;
  readonly cancelHttpWait: () => void;
  /** Hard timeout for waiting on the new child's listening signal. */
  readonly timeoutMs?: number;
  /** Optional abort signal. */
  readonly signal?: AbortSignal;
}

/**
 * Waits for a specific newly spawned backend child instance to become ready.
 *
 * Unlike {@link waitForBackendStartupReady}, this never lets an HTTP response
 * from a stale process on the same port satisfy readiness before the new child
 * process itself announces `"Listening on http://"`, and immediately rejects if
 * the new child exits or times out.
 */
export async function waitForBackendInstanceReady(
  options: WaitForBackendInstanceReadyOptions,
): Promise<"listening-and-http"> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const signal = options.signal;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
    };

    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Backend instance readiness wait was aborted."));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });

    timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error(`Timed out after ${timeoutMs}ms waiting for new backend instance to listen.`),
      );
    }, timeoutMs);
    timer.unref?.();

    options.listeningPromise.then(
      () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      },
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });

  if (!options.isInstanceAlive()) {
    throw new Error("New backend instance exited before HTTP verification.");
  }

  const httpPromise = options.waitForHttpReady();
  const exitedPromise = options.exitedPromise;

  if (!exitedPromise) {
    await httpPromise;
  } else {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      httpPromise.then(
        () => {
          if (settled) return;
          settled = true;
          resolve();
        },
        (error) => {
          if (settled) return;
          settled = true;
          reject(error);
        },
      );
      exitedPromise.then(() => {
        if (settled) return;
        settled = true;
        options.cancelHttpWait();
        reject(new Error("New backend instance exited during HTTP readiness verification."));
      });
    });
  }

  if (!options.isInstanceAlive()) {
    throw new Error("New backend instance is no longer active after HTTP verification.");
  }

  return "listening-and-http";
}

export async function waitForBackendStartupReady(
  options: WaitForBackendStartupReadyOptions,
): Promise<"listening" | "http"> {
  const httpReadyPromise = options.waitForHttpReady();
  const listeningPromise = options.listeningPromise;

  if (!listeningPromise) {
    await httpReadyPromise;
    return "http";
  }

  return await new Promise<"listening" | "http">((resolve, reject) => {
    let settled = false;

    const settleResolve = (source: "listening" | "http") => {
      if (settled) {
        return;
      }
      settled = true;
      if (source === "listening") {
        options.cancelHttpWait();
      }
      resolve(source);
    };

    const settleReject = (error: unknown) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    listeningPromise.then(
      () => settleResolve("listening"),
      (error) => settleReject(error),
    );
    httpReadyPromise.then(
      () => settleResolve("http"),
      (error) => {
        if (settled && isBackendReadinessAborted(error)) {
          return;
        }
        settleReject(error);
      },
    );
  });
}
