/**
 * React Query hooks for Wave 2 Proactivity:
 * - `useProactiveSettings` / `useUpdateProactiveSettings`
 * - `useFocusMode` (calm «Фокус» header toggle with live remaining countdown)
 * - `useDeliverablesShelf` / `useMarkDeliverableReviewed` (Полка «Готовое»)
 * - `useWhileYouWereAway` (1-line Home summary with silent fallback)
 *
 * @module uno2/proactive/useProactive
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useAccountSharedBoard } from "../sharedBoardApi";
import { getSharedProactiveClient } from "./proactiveClient";
import {
  type AwaySummary,
  type DeliverablesFilter,
  focusPresetToRequest,
  type FocusModePreset,
  formatFocusRemaining,
  isFocusModeActive,
  PROACTIVE_AWAY_DISMISSED_KEY,
  PROACTIVE_LAST_VISIT_KEY,
  type ProactiveSettingsPatch,
} from "./proactiveContract";

export const proactiveQueryKeys = {
  settings: ["uno2", "proactive", "settings"] as const,
  away: (since: string) => ["uno2", "proactive", "away", since] as const,
  deliverables: (filter: DeliverablesFilter) =>
    [
      "uno2",
      "proactive",
      "deliverables",
      filter.kind ?? "all",
      filter.bot_id ?? "",
      filter.reviewed === undefined ? "any" : String(filter.reviewed),
      filter.project ?? "",
      filter.q ?? "",
    ] as const,
  deliverablesRoot: ["uno2", "proactive", "deliverables"] as const,
};

function readStorage(key: string): string | null {
  try {
    return typeof window !== "undefined" ? (window.localStorage?.getItem(key) ?? null) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.localStorage?.setItem(key, value);
  } catch {
    // ignore storage failures
  }
}

// ── Settings ─────────────────────────────────────────────────────────────────

export function useProactiveSettings(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  return useQuery({
    queryKey: proactiveQueryKeys.settings,
    queryFn: () => getSharedProactiveClient().getSettings(),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function useUpdateProactiveSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: ProactiveSettingsPatch) => getSharedProactiveClient().patchSettings(patch),
    onSuccess: (next) => {
      queryClient.setQueryData(proactiveQueryKeys.settings, next);
    },
  });
}

// ── Focus Mode («Фокус») ─────────────────────────────────────────────────────

export function useFocusMode(options: { readonly enabled?: boolean } = {}) {
  const queryClient = useQueryClient();
  const settingsQuery = useProactiveSettings(options);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const until = settingsQuery.data?.settings.focus_mode_until ?? null;
  const active = isFocusModeActive(until, nowMs);

  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [active]);

  const mutation = useMutation({
    mutationFn: (preset: FocusModePreset) =>
      getSharedProactiveClient().setFocusMode(focusPresetToRequest(preset)),
    onSuccess: (result) => {
      setNowMs(Date.now());
      queryClient.setQueryData(proactiveQueryKeys.settings, {
        settings: result.settings,
        runtime: { focus_mode: result.focus_mode },
        source: result.source,
      });
    },
  });

  const remainingLabel = useMemo(() => formatFocusRemaining(until, nowMs), [until, nowMs]);

  return {
    active,
    until,
    remainingLabel,
    isPending: mutation.isPending,
    setFocus: (preset: FocusModePreset) => mutation.mutateAsync(preset),
  };
}

// ── Deliverables Shelf (Полка «Готовое») ─────────────────────────────────────

export function useDeliverablesShelf(
  filter: DeliverablesFilter = {},
  options: { readonly enabled?: boolean } = {},
) {
  const enabled = options.enabled ?? true;
  return useQuery({
    queryKey: proactiveQueryKeys.deliverables(filter),
    queryFn: () => getSharedProactiveClient().listDeliverables(filter),
    enabled,
    staleTime: 15_000,
    retry: false,
  });
}

export function useMarkDeliverableReviewed() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { readonly id: string; readonly reviewed: boolean }) =>
      getSharedProactiveClient().markDeliverableReviewed(input.id, input.reviewed),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: proactiveQueryKeys.deliverablesRoot });
    },
  });
}

// ── While You Were Away («Пока тебя не было») ────────────────────────────────

/** Captures the previous visit timestamp on mount and records the new visit cleanly. */
function readAndBumpLastVisitIso(): string {
  const existing = readStorage(PROACTIVE_LAST_VISIT_KEY);
  const nowIso = new Date().toISOString();
  // Default window of 12h for the very first visit on a device so real recent work shows up.
  const since =
    existing && Number.isFinite(Date.parse(existing))
      ? existing
      : new Date(Date.now() - 12 * 60 * 60_000).toISOString();
  writeStorage(PROACTIVE_LAST_VISIT_KEY, nowIso);
  return since;
}

export function useWhileYouWereAway(options: { readonly enabled?: boolean } = {}) {
  const enabled = options.enabled ?? true;
  const [since] = useState<string>(() => (enabled ? readAndBumpLastVisitIso() : ""));
  const [dismissedKey, setDismissedKey] = useState<string | null>(() =>
    readStorage(PROACTIVE_AWAY_DISMISSED_KEY),
  );

  const awayQuery = useQuery({
    queryKey: proactiveQueryKeys.away(since),
    queryFn: () => getSharedProactiveClient().getAwaySummary(since),
    enabled: enabled && Boolean(since),
    staleTime: 60_000,
    retry: false,
  });

  // Fallback synthesis from live board + unreviewed deliverables when uno-proactive isn't deployed yet
  const needsFallback = enabled && awayQuery.isFetched && awayQuery.data === null;
  const { board } = useAccountSharedBoard({ enabled: needsFallback });
  const deliverables = useDeliverablesShelf(
    { reviewed: false, limit: 20 },
    { enabled: needsFallback },
  );

  const summary = useMemo<AwaySummary | null>(() => {
    if (!enabled) return null;
    if (awayQuery.data) return awayQuery.data;
    if (!needsFallback) return null;
    const sinceMs = Date.parse(since);
    const doneSince = board.tasks.filter(
      (t) =>
        t.status === "done" &&
        (!Number.isFinite(sinceMs) || (Date.parse(t.updated_at) || 0) >= sinceMs),
    ).length;
    const waitingReview = board.waiting_review_count;
    const newDeliverables = deliverables.data?.unreviewed_count ?? 0;
    const hasUpdates = doneSince > 0 || waitingReview > 0 || newDeliverables > 0;
    if (!hasUpdates) return null;
    return {
      since,
      generated_at: new Date().toISOString(),
      done_count: doneSince,
      waiting_review_count: waitingReview,
      running_count: board.active_count,
      new_deliverables_count: newDeliverables,
      has_updates: true,
      headline: "Пока тебя не было",
      highlights: [],
      source: "fallback",
    };
  }, [awayQuery.data, board, deliverables.data, enabled, needsFallback, since]);

  const summaryKey = summary
    ? `${summary.done_count}:${summary.waiting_review_count}:${summary.new_deliverables_count}`
    : null;

  const dismiss = useCallback(() => {
    if (!summaryKey) return;
    setDismissedKey(summaryKey);
    writeStorage(PROACTIVE_AWAY_DISMISSED_KEY, summaryKey);
  }, [summaryKey]);

  const visible = Boolean(summary && summary.has_updates && summaryKey !== dismissedKey);

  return {
    summary: visible ? summary : null,
    dismiss,
    isLoading: awayQuery.isLoading,
  };
}
