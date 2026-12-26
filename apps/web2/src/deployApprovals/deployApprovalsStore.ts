/**
 * Deploy-window requests (deployApprovals.logic.ts) as the window holds them:
 * the console's last answer, polled with the person's account session —
 * every 15 s while the window is visible, every minute behind other windows,
 * every 3 s for two minutes after "Открыть" (the person is in the browser
 * with Touch ID and comes back to see it open). A person who isn't an
 * approver, or an interface without the account (`accountTransport() ===
 * "none"`), asks once and stops.
 *
 * Behind the Labs flag `deployApprovals` (off by default, Misha 13.11): off —
 * `enabled` false, nothing asked, nothing kept, every count 0.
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
  enrollErrorMessage,
  parseDeployApprovals,
  visibleRequests,
  waitingCount,
} from "./deployApprovals.logic";

const INBOX_PATH = "/api/v1/ops-gate/inbox";
/** One-time enroll link lives 15 min on the server; stop fast polling after it expires. */
export const ENROLL_FAST_POLL_WINDOW_MS = 15 * 60_000;

interface DeployApprovalsState {
  /** The Labs flag is on (DeployApprovalsListener sets it). */
  readonly enabled: boolean;
  /** null — not asked yet. */
  readonly gate: DeployApprovals | null;
  /** The console said no for good (not signed in, not this interface, no such route). */
  readonly stopped: boolean;
  /** Request id (or "freeze") being answered right now. */
  readonly busy: Readonly<Record<string, true>>;
  /** Poll fast until this time (ms). */
  readonly fastUntil: number;
  /** True while `POST /api/v1/ops-gate/inbox/enroll` is in flight. */
  readonly enrollBusy: boolean;
  /** True after an enroll link was sent to Telegram DM, until `passkeys > 0` or expiry. */
  readonly enrollSent: boolean;
  /** Timestamp (ms) when `enrollSent` became true (0 when unset). */
  readonly enrollSentAt: number;
  /** Last error from `requestEnroll()`, cleared on retry or once passkey appears. */
  readonly enrollError: string | null;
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
  busy: {},
  fastUntil: 0,
  enrollBusy: false,
  enrollSent: false,
  enrollSentAt: 0,
  enrollError: null,
  focused: null,
}));

/** Requests waiting for a decision — added to the bell's and the Inbox row's count. */
export function useDeployWaitingCount(): number {
  return useDeployApprovalsStore((state) => waitingCount(state.gate));
}

/**
 * Cards a "Needs you" list shows now — waiting requests and open windows
 * (Home's section appears for them even with no chat waiting).
 */
export function useDeployLiveCount(): number {
  return useDeployApprovalsStore((state) => visibleRequests(state.gate, Date.now(), 0).length);
}

let inFlight: Promise<DeployApprovals | null> | null = null;

/** The Labs flag changed: off forgets everything (cards and counts disappear). */
export function setDeployApprovalsEnabled(enabled: boolean): void {
  if (useDeployApprovalsStore.getState().enabled === enabled) return;
  useDeployApprovalsStore.setState(
    enabled
      ? { enabled: true, stopped: false }
      : {
          enabled: false,
          gate: null,
          stopped: false,
          busy: {},
          fastUntil: 0,
          enrollBusy: false,
          enrollSent: false,
          enrollSentAt: 0,
          enrollError: null,
          focused: null,
        },
  );
}

/**
 * A notification was clicked: show this request's card right away, in any
 * layout (the dialog draws from what the notification already had — no
 * waiting for the console, the sidebar or a chat), and ask the console for a
 * fresh answer behind it.
 */
export function focusDeployRequest(request: DeployRequest): void {
  useDeployApprovalsStore.setState({ focused: request });
  void refreshDeployApprovals();
}

export function closeDeployFocus(): void {
  useDeployApprovalsStore.setState({ focused: null });
}

