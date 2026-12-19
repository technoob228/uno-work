import type { DesktopUno2PendingSwitch } from "@t3tools/contracts";
import { parseScopedThreadKey } from "@t3tools/client-runtime";
import { useEffect, useRef, useState } from "react";

import { useDevMode } from "../../devMode";
import { readPrimaryEnvironmentDescriptor } from "../../environments/primary";
import { useOutboxStore } from "../../outbox/outboxStore";
import {
  claimQueuedMessages,
  QUEUED_MESSAGE_HOLD_AFTER_MS,
  useQueuedMessageStore,
} from "../../queuedMessageStore";
import { selectEnvironmentState, useStore } from "../../store";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";

function collectLocalBusyThreadIds(): string[] {
  const primaryEnvironmentId = readPrimaryEnvironmentDescriptor()?.environmentId ?? null;
  const ids = new Set<string>();
  const now = Date.now();

  if (primaryEnvironmentId) {
    const envState = selectEnvironmentState(useStore.getState(), primaryEnvironmentId);
    for (const [threadId, session] of Object.entries(envState.threadSessionById)) {
      if (
        session &&
        (session.orchestrationStatus === "running" ||
          session.orchestrationStatus === "starting" ||
          Boolean(session.activeTurnId))
      ) {
        ids.add(threadId);
      }
    }
  }

  for (const entry of useOutboxStore.getState().entries) {
    if (entry.status !== "waiting" && entry.status !== "sending") continue;
    if (primaryEnvironmentId && entry.environmentId !== primaryEnvironmentId) continue;
    ids.add(entry.threadId);
  }

  for (const [threadKey, queue] of Object.entries(
    useQueuedMessageStore.getState().queuesByThreadKey,
  )) {
    if (queue.length === 0) continue;
    const ref = parseScopedThreadKey(threadKey);
    if (primaryEnvironmentId && ref && ref.environmentId !== primaryEnvironmentId) continue;
    const hasPending = queue.some((msg) => {
      if (msg.hold) return false;
      const createdAt = Date.parse(msg.createdAt);
      return !Number.isFinite(createdAt) || now - createdAt < QUEUED_MESSAGE_HOLD_AFTER_MS;
    });
    if (hasPending) {
      ids.add(ref ? ref.threadId : threadKey);
    }
  }

  return Array.from(ids);
}

function formatWorkingChatsPrompt(count: number): string {
  return count === 1
    ? "1 chat is working. Switching will stop it."
    : `${count} chats are working. Switching will stop them.`;
}

function formatWaitingChatsText(count: number): string {
  return count === 1
    ? "Waiting for 1 chat to finish before switching…"
    : `Waiting for ${count} chats to finish before switching…`;
}

/**
 * Hidden Uno Work 2.0 switch in Settings → Developer → Labs.
 * Rendered only inside the desktop app when Dev mode is enabled and the
 * signed-in account is allowed into 2.0 by the console (checked in the desktop
 * main process; hidden in web without the desktop bridge).
 */
