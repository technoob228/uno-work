/**
 * toolApprovalStore - Pending "Allow this?" requests from the uno-work MCP
 * server (an agent wants to show an app on the internet, publish a site…).
 *
 * Filled by BrowserBridgeListener from `toolApprovalRequest` bridge events and
 * drained on Allow/Deny or on a `toolApprovalSettled` event (which also covers
 * another window answering first, or the request timing out).
 */

import { useSyncExternalStore } from "react";
import type { BridgeToolApprovalRequestEvent, EnvironmentId } from "@t3tools/contracts";

export interface ActiveToolApproval {
  readonly event: BridgeToolApprovalRequestEvent;
  readonly environmentId: EnvironmentId;
  /** The server no longer holds this request (e.g. after a restart). */
  readonly expired?: boolean;
}

let approvals: readonly ActiveToolApproval[] = [];
const listeners = new Set<() => void>();

const emit = (): void => {
  for (const listener of listeners) {
    listener();
  }
};

export const addToolApproval = (entry: ActiveToolApproval): void => {
  const existingIndex = approvals.findIndex(
    (approval) => approval.event.requestId === entry.event.requestId,
  );
  if (existingIndex !== -1) {
    const existing = approvals[existingIndex]!;
    // Same live token: true duplicate. A restored approval after restart carries
    // a new responseToken and must replace the stale one so Allow works.
    if (
      existing.event.responseToken === entry.event.responseToken &&
      existing.environmentId === entry.environmentId &&
      existing.expired !== true
    ) {
      return;
    }
    const next = [...approvals];
    next[existingIndex] = { ...entry, expired: false };
    approvals = next;
    emit();
    return;
  }
  approvals = [...approvals, { ...entry, expired: false }];
  emit();
};

export const markToolApprovalExpired = (requestId: string): void => {
  let changed = false;
  const next = approvals.map((approval) => {
    if (approval.event.requestId !== requestId || approval.expired === true) {
      return approval;
    }
    changed = true;
    return { ...approval, expired: true };
  });
  if (!changed) return;
  approvals = next;
  emit();
};

export const markEnvironmentToolApprovalsExpired = (
  environmentId: EnvironmentId,
  keepRequestIds?: ReadonlySet<string>,
): void => {
  let changed = false;
  const next = approvals.map((approval) => {
    if (
      approval.environmentId !== environmentId ||
      approval.expired === true ||
      keepRequestIds?.has(approval.event.requestId)
    ) {
      return approval;
    }
    changed = true;
    return { ...approval, expired: true };
  });
  if (!changed) return;
  approvals = next;
  emit();
};

export const removeToolApproval = (requestId: string): void => {
  const next = approvals.filter((approval) => approval.event.requestId !== requestId);
  if (next.length === approvals.length) {
    return;
  }
  approvals = next;
  emit();
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const readSnapshot = (): readonly ActiveToolApproval[] => approvals;

export const useToolApprovals = (): readonly ActiveToolApproval[] =>
  useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
