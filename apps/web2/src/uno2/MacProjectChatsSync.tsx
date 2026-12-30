/**
 * Live Mac desktop project-chats push hook (delivered over UI OTA, zero Electron rebuild).
 *
 * When running inside the signed-in Uno Work desktop app on a personal Mac paired via
 * `uno-connect` (`connectHelper.state()`), and ONLY when the owner has explicitly enabled
 * bots on this Mac (`botExecEnabled === true` with non-empty `botAllowedFolders`), this
 * component pushes a strictly sanitized, bounded snapshot of active/recent local project
 * threads from `useStore` to `POST /api/v1/work/bots/v1/project-chats/sync`.
 *
 * Security & calm-UX invariants:
 * - Never runs in browsers (`accountTransport() !== "desktop"`), `?demo=1`, or before
 *   local environment bootstrap completes (prevents wiping server cache with empty list).
 * - Fail-closed on `botExecEnabled` & `botAllowedFolders` from `GET /api/v1/work/computers`.
 * - Skips archived threads, assistant helper threads, subagents, and "Keep other agents out".
 * - Client-side secret redaction + server-side secret redaction + fail-closed project filter.
 * - Silent exponential/10m backoff on 404/403/5xx — zero toasts, zero retry storms.
 *
 * @module uno2/MacProjectChatsSync
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

import { AccountHttpError, accountTransport } from "../account/unoAccount";
import { lifecycleBackend } from "../computersLifecycle/backend";
import { usePrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "../environments/primary";
import { useStore } from "../store";
import {
  getSharedFluidBotsClient,
  isDesktopAccountBotsBaseUrl,
  isFluidBotsConnectingError,
} from "./fluidBotsClient";
import { buildLocalMacSyncPayload } from "./projectChats.logic";
import { useFluidBots } from "./useUno2Data";
import { matchWorkComputerPolicy, useWorkComputersPolicy } from "./workComputersPolicy";

/** Debounce delay after a thread status/title change before pushing a fresh snapshot. */
const CHANGE_DEBOUNCE_MS = 4_000;
/** Gentle keep-alive interval while the app window is visible (< 90s server freshness). */
const HEARTBEAT_MS = 60_000;
/** Silent backoff after 404 (older server) or 403 (policy/auth refusal). */
const REFUSAL_BACKOFF_MS = 10 * 60_000;
/** Shorter silent backoff after transient 5xx / network failure. */
const TRANSIENT_BACKOFF_MS = 2 * 60_000;

function isHardRefusal(error: unknown): boolean {
  if (error instanceof AccountHttpError) {
    return error.status === 403 || error.status === 404 || error.status === 405;
  }
  if (isFluidBotsConnectingError(error)) {
    return error.status === 404;
  }
  return error instanceof Error && /\bHTTP 40[345]\b/.test(error.message);
}

export function MacProjectChatsSync() {
  return accountTransport() === "desktop" ? <MacProjectChatsSyncInner /> : null;
}

function MacProjectChatsSyncInner() {
  const queryClient = useQueryClient();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const localEnvState = useStore((state) =>
    primaryEnvironmentId ? state.environmentStateById[primaryEnvironmentId] : undefined,
  );

  const helperQuery = useQuery({
    queryKey: ["uno2", "mac-connect-helper-state"],
    queryFn: () => lifecycleBackend.thisMacHelper(),
    staleTime: 60_000,
    retry: false,
  });

  const helper = helperQuery.data;
  const helperId =
    helper?.installed && helper.computerId && /^\d+$/.test(helper.computerId.trim())
      ? helper.computerId.trim()
      : null;

  const { computers: policyRecords } = useWorkComputersPolicy(helperId !== null);
  const { bots } = useFluidBots({ enabled: helperId !== null });

  const matchedPolicy = useMemo(() => {
    if (!helperId) return null;
    return matchWorkComputerPolicy(policyRecords, {
      helperComputerId: helperId,
      name: helper?.name ?? primaryDescriptor?.label ?? null,
    });
  }, [helper?.name, helperId, policyRecords, primaryDescriptor?.label]);

  const syncEligible =
    helperId !== null &&
    matchedPolicy !== null &&
    matchedPolicy.botExecEnabled === true &&
    matchedPolicy.botAllowedFolders.length > 0 &&
    bots.length > 0 &&
    localEnvState?.bootstrapComplete === true;

  const computerName =
    matchedPolicy?.name ||
    helper?.name?.trim() ||
    primaryDescriptor?.label?.trim() ||
    `Mac ${helperId ?? ""}`;

  const snapshot = useMemo(() => {
    if (!syncEligible || !helperId || !matchedPolicy || !localEnvState) return null;
    return buildLocalMacSyncPayload({
      computerId: helperId,
      computerName,
      allowedFolders: matchedPolicy.botAllowedFolders,
      bots,
      localEnvState,
    });
  }, [bots, computerName, helperId, localEnvState, matchedPolicy, syncEligible]);

  const latestSnapshotRef = useRef(snapshot);
  latestSnapshotRef.current = snapshot;

  const lastSentFingerprintRef = useRef<string | null>(null);
  const lastSentAtRef = useRef<number>(0);
  const backoffUntilRef = useRef<number>(0);
  const inFlightRef = useRef<boolean>(false);

  const pushNow = useEffectEvent(async (forceHeartbeat: boolean): Promise<void> => {
    const current = latestSnapshotRef.current;
    if (!current || inFlightRef.current) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const now = Date.now();
    if (now < backoffUntilRef.current) return;

    const changed = current.fingerprint !== lastSentFingerprintRef.current;
    if (!changed && (!forceHeartbeat || now - lastSentAtRef.current < HEARTBEAT_MS - 2_000)) {
      return;
    }

    const client = getSharedFluidBotsClient();
    if (
      client.getMode() !== "live" ||
      !isDesktopAccountBotsBaseUrl(client.getBaseUrl()) ||
      typeof client.syncProjectChats !== "function"
    ) {
      return;
    }

    inFlightRef.current = true;
    try {
      await client.syncProjectChats(current.payload);
      const wasChanged = current.fingerprint !== lastSentFingerprintRef.current;
      lastSentFingerprintRef.current = current.fingerprint;
      lastSentAtRef.current = Date.now();
      backoffUntilRef.current = 0;
      if (wasChanged) {
        void queryClient.invalidateQueries({
          predicate: (query) =>
            query.queryKey[0] === "uno2" &&
            query.queryKey[1] === "bots" &&
            query.queryKey[3] === "project-chats",
        });
      }
    } catch (error) {
      backoffUntilRef.current =
        Date.now() + (isHardRefusal(error) ? REFUSAL_BACKOFF_MS : TRANSIENT_BACKOFF_MS);
    } finally {
      inFlightRef.current = false;
    }
  });

  // Debounced push whenever local project chats change.
  const fingerprint = snapshot?.fingerprint ?? null;
  useEffect(() => {
    if (!fingerprint) return;
    if (fingerprint === lastSentFingerprintRef.current) return;
    const delay = lastSentFingerprintRef.current === null ? 1_500 : CHANGE_DEBOUNCE_MS;
    const timer = window.setTimeout(() => {
      void pushNow(false);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [fingerprint]);

  // Gentle 60s heartbeat while visible, plus immediate sync on returning to foreground if stale.
  useEffect(() => {
    if (!syncEligible) return;
    const interval = window.setInterval(() => {
      void pushNow(true);
    }, HEARTBEAT_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void pushNow(true);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [syncEligible]);

  return null;
}
