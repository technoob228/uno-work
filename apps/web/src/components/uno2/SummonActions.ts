/**
 * Runs a queue of on-screen steps for the Quick Bar: confirms irreversible
 * ones first, stops on Esc, reports each step to the bar.
 *
 * @module components/uno2/SummonActions
 */
import type { DesktopComputerAction, DesktopSummonBridge } from "@t3tools/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";

import {
  describeComputerAction,
  requiresActionConfirmation,
  type JarvisExecutedStepSummary,
} from "./jarvisContract";
import type { ScreenPermissionBanner } from "./SummonChrome";
import type { DirectReplyState } from "./SummonReplyPane";

export interface SummonPendingAction {
  readonly action: DesktopComputerAction;
  readonly remainingSteps: readonly DesktopComputerAction[];
  readonly note: string;
}

export interface SummonActionOutcome {
  readonly ok: boolean;
  readonly pausedForConfirm: boolean;
  readonly permissionDenied: boolean;
  readonly cancelled: boolean;
  readonly executed: readonly JarvisExecutedStepSummary[];
}

export interface SummonActionUi {
  readonly abortRef: RefObject<boolean>;
  readonly setStatusError: Dispatch<SetStateAction<string | null>>;
  readonly setPendingAction: Dispatch<SetStateAction<SummonPendingAction | null>>;
  readonly setPermissionBanner: Dispatch<SetStateAction<ScreenPermissionBanner | null>>;
  readonly setRunningAction: Dispatch<SetStateAction<boolean>>;
  readonly setActionStatusLabel: Dispatch<SetStateAction<string | null>>;
  readonly setDirectReply: Dispatch<SetStateAction<DirectReplyState | null>>;
}

function outcome(
  executed: readonly JarvisExecutedStepSummary[],
  patch: Partial<Omit<SummonActionOutcome, "executed">> = {},
): SummonActionOutcome {
  return {
    ok: false,
    pausedForConfirm: false,
    permissionDenied: false,
    cancelled: false,
    executed,
    ...patch,
  };
}

export async function runSummonActionQueue(
  bridge: DesktopSummonBridge | undefined,
  steps: readonly DesktopComputerAction[],
  options:
    | {
        readonly skipFirstConfirm?: boolean;
        readonly note?: string;
        readonly telemetry?: { readonly baseAt: number; readonly stepDoneMs: number[] };
      }
    | undefined,
  ui: SummonActionUi,
): Promise<SummonActionOutcome> {
  if (!bridge?.executeComputerAction) {
    ui.setStatusError("On-screen actions need the desktop app.");
    return outcome([]);
  }
  ui.setPendingAction(null);
  ui.setStatusError(null);
  ui.setPermissionBanner(null);
  ui.abortRef.current = false;
  const executed: JarvisExecutedStepSummary[] = [];

  for (let i = 0; i < steps.length; i += 1) {
    if (ui.abortRef.current) {
      ui.setActionStatusLabel(null);
      return outcome(executed, { cancelled: true });
    }
    const step = steps[i]!;
    const stepDesc = describeComputerAction(step);
    if (!(i === 0 && options?.skipFirstConfirm) && requiresActionConfirmation(step)) {
      ui.setActionStatusLabel(null);
      ui.setPendingAction({
        action: step,
        remainingSteps: steps.slice(i + 1),
        note: options?.note ?? stepDesc,
      });
      return outcome(executed, { ok: true, pausedForConfirm: true });
    }
    ui.setRunningAction(true);
    ui.setActionStatusLabel(`${stepDesc}…`);
    try {
      const result = await bridge.executeComputerAction(step);
      if (result.ok) {
        executed.push({ summary: result.summary, ok: true });
        options?.telemetry?.stepDoneMs.push(Date.now() - options.telemetry.baseAt);
        ui.setDirectReply((prev) => ({
          ...prev,
          text: prev?.text || result.summary,
          model: prev?.model ?? "jarvis",
          actionSummary: result.summary,
        }));
        continue;
      }
      executed.push({
        summary: stepDesc,
        ok: false,
        error: result.message,
        ...(result.permission ? { permission: result.permission } : {}),
      });
      if (result.reason === "permission-denied" && result.permission) {
        ui.setPermissionBanner({ kind: result.permission, message: result.message });
        return outcome(executed, { permissionDenied: true });
      }
      if (result.reason === "cancelled") {
        ui.setDirectReply((prev) =>
          prev ? { ...prev, actionSummary: "Stopped." } : { text: "Stopped.", model: "jarvis" },
        );
        return outcome(executed, { cancelled: true });
      }
      ui.setStatusError(result.message);
      return outcome(executed);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      executed.push({ summary: stepDesc, ok: false, error: msg });
      ui.setStatusError(msg);
      return outcome(executed);
    } finally {
      ui.setRunningAction(false);
      ui.setActionStatusLabel(null);
    }
  }
  return outcome(executed, { ok: true });
}
