/**
 * Keeps the ops-gate approver + frozen status fresh (deployApprovalsStore.ts)
 * so approvers always have the single quiet «Закрыть выкатки» button, while
 * keeping per-deploy cards, counts, and system notifications strictly behind
 * the Labs flag `deployApprovals` (off by default).
 */
import { useEffect } from "react";

import { subscribeAccountIdentity } from "../account/accountIdentity";
import { DeployRequestDialog } from "../components/inbox/DeployRequestDialog";
import { useFeatureFlag } from "../hooks/useFeatureFlags";

import { newlyWaiting } from "./deployApprovals.logic";
import {
  focusDeployRequest,
  nextPollDelay,
  refreshDeployApprovals,
  resetDeployApprovalsGate,
  setDeployApprovalsEnabled,
  useDeployApprovalsStore,
} from "./deployApprovalsStore";
import { showSystemNotification } from "../inbox/systemNotifications";

export function DeployApprovalsListener() {
  // Labs → "Deploy windows in the Inbox": off by default (Misha 13.11).
  // When off: silent check for approver + frozen status only (no cards, no
  // waiting counts, no system notifications). Non-approvers stop after 1 check.
  const cardsEnabled = useFeatureFlag("deployApprovals");
  useEffect(() => {
    setDeployApprovalsEnabled(cardsEnabled);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let running = false;

    const clearTimer = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };

    const schedule = () => {
      clearTimer();
      if (disposed) return;
      const state = useDeployApprovalsStore.getState();
      if (state.stopped) return;
      const delay = nextPollDelay({
        visible: document.visibilityState === "visible",
        nowMs: Date.now(),
        fastUntil: state.fastUntil,
        cardsEnabled,
      });
      if (delay === null) return;
      timer = setTimeout(() => void tick(), delay);
    };

    const tick = async () => {
      if (disposed || running) return;
      if (!cardsEnabled && document.visibilityState !== "visible") return;
      running = true;
      const previous = useDeployApprovalsStore.getState().gate;
      const next = await refreshDeployApprovals().finally(() => {
        running = false;
      });
      if (disposed) return;
      if (cardsEnabled && next) {
        for (const request of newlyWaiting(previous, next)) {
          showSystemNotification({
            tag: `ops-gate:${request.id}`,
            kind: "agent.approval",
            title: `${request.kind === "critical" ? "Критичное: " : ""}${request.machine || "Машина"} просит окно в прод`,
            body: `${request.summary} · ${request.minutes} мин`,
            viewingItsChat: false,
            onClick: () => focusDeployRequest(request),
          });
        }
      }
      schedule();
    };

    // Window focused or tab shown again: ask now; when hidden in freeze-only
    // mode, pause polling until visible again.
    const onFocusOrVisibility = () => {
      if (document.visibilityState !== "visible") {
        if (!cardsEnabled) clearTimer();
        return;
      }
      if (running || useDeployApprovalsStore.getState().stopped) return;
      void tick();
    };
    // "Открыть" was pressed (Labs on): poll fast from now on, not from the next tick.
    const unsubscribeStore = useDeployApprovalsStore.subscribe((state, prev) => {
      if (cardsEnabled && state.fastUntil > prev.fastUntil && !running) schedule();
    });
    // Sign-out wipes gate state immediately; sign-in after 401/sign-out checks once.
    const unsubscribeIdentity = subscribeAccountIdentity((event) => {
      if (event.kind === "signed-out") {
        clearTimer();
        resetDeployApprovalsGate({ stopped: true, needsSignIn: true });
        return;
      }
      if (event.kind === "known") {
        const state = useDeployApprovalsStore.getState();
        if (state.needsSignIn && !running) {
          useDeployApprovalsStore.setState({ stopped: false, needsSignIn: false });
          void tick();
        }
      }
    });

    if (!useDeployApprovalsStore.getState().stopped) {
      void tick();
    }
    window.addEventListener("focus", onFocusOrVisibility);
    document.addEventListener("visibilitychange", onFocusOrVisibility);
    return () => {
      disposed = true;
      clearTimer();
      unsubscribeStore();
      unsubscribeIdentity();
      window.removeEventListener("focus", onFocusOrVisibility);
      document.removeEventListener("visibilitychange", onFocusOrVisibility);
    };
  }, [cardsEnabled]);

  return cardsEnabled ? <DeployRequestDialog /> : null;
}
