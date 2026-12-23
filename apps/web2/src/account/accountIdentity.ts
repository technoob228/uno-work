/**
 * Lightweight leaf registry for the signed-in Uno account id, account bridge,
 * and sign-out hooks. Kept free of imports so storage modules (such as
 * `chatBoxFiles.ts`) can scope data per account and clean up on sign-out
 * without circular dependencies.
 */
export type AccountIdentityEvent =
  | { readonly kind: "known"; readonly accountId: string }
  | { readonly kind: "local" }
  | { readonly kind: "signed-out"; readonly previousAccountId: string | null };

export interface AccountIdentityBridge {
  readonly getTransport: () => "work-proxy" | "desktop" | "none";
  readonly fetchMe: () => Promise<unknown>;
}

let activeAccountId: string | null = null;
let bridge: AccountIdentityBridge | null = null;
const identityListeners = new Set<(event: AccountIdentityEvent) => void>();
const signOutHooks = new Set<(previousAccountId: string | null) => Promise<void> | void>();

export function registerAccountBridge(next: AccountIdentityBridge): void {
  bridge = next;
  if (next.getTransport() === "none") {
    for (const listener of identityListeners) {
      listener({ kind: "local" });
    }
  }
}

export function currentAccountTransport(): "work-proxy" | "desktop" | "none" | null {
  return bridge ? bridge.getTransport() : null;
}

export function currentAccountId(): string | null {
  return activeAccountId;
}

export async function fetchCurrentAccountId(): Promise<string | null> {
  if (activeAccountId !== null) return activeAccountId;
  if (!bridge || bridge.getTransport() === "none") return null;
  try {
    const me = await bridge.fetchMe();
    if (me && typeof me === "object") {
      const id = (me as { readonly id?: unknown }).id;
      if (typeof id === "number" && Number.isFinite(id)) {
        const resolved = String(id);
        recordAccountIdentity(resolved);
        return resolved;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function subscribeAccountIdentity(
  listener: (event: AccountIdentityEvent) => void,
): () => void {
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

/** Runs before sign-out finishes so account-local files are wiped at once. */
export function registerAccountSignOutHook(
  hook: (previousAccountId: string | null) => Promise<void> | void,
): () => void {
  signOutHooks.add(hook);
  return () => {
    signOutHooks.delete(hook);
  };
}

export function recordAccountIdentity(accountId: string): void {
  if (activeAccountId === accountId) return;
  activeAccountId = accountId;
  for (const listener of identityListeners) {
    listener({ kind: "known", accountId });
  }
}

export function resetAccountIdentity(): void {
  activeAccountId = null;
}

export async function runAccountSignOutHooks(): Promise<void> {
  const previousAccountId = activeAccountId;
  activeAccountId = null;
  for (const listener of identityListeners) {
    listener({ kind: "signed-out", previousAccountId });
  }
  await Promise.allSettled(
    Array.from(signOutHooks, (hook) => Promise.resolve().then(() => hook(previousAccountId))),
  );
}
