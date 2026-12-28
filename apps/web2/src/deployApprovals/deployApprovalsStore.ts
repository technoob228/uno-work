/**
 * Ops-gate status and deploy-window requests (deployApprovals.logic.ts):
 *
 * - Even with the Labs flag `deployApprovals` off (default), the window checks
 *   `GET /api/v1/ops-gate/inbox` silently once when an Uno account session is
 *   available (`accountTransport() !== "none"`). Non-approvers (or 401/403/404)
 *   stop immediately after that single check (`stopped = true`) with zero
 *   ongoing polling and zero UI. Approvers get the single quiet global
 *   «Закрыть выкатки» freeze button, polled lightly every 60 s while visible
 *   (paused when hidden, refreshed on focus/freeze), with zero per-deploy
 *   cards, zero waiting counts, and zero system notifications.
 * - With the Labs flag `deployApprovals` on, full per-deploy cards, counts,
 *   and system notifications are enabled (15 s visible, 60 s hidden, 3 s for
 *   two minutes after opening the Touch ID page).
 */
import { create } from "zustand";

import {
  AccountHttpError,
  AccountSignInRequiredError,
  accountRequest,
  accountTransport,
} from "../account/unoAccount";
import { openUntrustedLinkExternally } from "../lib/externalLinks";
import { toastManager } from "../components/ui/toast";
import {
  type DeployApprovals,
  type DeployRequest,
  NOT_AN_APPROVER,
  conflictMessage,
  parseDeployApprovals,
  visibleRequests,
  waitingCount,
} from "./deployApprovals.logic";

const INBOX_PATH = "/api/v1/ops-gate/inbox";

interface DeployApprovalsState {
  /** The Labs flag `deployApprovals` is on (cards, counts, notifications). */
  readonly enabled: boolean;
  /** null — not asked yet. */
  readonly gate: DeployApprovals | null;
  /** The console said no for good (not approver, not signed in, 401/403/404, no account transport). */
  readonly stopped: boolean;
  /** Last check failed because the user wasn't signed in (re-check once after sign-in). */
  readonly needsSignIn: boolean;
  /** Request id (or "freeze") being answered right now. */
  readonly busy: Readonly<Record<string, true>>;
  /** Poll fast until this time (ms). */
  readonly fastUntil: number;
  /**
   * The request a notification click opened (DeployRequestDialog): the copy
   * the notification was made from, so the card shows at once — the live one
   * from `gate` replaces it as soon as it is there. null — nothing opened.
   */
  readonly focused: DeployRequest | null;
}

export const useDeployApprovalsStore = create<DeployApprovalsState>(() => ({
  enabled: false,
  gate: null,
  stopped: false,
  needsSignIn: false,
  busy: {},
  fastUntil: 0,
  focused: null,
}));

function gateForMode(gate: DeployApprovals, cardsEnabled: boolean): DeployApprovals {
  if (!gate.approver) return NOT_AN_APPROVER;
  return cardsEnabled ? gate : { ...gate, requests: [] };
}

/** Requests waiting for a decision — only counted when the Labs flag is on. */
export function useDeployWaitingCount(): number {
  return useDeployApprovalsStore((state) => (state.enabled ? waitingCount(state.gate) : 0));
}

/**
 * Cards a "Needs you" list shows now — waiting requests and open windows
 * (only counted when the Labs flag is on).
 */
export function useDeployLiveCount(): number {
  return useDeployApprovalsStore((state) =>
    state.enabled ? visibleRequests(state.gate, Date.now(), 0).length : 0,
  );
}

let inFlight: Promise<DeployApprovals | null> | null = null;

/**
 * The Labs flag changed: off drops cards, counts, and any focused dialog
 * immediately while preserving approver + frozen status for the freeze button.
 */
export function setDeployApprovalsEnabled(enabled: boolean): void {
  const current = useDeployApprovalsStore.getState();
  if (current.enabled === enabled) return;
  useDeployApprovalsStore.setState(
    enabled
      ? { enabled: true, stopped: false }
      : {
          enabled: false,
          gate: current.gate ? gateForMode(current.gate, false) : null,
          fastUntil: 0,
          focused: null,
        },
  );
}

/** Forget cached gate state (sign-out or test reset). */
export function resetDeployApprovalsGate(options?: {
  readonly stopped?: boolean;
  readonly needsSignIn?: boolean;
}): void {
  useDeployApprovalsStore.setState({
    gate: null,
    stopped: options?.stopped ?? false,
    needsSignIn: options?.needsSignIn ?? false,
    busy: {},
    fastUntil: 0,
    focused: null,
  });
}

/**
 * A notification was clicked: show this request's card right away, in any
 * layout (the dialog draws from what the notification already had — no
 * waiting for the console, the sidebar or a chat), and ask the console for a
 * fresh answer behind it. Ignored when the Labs flag is off.
 */
export function focusDeployRequest(request: DeployRequest): void {
  if (!useDeployApprovalsStore.getState().enabled) return;
  useDeployApprovalsStore.setState({ focused: request });
  void refreshDeployApprovals();
}

