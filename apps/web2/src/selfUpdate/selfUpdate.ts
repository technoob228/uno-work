/**
 * "A new version of Uno Work is ready · Update" — the cloud computer updates
 * its own Uno Work when its owner presses the button.
 * Server side: apps/server/src/selfUpdate.ts (+ the root updater in deploy/install.sh).
 */
import type { EnvironmentId } from "@t3tools/contracts";
import type { AgentUpdateStatus } from "@t3tools/shared/agentVersions";
import { queryOptions } from "@tanstack/react-query";

import {
  environmentFetchJson,
  environmentFetchResponse,
  isEnvironmentHttpError,
} from "../environments/http/target";
import {
  evaluateHandProtocolCompatibility,
  normalizeHandProtocol,
  shouldSuppressVersionMismatchBanner,
} from "../uno2/handProtocol";

/** Mirrors `SelfUpdateStatus` in apps/server/src/selfUpdate.ts. */
export interface SelfUpdateStatus {
  readonly supported: boolean;
  readonly canUpdate: boolean;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly available: boolean;
  readonly state: "idle" | "updating" | "done" | "failed";
  readonly step: string | null;
  readonly error: string | null;
  readonly fromVersion: string | null;
  readonly toVersion: string | null;
  readonly rolledBack: boolean;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /**
   * Agents working right now (counted while an update is on offer). Absent
   * from an older Uno Work on the computer: it can only update now.
   */
  readonly workingAgents?: number;
  /** "Update when they finish" is waiting for the agents (until `deadlineAt` at most). */
  readonly waiting?: { readonly requestedAt: string; readonly deadlineAt: string } | null;
}

export async function fetchSelfUpdateStatus(
  environmentId: EnvironmentId,
): Promise<SelfUpdateStatus | null> {
  // A computer on Uno Work before 0.0.113 has no such route: it answers 404 or
  // the app's own index.html. Either way there is nothing to show.
  let response: Response;
  try {
    response = await environmentFetchResponse({
      environmentId,
      pathname: "/api/self-update/status",
    });
  } catch (error) {
    if (isEnvironmentHttpError(error) && error.status === 404) return null;
    throw error;
  }
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) return null;
  const body: unknown = await response.json().catch(() => null);
  return isSelfUpdateStatus(body) ? body : null;
}

function isSelfUpdateStatus(value: unknown): value is SelfUpdateStatus {
  if (typeof value !== "object" || value === null) return false;
  const status = value as Record<string, unknown>;
  return (
    typeof status["supported"] === "boolean" &&
    typeof status["currentVersion"] === "string" &&
    typeof status["state"] === "string"
  );
}

/** Which agents on a computer are behind; null on a computer before this route. */
export async function fetchAgentUpdates(
  environmentId: EnvironmentId,
): Promise<ReadonlyArray<AgentUpdateStatus> | null> {
  try {
    const response = await environmentFetchResponse({
      environmentId,
      pathname: "/api/self-update/agents",
    });
    if (!(response.headers.get("content-type") ?? "").includes("application/json")) return null;
    const body = (await response.json().catch(() => null)) as {
      readonly agents?: ReadonlyArray<AgentUpdateStatus>;
    } | null;
    return Array.isArray(body?.agents) ? body.agents : null;
  } catch (error) {
    if (isEnvironmentHttpError(error) && error.status === 404) return null;
    throw error;
  }
}

export const agentUpdatesQueryOptions = (environmentId: EnvironmentId | null) =>
  queryOptions({
    queryKey: ["agent-updates", environmentId] as const,
    queryFn: () => (environmentId ? fetchAgentUpdates(environmentId) : null),
    enabled: environmentId !== null,
    staleTime: 5 * 60_000,
    retry: false,
  });

/** "now" restarts at once; "after-agents" waits for the working agents (30 min at most). */
export type SelfUpdateWhen = "now" | "after-agents";

export function requestSelfUpdate(
  environmentId: EnvironmentId,
  when: SelfUpdateWhen = "now",
): Promise<SelfUpdateStatus> {
  return environmentFetchJson<SelfUpdateStatus>({
    environmentId,
    pathname: "/api/self-update/start",
    method: "POST",
    body: when === "after-agents" ? { confirm: "update", when } : { confirm: "update" },
  });
}

/** Call off the update that waits for the agents. */
export function cancelWaitingSelfUpdate(environmentId: EnvironmentId): Promise<SelfUpdateStatus> {
  return environmentFetchJson<SelfUpdateStatus>({
    environmentId,
    pathname: "/api/self-update/cancel",
    method: "POST",
    body: { confirm: "cancel" },
  });
}