/** The focused request as the console last said it (falls back to the notification's copy). */
export function useFocusedDeployRequest(): DeployRequest | null {
  return useDeployApprovalsStore((state) => {
    const focused = state.focused;
    if (!focused) return null;
    return state.gate?.requests.find((q) => q.id === focused.id) ?? focused;
  });
}

/** Ask the console now; the previous answer is kept on a passing error. */
export function refreshDeployApprovals(): Promise<DeployApprovals | null> {
  if (inFlight) return inFlight;
  const run = async (): Promise<DeployApprovals | null> => {
    if (!useDeployApprovalsStore.getState().enabled) return null;
    if (accountTransport() === "none") {
      useDeployApprovalsStore.setState({ gate: NOT_AN_APPROVER, stopped: true });
      return null;
    }
    try {
      const gate = parseDeployApprovals(await accountRequest("GET", INBOX_PATH));
      // Turned off while it was asking: keep nothing.
      if (!useDeployApprovalsStore.getState().enabled) return null;
      const nowMs = Date.now();
      useDeployApprovalsStore.setState((state) => {
        const enrollExpired =
          state.enrollSent &&
          state.enrollSentAt > 0 &&
          nowMs - state.enrollSentAt >= ENROLL_FAST_POLL_WINDOW_MS;
        const clearEnroll = gate.passkeys > 0 || !gate.approver || enrollExpired;
        return {
          gate,
          stopped: !gate.approver,
          ...(clearEnroll ? { enrollSent: false, enrollSentAt: 0, enrollError: null } : {}),
        };
      });
      return gate;
    } catch (cause) {
      const status = cause instanceof AccountHttpError ? cause.status : 0;
      // 403 — not the person's own interface session (an operator, an agent
      // key); 404 — a console without the gate. Signed out — the same.
      if (!useDeployApprovalsStore.getState().enabled) return null;
      if (status === 403 || status === 404 || cause instanceof AccountSignInRequiredError) {
        useDeployApprovalsStore.setState({ gate: NOT_AN_APPROVER, stopped: true });
      }
      return null;
    }
  };
  inFlight = run().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** How long until the next poll (ms). */
export function nextPollDelay(input: {
  readonly visible: boolean;
  readonly nowMs: number;
  readonly fastUntil: number;
  readonly enrollSent?: boolean;
  readonly passkeys?: number;
}): number {
  if (input.enrollSent && (input.passkeys ?? 0) === 0) return 3_000;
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
): Promise<void> {
  setBusy(key, true);
  try {
    const out = await accountRequest("POST", path);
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
  return answer("freeze", `${INBOX_PATH}/freeze`, "Не получилось заморозить", "Всё заморожено");
}

/**
 * Ask the console to DM a one-time Touch ID enrollment link to the approver's
 * Telegram. On success sets `enrollSent` so the listener polls every 3 s until
 * `passkeys > 0` and the card flips smoothly to ready.
 */
export async function requestEnroll(): Promise<boolean> {
  const current = useDeployApprovalsStore.getState();
  if (!current.enabled || current.enrollBusy) return false;
  useDeployApprovalsStore.setState({ enrollBusy: true, enrollError: null });
  try {
    await accountRequest("POST", `${INBOX_PATH}/enroll`);
    if (!useDeployApprovalsStore.getState().enabled) return false;
    useDeployApprovalsStore.setState({
      enrollBusy: false,
      enrollSent: true,
      enrollSentAt: Date.now(),
      enrollError: null,
    });
    return true;
  } catch (cause) {
    if (!useDeployApprovalsStore.getState().enabled) return false;
    const message =
      cause instanceof AccountHttpError
        ? enrollErrorMessage(cause.status, cause.body, cause.retryAfterMs)
        : cause instanceof AccountSignInRequiredError
          ? "Войдите в аккаунт Uno и попробуйте снова."
          : cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось отправить ссылку в Telegram.";
    useDeployApprovalsStore.setState({
      enrollBusy: false,
      enrollError: message,
    });
    return false;
  }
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