export function Uno2SwitchRow() {
  const devMode = useDevMode();
  const [eligible, setEligible] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [blockedPrompt, setBlockedPrompt] = useState<{
    readonly targetEnabled: boolean;
    readonly activeChats: number;
  } | null>(null);
  const [pendingSwitch, setPendingSwitch] = useState<DesktopUno2PendingSwitch | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const claimedReleasesRef = useRef<Array<() => void>>([]);

  const releaseClaimedQueues = () => {
    for (const release of claimedReleasesRef.current.splice(0)) {
      release();
    }
  };

  const holdQueuedSendsDuringSwitch = () => {
    releaseClaimedQueues();
    const keys = Object.keys(useQueuedMessageStore.getState().queuesByThreadKey);
    for (const key of keys) {
      claimedReleasesRef.current.push(claimQueuedMessages(key));
    }
  };

  useEffect(() => {
    return () => {
      releaseClaimedQueues();
    };
  }, []);

  useEffect(() => {
    const desktopUno2 = window.desktopBridge?.uno2;
    if (!devMode || !desktopUno2) {
      setEligible(false);
      setEnabled(false);
      setPendingSwitch(null);
      setBlockedPrompt(null);
      setErrorMessage(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const isEligible = desktopUno2.getEligibility
          ? (await desktopUno2.getEligibility()) === true
          : false;
        if (cancelled) return;
        if (!isEligible) {
          setEligible(false);
          setEnabled(false);
          setPendingSwitch(null);
          setBlockedPrompt(null);
          setErrorMessage(null);
          return;
        }
        const state = desktopUno2.getState ? await desktopUno2.getState() : null;
        const currentEnabled = state ? state.enabled : (await desktopUno2.getEnabled()) === true;
        if (cancelled) return;
        setEligible(true);
        setEnabled(currentEnabled);
        setPendingSwitch(state?.pendingSwitch ?? null);
        setSwitching(state?.switching === true);
        setErrorMessage(state?.lastError ?? null);
      } catch {
        if (!cancelled) {
          setEligible(false);
          setEnabled(false);
        }
      }
    };
    void refresh();
    const unsubscribeChanged = desktopUno2.onChanged?.((next) => {
      if (cancelled) return;
      setEnabled(next === true);
      if (!next) {
        void refresh();
      }
    });
    const unsubscribeState = desktopUno2.onStateChanged?.((nextState) => {
      if (cancelled) return;
      setEnabled(nextState.enabled === true);
      setPendingSwitch(nextState.pendingSwitch ?? null);
      setSwitching(nextState.switching === true);
      setErrorMessage(nextState.lastError ?? null);
      if (nextState.pendingSwitch || nextState.switching) {
        setBlockedPrompt(null);
      }
      if (!nextState.switching) {
        releaseClaimedQueues();
      }
    });
    return () => {
      cancelled = true;
      unsubscribeChanged?.();
      unsubscribeState?.();
    };
  }, [devMode]);

  if (!devMode || !eligible || !window.desktopBridge?.uno2) {
    return null;
  }

  const runSwitchRequest = async (next: boolean, when: "immediate" | "wait") => {
    const desktopUno2 = window.desktopBridge?.uno2;
    if (switching || !desktopUno2) return;
    setErrorMessage(null);
    const clientBusyThreadIds = collectLocalBusyThreadIds();

    if (desktopUno2.requestSwitch) {
      if (when === "immediate") {
        setSwitching(true);
        holdQueuedSendsDuringSwitch();
      }
      try {
        const result = await desktopUno2.requestSwitch(next, {
          when,
          clientBusyThreadIds,
        });
        setEnabled(result.enabled);
        if (result.blockedReason === "active-chats" && (result.activeChats ?? 0) > 0) {
          releaseClaimedQueues();
          setSwitching(false);
          if (result.waiting) {
            setBlockedPrompt(null);
            setPendingSwitch({
              targetEnabled: next,
              activeChats: result.activeChats ?? 1,
            });
          } else {
            setBlockedPrompt({
              targetEnabled: next,
              activeChats: result.activeChats ?? 1,
            });
          }
          return;
        }
        setBlockedPrompt(null);
        if (result.error) {
          setErrorMessage(result.error);
        }
        if (!result.switched) {
          releaseClaimedQueues();
          setSwitching(false);
        }
      } catch (error) {
        releaseClaimedQueues();
        setSwitching(false);
        setErrorMessage(error instanceof Error ? error.message : "Could not switch Uno Work mode.");
      }
      return;
    }

    setSwitching(true);
    holdQueuedSendsDuringSwitch();
    try {
      const updated = await desktopUno2.setEnabled(next);
      setEnabled(updated);
      if (updated !== next) {
        releaseClaimedQueues();
        setSwitching(false);
      }
    } catch {
      releaseClaimedQueues();
      setSwitching(false);
    }
  };

  const handleCancel = async () => {
    const desktopUno2 = window.desktopBridge?.uno2;
    setBlockedPrompt(null);
    setPendingSwitch(null);
    releaseClaimedQueues();
    await desktopUno2?.cancelPendingSwitch?.().catch(() => undefined);
  };

  return (
    <SettingsRow
      title="Uno Work 2.0"
      description="Switch this app to Uno Work 2.0. Reversible anytime from Settings → Developer."
      control={
        <Switch
          checked={enabled}
          disabled={switching || pendingSwitch !== null}
          onCheckedChange={(checked) => void runSwitchRequest(Boolean(checked), "immediate")}
          aria-label="Uno Work 2.0"
          data-testid="uno2-switch-toggle"
        />
      }
    >
      {blockedPrompt ? (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
          data-testid="uno2-switch-busy-prompt"
        >
          <span>{formatWorkingChatsPrompt(blockedPrompt.activeChats)}</span>
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={() => void runSwitchRequest(blockedPrompt.targetEnabled, "wait")}
              data-testid="uno2-switch-when-done"
            >
              Switch when they finish
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => void handleCancel()}
              data-testid="uno2-switch-cancel"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      {pendingSwitch ? (
        <div
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground"
          data-testid="uno2-switch-waiting"
        >
          <span>{formatWaitingChatsText(pendingSwitch.activeChats)}</span>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void handleCancel()}
            data-testid="uno2-switch-cancel-waiting"
          >
            Cancel
          </Button>
        </div>
      ) : null}
      {errorMessage ? (
        <div
          className="mt-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          data-testid="uno2-switch-error"
        >
          {errorMessage}
        </div>
      ) : null}
    </SettingsRow>
  );
}