/** How many agents an update would interrupt; 0 for a computer that can't tell. */
export function workingAgentsOf(status: SelfUpdateStatus | null | undefined): number {
  const count = status?.workingAgents;
  return typeof count === "number" && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

export const selfUpdateQueryKey = (environmentId: EnvironmentId | null) =>
  ["self-update", environmentId] as const;

const IDLE_REFETCH_MS = 30 * 60_000;
const UPDATING_REFETCH_MS = 2_000;
/** Waiting for the agents: notice when the update starts and how many still work. */
const WAITING_REFETCH_MS = 10_000;

export function selfUpdateQueryOptions(environmentId: EnvironmentId | null) {
  return queryOptions({
    queryKey: selfUpdateQueryKey(environmentId),
    queryFn: () => (environmentId ? fetchSelfUpdateStatus(environmentId) : null),
    enabled: environmentId !== null,
    staleTime: 60_000,
    // While it updates the daemon restarts: requests fail for a moment and the
    // last answer ("updating") keeps the fast polling going until it is back.
    refetchInterval: (query) =>
      query.state.data?.state === "updating"
        ? UPDATING_REFETCH_MS
        : query.state.data?.waiting
          ? WAITING_REFETCH_MS
          : IDLE_REFETCH_MS,
    refetchOnWindowFocus: true,
    retry: false,
  });
}

/** When this bundle started in this tab. */
export const PAGE_LOADED_AT = Date.now();

/** A finished run is news for a day, not forever. */
const RESULT_FRESH_MS = 24 * 60 * 60_000;

export type SelfUpdateView =
  | {
      readonly kind: "available";
      readonly version: string;
      readonly canUpdate: boolean;
      /** Agents at work: the update lets them finish first. */
      readonly agents: number;
      readonly key: string;
    }
  | {
      /** "Update when they finish": the update starts once the agents are done. */
      readonly kind: "waiting";
      readonly version: string;
      readonly agents: number;
      readonly deadlineAt: string;
      readonly canUpdate: boolean;
      readonly key: string;
    }
  | { readonly kind: "updating"; readonly version: string | null; readonly step: string }
  | {
      readonly kind: "done";
      readonly version: string;
      readonly needsReload: boolean;
      readonly key: string;
    }
  | {
      readonly kind: "failed";
      readonly message: string;
      readonly canRetry: boolean;
      readonly version: string | null;
      readonly key: string;
    }
  | {
      readonly kind: "protocol_incompatible";
      readonly protocol: string;
      readonly message: string;
      readonly canUpdate: boolean;
      readonly key: string;
    };

function isFresh(finishedAt: string | null, now: number): boolean {
  const at = finishedAt ? Date.parse(finishedAt) : Number.NaN;
  return Number.isFinite(at) && now - at < RESULT_FRESH_MS;
}

/**
 * What the app shows about updates of this computer's Uno Work, or null.
 * `key` identifies the notice for "dismissed" bookkeeping.
 */
export function resolveSelfUpdateView(input: {
  readonly status: SelfUpdateStatus | null | undefined;
  readonly clientVersion: string;
  readonly now: number;
  /** When this page was loaded: a page loaded after the update is already the new one. */
  readonly pageLoadedAt: number;
  /** Thin compute hand protocol (e.g. "hand_protocol_v1"). */
  readonly handProtocol?: string | null | undefined;
  /** Uno Work 2.0 cloud-bot mode decouples client version from server releases. */
  readonly cloudBotMode?: boolean | undefined;
  /** The quiet pill in the 2.0 sidebar offers it there too (22.12: nobody saw updates in 2.0). */
  readonly offerInCloudBotMode?: boolean | undefined;
}): SelfUpdateView | null {
  const normalizedProtocol = normalizeHandProtocol(input.handProtocol);
  if (normalizedProtocol !== null) {
    const compat = evaluateHandProtocolCompatibility({
      handProtocol: normalizedProtocol,
      serverVersion: input.status?.currentVersion ?? null,
      clientVersion: input.clientVersion,
      cloudBotMode: input.cloudBotMode,
    });
    if (!compat.compatible) {
      return {
        kind: "protocol_incompatible",
        protocol: normalizedProtocol,
        message:
          compat.warning ??
          `The computer uses an incompatible connection (${normalizedProtocol}). Update its Uno connector.`,
        canUpdate: Boolean(input.status?.canUpdate),
        key: `protocol:${normalizedProtocol}`,
      };
    }
  }

  const status = input.status;
  if (!status?.supported) return null;
  if (status.state === "updating") {
    return {
      kind: "updating",
      version: status.toVersion ?? status.latestVersion,
      step: status.step ?? "Updating",
    };
  }
  if (
    status.state === "failed" &&
    (status.finishedAt === null || isFresh(status.finishedAt, input.now))
  ) {
    return {
      kind: "failed",
      message: status.error ?? "The update didn't finish.",
      canRetry: status.available && status.canUpdate,
      version: status.latestVersion,
      key: `failed:${status.finishedAt ?? status.startedAt ?? "now"}`,
    };
  }
  if (status.available && status.latestVersion && status.waiting) {
    return {
      kind: "waiting",
      version: status.latestVersion,
      agents: workingAgentsOf(status),
      deadlineAt: status.waiting.deadlineAt,
      canUpdate: status.canUpdate,
      key: `waiting:${status.waiting.requestedAt}`,
    };
  }
  if (status.available && status.latestVersion) {
    // Uno Work 2.0: thin hands (`hand_protocol_v1`) and cloud-bot mode do NOT
    // nag to bump the VPS daemon on every client release.
    if (
      shouldSuppressVersionMismatchBanner({
        handProtocol: normalizedProtocol,
        cloudBotMode: input.cloudBotMode && !input.offerInCloudBotMode,
      })
    ) {
      return null;
    }
    return {
      kind: "available",
      version: status.latestVersion,
      canUpdate: status.canUpdate,
      agents: workingAgentsOf(status),
      key: `available:${status.latestVersion}`,
    };
  }
  if (status.state === "done" && status.toVersion && isFresh(status.finishedAt, input.now)) {
    return {
      kind: "done",
      version: status.toVersion,
      // The page was loaded from the previous version, before the update
      // finished: it needs the new one. A page loaded after it has whatever
      // this interface serves — asking to reload again would never end.
      needsReload:
        input.clientVersion !== status.currentVersion &&
        input.pageLoadedAt < Date.parse(status.finishedAt ?? ""),
      key: `done:${status.finishedAt}`,
    };
  }
  return null;
}

export const SELF_UPDATE_COPY = {
  availableTitle: "A new version of Uno Work is ready",
  availableBody: (version: string) =>
    `Version ${version}. Updating takes about two minutes; your chats and files stay as they are.`,
  pillHint: (version: string, agents: number) =>
    agents > 0
      ? `Uno Work ${version}. Starts when the agents finish; this page comes back as it is.`
      : `Uno Work ${version}. About two minutes; this page comes back as it is.`,
  notOwner: "The owner of the computer can update it from Uno Work.",
  update: "Update",
  later: "Later",
  confirmSafety:
    "If the new version doesn't start, the computer goes back to the current one by itself.",
  confirm: "Update now",
  agentsWorking: (agents: number) =>
    agents === 1 ? "1 agent is working right now." : `${agents} agents are working right now.`,
  confirmBodyAgents:
    "Update after they finish, or update now and they'll continue on their own after the restart.",
  updateWhenDone: (agents: number) =>
    agents === 1 ? "Update when it finishes" : "Update when they finish",
  waitingTitle: (version: string) => `Uno Work updates to ${version} when the agents finish`,
  waitingBody: (agents: number, deadline: string | null) =>
    agents === 0
      ? "The agents are done. The update starts in a moment."
      : `${agents === 1 ? "1 agent is" : `${agents} agents are`} still working. The update starts when they're done, ${deadline ? `by ${deadline} at the latest` : "within half an hour"}.`,
  cancelWaiting: "Don't update",
  updatingTitle: (version: string | null) =>
    version ? `Updating Uno Work to ${version}…` : "Updating Uno Work…",
  updatingBody: (step: string) =>
    `${step}. About two minutes — this page comes back by itself. Your chats and files are safe.`,
  doneTitle: (version: string) => `Uno Work is updated to ${version}`,
  doneReload: "Reload this page to see the new version.",
  doneReloadHeld:
    "There's something here you haven't sent yet: a recording, a dictation or a file. A reload would lose it, so reload when you're ready.",
  reload: "Reload",
  failedTitle: "Uno Work wasn't updated",
  tryAgain: "Try again",
} as const;

/** "14:35" in the person's own clock. */
export function formatClock(iso: string): string | null {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? null
    : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

const DISMISSED_STORAGE_KEY = "uno:self-update-dismissed:v1";

function readDismissed(): ReadonlyArray<string> {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_STORAGE_KEY) ?? "[]");
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

export function isSelfUpdateNoticeDismissed(
  environmentId: EnvironmentId | null,
  key: string,
): boolean {
  return readDismissed().includes(`${environmentId}:${key}`);
}

export function dismissSelfUpdateNotice(environmentId: EnvironmentId | null, key: string): void {
  try {
    const next = readDismissed().filter((item) => item !== `${environmentId}:${key}`);
    next.push(`${environmentId}:${key}`);
    window.localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(next.slice(-20)));
  } catch {
    // Best-effort UI state.
  }
}
