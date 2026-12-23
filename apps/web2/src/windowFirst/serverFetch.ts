/**
 * Requests to this computer's server made while it is not there wait for it in
 * the page, once, and give up when their caller does ("window first").
 *
 * Without this every screen that opened early would show its own error, and the
 * shell cannot hold many requests (see MAX_WAITING_FROM_WINDOW there).
 */
import { isServerPath } from "@t3tools/shared/appFiles";

import { isWindowFirst, useHandsStore, whenHands } from "./hands";
import { isComputerConfirmed, whenComputerConfirmed } from "./primaryComputer";

/** The server (or the shell in its place) refused before anything was done. */
const NOT_STARTED_HEADER = "x-uno-work-starting";
/** Asked while the computer is being confirmed: they must not wait for that. */
const CONFIRMING_PATH = /^\/(?:\.well-known\/t3\/environment$|api\/auth\/)/;

function serverPath(input: RequestInfo | URL): string | null {
  try {
    const url = new URL(input instanceof Request ? input.url : input, window.location.href);
    return url.origin === window.location.origin && isServerPath(url.pathname)
      ? url.pathname
      : null;
  } catch {
    return null;
  }
}

async function serverIsThere(path: string, signal: AbortSignal | undefined): Promise<void> {
  // "Down" is an answer too: nobody should wait for a server that is not coming.
  await whenHands((state) => state.status === "ready" || state.status === "down", signal);
  if (useHandsStore.getState().state?.status === "down") {
    throw new TypeError("Uno Work isn't running on the computer");
  }
  if (isComputerConfirmed() || CONFIRMING_PATH.test(path)) return;
  await Promise.race([
    whenComputerConfirmed(),
    new Promise<never>((_resolve, reject) => {
      const giveUp = () => reject(signal?.reason);
      if (signal?.aborted) giveUp();
      else signal?.addEventListener("abort", giveUp, { once: true });
    }),
  ]);
}

export function installServerFetch(target: { fetch: typeof fetch } = window): void {
  if (!isWindowFirst()) return;
  const send = target.fetch.bind(window);
  target.fetch = async (input, init) => {
    const path = serverPath(input);
    if (path === null) return send(input, init);
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    // A body that can be read only once cannot be sent twice.
    const canRepeat = !(input instanceof Request && input.body) && !isStream(init?.body);
    for (;;) {
      await serverIsThere(path, signal);
      const response = await send(input, init);
      const notStarted =
        response.status === 503 && response.headers.get(NOT_STARTED_HEADER) === "1";
      if (!notStarted || !canRepeat) return response;
      // It stopped in between; the shell's message about it is on its way.
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  };
}

function isStream(body: BodyInit | null | undefined): boolean {
  return typeof ReadableStream !== "undefined" && body instanceof ReadableStream;
}
