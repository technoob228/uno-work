/**
 * After "Connect" opened a provider's sign-in: look at the account's list
 * until the new grant is there. The desktop app opens the sign-in in the
 * system browser, which can't message back, and a person with a second
 * account or a second factor needs minutes, not seconds — so nothing here
 * trusts the sign-in window; only the list says it is done.
 *
 * Coming back to the window looks at once: switching from the browser to the
 * desktop app is a window `focus` with no `visibilitychange`.
 *
 * @module uno2/connectorSignInWatch
 */
export const CONNECTOR_WATCH_POLL_MS = 2_500;
/** After this only coming back to the window looks again. */
export const CONNECTOR_WATCH_POLL_FOR_MS = 5 * 60_000;

export interface ConnectorGrantRow {
  readonly id?: number | string | null | undefined;
  readonly provider: string;
  readonly connected: boolean;
  readonly account: string | null;
  readonly accountKey?: string | null | undefined;
  readonly connectedAt?: string | null | undefined;
  readonly needsReconnect?: boolean | undefined;
}

function workingGrants(rows: readonly ConnectorGrantRow[], provider: string): Set<string> {
  return new Set(
    rows
      .filter((row) => row.provider === provider && row.connected && row.needsReconnect !== true)
      .map((row) =>
        JSON.stringify([
          row.id ?? null,
          row.accountKey ?? null,
          row.account,
          row.connectedAt ?? null,
        ]),
      ),
  );
}

/** A first account, one more account, or a renewed sign-in — not one that was already there. */
export function newGrantLanded(
  before: readonly ConnectorGrantRow[],
  now: readonly ConnectorGrantRow[],
  provider: string,
): boolean {
  const known = workingGrants(before, provider);
  return [...workingGrants(now, provider)].some((grant) => !known.has(grant));
}

export interface ConnectorSignInWatchInput {
  readonly provider: string;
  /** Reads the list past every cache and shows it; null when it couldn't be read. */
  readonly read: () => Promise<readonly ConnectorGrantRow[] | null>;
  readonly onLanded?: () => void;
}

/**
 * Start it on the click, before the sign-in opens: the first answer is what
 * was there before. Returns the stop.
 */
export function watchConnectorSignIn(input: ConnectorSignInWatchInput): () => void {
  let before: readonly ConnectorGrantRow[] | null = null;
  let stopped = false;
  let reading = false;
  let readAgain = false;

  const look = async () => {
    if (stopped) return;
    if (reading) {
      readAgain = true;
      return;
    }
    reading = true;
    const rows = await input.read().catch(() => null);
    reading = false;
    if (stopped) return;
    if (rows !== null) {
      if (before === null) before = rows;
      else if (newGrantLanded(before, rows, input.provider)) {
        stop();
        input.onLanded?.();
        return;
      }
    }
    if (readAgain) {
      readAgain = false;
      void look();
    }
  };
  const onBack = () => {
    if (document.visibilityState !== "hidden") void look();
  };
  const poll = window.setInterval(() => {
    // A slow answer is waited for, not asked again behind its back.
    if (!reading) onBack();
  }, CONNECTOR_WATCH_POLL_MS);
  const pollEnd = window.setTimeout(
    () => window.clearInterval(poll),
    CONNECTOR_WATCH_POLL_FOR_MS,
  );
  function stop() {
    stopped = true;
    window.clearInterval(poll);
    window.clearTimeout(pollEnd);
    window.removeEventListener("focus", onBack);
    document.removeEventListener("visibilitychange", onBack);
  }
  window.addEventListener("focus", onBack);
  document.addEventListener("visibilitychange", onBack);
  void look();
  return stop;
}
