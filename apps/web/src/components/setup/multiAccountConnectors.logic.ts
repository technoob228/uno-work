/**
 * Pure display & polling logic for multi-account OAuth connectors (Gmail,
 * Google Drive, Notion) in Settings → Connectors. Backwards-compatible when
 * the console still returns legacy single-account rows before migration 327.
 *
 * @module components/setup/multiAccountConnectors.logic
 */
import type { ConnectorProvider, SetupConnector } from "../../lib/setupApi";
import { connectorSignedIn } from "./connectorSignIn.logic";

/** Providers that support attaching more than one account per Uno user. */
export const MULTI_ACCOUNT_PROVIDERS: ReadonlySet<ConnectorProvider> = new Set([
  "gmail",
  "google-drive",
  "notion",
]);

export function supportsMultipleAccounts(provider: ConnectorProvider): boolean {
  return MULTI_ACCOUNT_PROVIDERS.has(provider);
}

/**
 * Show "+ Добавить аккаунт" when this provider supports multi-account, is
 * available on the console, and already has at least one connected account.
 */
export function canAddAnotherAccount(
  provider: ConnectorProvider,
  entries: ReadonlyArray<SetupConnector> | undefined,
): boolean {
  if (!supportsMultipleAccounts(provider)) return false;
  if (!entries || entries.length === 0) return false;
  const available = entries.some((entry) => entry.available);
  const hasConnected = entries.some((entry) => connectorSignedIn(entry));
  return available && hasConnected;
}

/**
 * Human-readable label for a connected account row:
 * - `"Work · work@uno.place"` when a distinct label and email both exist;
 * - `"work@uno.place"` when only email/account exists;
 * - `null` when the console omitted account info.
 */
export function connectorAccountCaption(
  connector: Pick<SetupConnector, "account" | "label"> | undefined,
): string | null {
  if (!connector) return null;
  const account = connector.account?.trim() || "";
  const label = connector.label?.trim() || "";
  if (label && account && label.toLowerCase() !== account.toLowerCase()) {
    return `${label} · ${account}`;
  }
  return account || label || null;
}

/**
 * Whether to show the calm "По умолчанию" badge on an account row:
 * - Explicit `isDefault === true` on multi-account rows, OR
 * - First connected row when > 1 accounts exist and none explicitly flagged `isDefault`.
 */
export function isDefaultAccountRow(
  entries: ReadonlyArray<SetupConnector>,
  entry: SetupConnector,
  index: number,
): boolean {
  if (!entry.connected) return false;
  if (entry.isDefault === true) return true;
  if (entries.filter((item) => item.connected).length <= 1) return false;
  const anyExplicit = entries.some((item) => item.connected && item.isDefault === true);
  return !anyExplicit && index === 0;
}

/**
 * Detects when an OAuth connect / reconnect / add-another-account flow has
 * landed cleanly without short-circuiting immediately on an already-connected
 * first account.
 */
export function hasConnectorAuthLanded(input: {
  readonly entries: ReadonlyArray<SetupConnector>;
  readonly beforeSignedInCount: number;
  readonly targetConnectorId?: number | string | null;
}): boolean {
  if (input.targetConnectorId != null) {
    const match = input.entries.find(
      (entry) => entry.id != null && String(entry.id) === String(input.targetConnectorId),
    );
    return connectorSignedIn(match);
  }
  const signedInNow = input.entries.filter((entry) => connectorSignedIn(entry)).length;
  return signedInNow > input.beforeSignedInCount;
}