export function closeDeployFocus(): void {
  useDeployApprovalsStore.setState({ focused: null });
}

/** The focused request as the console last said it (falls back to the notification's copy). */
export function useFocusedDeployRequest(): DeployRequest | null {
  return useDeployApprovalsStore((state) => {
    if (!state.enabled) return null;
    const focused = state.focused;
    if (!focused) return null;
    return state.gate?.requests.find((q) => q.id === focused.id) ?? focused;
  });
}

/** Ask the console now; the previous answer is kept on a passing error. */
export function refreshDeployApprovals(): Promise<DeployApprovals | null> {
  if (inFlight) return inFlight;
  const run = async (): Promise<DeployApprovals | null> => {
    if (accountTransport() === "none") {
      useDeployApprovalsStore.setState({
        gate: NOT_AN_APPROVER,
        stopped: true,
        needsSignIn: false,
      });
      return null;
    }
    try {
      const parsed = parseDeployApprovals(await accountRequest("GET", INBOX_PATH));
      const cardsEnabled = useDeployApprovalsStore.getState().enabled;
      const gate = gateForMode(parsed, cardsEnabled);
      useDeployApprovalsStore.setState({
        gate,
        stopped: !gate.approver,
        needsSignIn: false,
      });
      return gate;
    } catch (cause) {
      const status = cause instanceof AccountHttpError ? cause.status : 0;
      const signInRequired = status === 401 || cause instanceof AccountSignInRequiredError;
      // 401/403 — not signed in or not the person's own interface session;
      // 404 — a console without the gate. Stop after this one request.
      if (signInRequired || status === 403 || status === 404) {
        useDeployApprovalsStore.setState({
          gate: NOT_AN_APPROVER,
          stopped: true,
          needsSignIn: signInRequired,
        });
      }
      return null;
    }
  };
  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/**
 * How long until the next poll (ms), or `null` when polling should pause
 * until the tab becomes visible or focused again.
 */
export function nextPollDelay(input: {
  readonly visible: boolean;
  readonly nowMs: number;
  readonly fastUntil: number;
  readonly cardsEnabled?: boolean;
}): number | null {
  const cardsEnabled = input.cardsEnabled ?? true;
  if (!cardsEnabled) {
    return input.visible ? 60_000 : null;
  }
  if (input.nowMs < input.fastUntil) return 3_000;
  return input.visible ? 15_000 : 60_000;
}

function setBusy(key: string, on: boolean): void {
  useDeployApprovalsStore.setState((state) => {
    if (on) return { busy: { ...state.busy, [key]: true } };
    const { [key]: _done, ...rest } = state.busy;
    return { busy: rest };
  });
}

async function answer(
  key: string,
  path: string,
  failTitle: string,
  doneTitle: string,
  options?: { readonly onSuccess?: () => void },
): Promise<void> {
  if (useDeployApprovalsStore.getState().busy[key]) return;
  setBusy(key, true);
  try {
    const out = await accountRequest("POST", path);
    options?.onSuccess?.();
    toastManager.add({ type: "success", title: conflictMessage(out) ?? doneTitle });
  } catch (cause) {
    if (cause instanceof AccountHttpError && cause.status === 409) {
      // Someone already decided (in Telegram, or the window ran out).
      toastManager.add({
        type: "info",
        title: conflictMessage(cause.body) ?? "Уже решено",
      });
    } else {
      toastManager.add({
        type: "error",
        title: failTitle,
        description: cause instanceof Error ? cause.message : "Консоль не ответила.",
      });
    }
  } finally {
    setBusy(key, false);
    await refreshDeployApprovals();
  }
}

export function denyDeployRequest(request: DeployRequest): Promise<void> {
  return answer(
    String(request.id),
    `${INBOX_PATH}/${request.id}/deny`,
    "Не получилось отказать",
    "Отказано",
  );
}

export function closeDeployWindow(request: DeployRequest): Promise<void> {
  return answer(
    String(request.id),
    `${INBOX_PATH}/${request.id}/close`,
    "Не получилось закрыть окно",
    "Окно закрыто",
  );
}

export function freezeDeploys(): Promise<void> {
  const state = useDeployApprovalsStore.getState();
  if (!state.gate?.approver || state.gate.frozen || state.busy.freeze) {
    return Promise.resolve();
  }
  return answer("freeze", `${INBOX_PATH}/freeze`, "Не получилось закрыть выкатки", "Выкатки закрыты", {
    onSuccess: () => {
      useDeployApprovalsStore.setState((current) =>
        current.gate?.approver ? { gate: { ...current.gate, frozen: true } } : current,
      );
    },
  });
}

/**
 * "Открыть на N мин": the console's Touch ID page in the system browser (a
 * new tab on the web). The card itself never opens a window.
 */
export function openDeployApprovalPage(request: DeployRequest): boolean {
  if (!request.approveUrl) return false;
  const opened = openUntrustedLinkExternally(request.approveUrl);
  if (opened) useDeployApprovalsStore.setState({ fastUntil: Date.now() + 2 * 60_000 });
  return opened;
}
