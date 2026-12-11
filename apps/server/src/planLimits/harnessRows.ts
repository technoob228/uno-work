/**
 * The "AI plan limits" rows for harnesses other than Claude Code and Codex:
 * which harnesses count as signed in on this computer, and their last
 * limits — each read through its driver's {@link HarnessLimitsReader} at most
 * every {@link PLAN_LIMITS_MAX_AGE_MS}, one read at a time per harness.
 *
 * Signed in: enabled, installed, and the harness's own status check says
 * "authenticated" (sign-in files, keys — no network). A custom harness has
 * no sign-in Uno Work can see: enabled and installed is enough.
 *
 * Numbers live in memory only (a restarted daemon reads again on the first
 * look); a failed read keeps the last numbers, marked stale.
 *
 * @module planLimits/harnessRows
 */
import {
  CUSTOM_HARNESS_DRIVER_KIND,
  type PlanLimitsHarness,
  type PlanLimitsProblem,
  type PlanLimitsUnavailableReason,
  type PlanLimitsWindow,
  type ServerProvider,
} from "@t3tools/contracts";

import type { HarnessLimitsRead, HarnessLimitsReader } from "./harnessLimits.ts";
import { PLAN_LIMITS_MAX_AGE_MS } from "./planLimitsReader.ts";
import { sortPlanWindows } from "./planLimitsParse.ts";

/** Read by planLimitsReader.ts (Claude, ChatGPT) or shown elsewhere (Uno AI: "AI spend"). */
const NOT_A_HARNESS_ROW = new Set(["claudeAgent", "codex", "uno"]);

/** Without a reader: the harness runs on the provider you pick (OpenCode). */
const NO_READER: PlanLimitsUnavailableReason = "unsupported";

export interface HarnessCandidate {
  readonly snapshot: ServerProvider;
  readonly readLimits?: HarnessLimitsReader;
}

/** Is this harness signed in here, for a row of its own? */
export function listsHarnessLimits(snapshot: ServerProvider): boolean {
  if (NOT_A_HARNESS_ROW.has(snapshot.driver)) return false;
  if (!snapshot.enabled || !snapshot.installed) return false;
  if (snapshot.availability === "unavailable") return false;
  if (snapshot.driver === CUSTOM_HARNESS_DRIVER_KIND) return true;
  return snapshot.auth.status === "authenticated";
}

interface RowState {
  readonly reader: HarnessLimitsReader | undefined;
  readonly at: number;
  readonly windows: ReadonlyArray<PlanLimitsWindow>;
  readonly checkedAt?: string;
  readonly plan?: string;
  readonly account?: string;
  readonly stale?: boolean;
  readonly problem?: PlanLimitsProblem;
  readonly unavailable?: PlanLimitsUnavailableReason;
}

function nextState(
  previous: RowState | undefined,
  reader: HarnessLimitsReader | undefined,
  read: HarnessLimitsRead,
  at: number,
): RowState {
  if (read.ok) {
    return {
      reader,
      at,
      windows: sortPlanWindows(read.windows),
      checkedAt: new Date(at).toISOString(),
      ...(read.plan ? { plan: read.plan } : {}),
      ...(read.account ? { account: read.account } : {}),
    };
  }
  if ("unavailable" in read) return { reader, at, windows: [], unavailable: read.unavailable };
  const known = previous && previous.windows.length > 0 && previous.unavailable === undefined;
  return {
    reader,
    at,
    windows: known ? previous.windows : [],
    ...(known && previous.checkedAt ? { checkedAt: previous.checkedAt } : {}),
    ...(previous?.plan ? { plan: previous.plan } : {}),
    ...(previous?.account ? { account: previous.account } : {}),
    ...(known ? { stale: true } : {}),
    problem: read.problem,
  };
}

function rowOf(snapshot: ServerProvider, state: RowState | undefined): PlanLimitsHarness {
  const account = state?.account ?? snapshot.auth.email;
  const name = snapshot.displayName?.trim() || snapshot.instanceId;
  return {
    instanceId: snapshot.instanceId,
    driver: snapshot.driver,
    name,
    ...(snapshot.iconText ? { iconText: snapshot.iconText } : {}),
    ...(state?.plan ? { plan: state.plan } : {}),
    ...(account ? { account } : {}),
    windows: state ? [...state.windows] : [],
    ...(state?.checkedAt ? { checkedAt: state.checkedAt } : {}),
    ...(state?.stale ? { stale: true } : {}),
    ...(state?.problem ? { problem: state.problem } : {}),
    ...(state?.unavailable ? { unavailable: state.unavailable } : {}),
  };
}

export function openHarnessLimits(deps: { readonly now?: () => number } = {}) {
  const now = deps.now ?? Date.now;
  const states = new Map<string, RowState>();
  const running = new Map<string, Promise<RowState>>();

  const readOne = (candidate: HarnessCandidate, maxAgeMs: number): Promise<RowState> => {
    const id = candidate.snapshot.instanceId;
    const reader = candidate.readLimits;
    const previous = states.get(id);
    // A recreated instance (its settings changed) has a new reader: read again.
    if (previous && previous.reader === reader && now() - previous.at < maxAgeMs) {
      return Promise.resolve(previous);
    }
    const inFlight = running.get(id);
    if (inFlight) return inFlight;
    const promise = (async () => {
      const read: HarnessLimitsRead = reader
        ? await reader().catch((): HarnessLimitsRead => ({ ok: false, problem: "unexpected" }))
        : { ok: false, unavailable: NO_READER };
      const state = nextState(states.get(id), reader, read, now());
      states.set(id, state);
      return state;
    })().finally(() => running.delete(id));
    running.set(id, promise);
    return promise;
  };

  /**
   * One row per signed-in harness. `signInsOnly`: no reads, the last known
   * numbers. Never rejects.
   */
  const read = async (
    candidates: ReadonlyArray<HarnessCandidate>,
    options: { readonly signInsOnly?: boolean; readonly maxAgeMs?: number } = {},
  ): Promise<PlanLimitsHarness[]> => {
    const listed = candidates.filter((candidate) => listsHarnessLimits(candidate.snapshot));
    const maxAge = Math.min(options.maxAgeMs ?? PLAN_LIMITS_MAX_AGE_MS, PLAN_LIMITS_MAX_AGE_MS);
    const rows = await Promise.all(
      listed.map(async (candidate) => {
        const state = options.signInsOnly
          ? states.get(candidate.snapshot.instanceId)
          : await readOne(candidate, maxAge).catch(() => undefined);
        return rowOf(candidate.snapshot, state);
      }),
    );
    return rows.toSorted((a, b) => a.name.localeCompare(b.name));
  };

  return { read };
}

export type HarnessLimits = ReturnType<typeof openHarnessLimits>;
