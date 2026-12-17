/**
 * Runs a queue of on-screen steps for the Quick Bar: confirms irreversible
 * ones first, stops on Esc, reports each step to the bar.
 *
 * @module components/uno2/SummonActions
 */
import type {
  DesktopComputerAction,
  DesktopFrontmostAppInfo,
  DesktopSummonBridge,
  DesktopSummonCaptureResult,
} from "@t3tools/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";

import {
  buildJarvisWorkspaceContext,
  describeComputerAction,
  requiresActionConfirmation,
  streamJarvisRequest,
  type JarvisContextTurn,
  type JarvisDirective,
  type JarvisExecutedStepSummary,
  type JarvisRichCard,
} from "./jarvisContract";
import type { BotInboxItem, BotProfile, BotTask } from "../../uno2/types";
import type { ScreenPermissionBanner } from "./SummonChrome";
import type { DirectReplyState } from "./SummonReplyPane";

const MAX_JARVIS_LOOP_ROUNDS = 10;
const MAX_JARVIS_LOOP_MS = 60_000;
const MAX_CONSECUTIVE_STEP_FAILURES = 2;

type ScreenCaptureSuccess = Extract<DesktopSummonCaptureResult, { ok: true }>;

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
        executed.push({
          summary: result.summary,
          ok: true,
          ...(result.output ? { output: result.output } : {}),
        });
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

/**
 * Combines all `action` / `plan` directives from a multi-hand turn into one
 * executable directive so local actions still run even when `@DELEGATE`,
 * `@OPEN_WORK`, or `@VISUAL` were emitted in the same turn.
 */
export function extractActionDirective(directives: readonly JarvisDirective[]): JarvisDirective {
  const steps: DesktopComputerAction[] = [];
  let planId = "plan-multi";
  let goal: string | undefined;
  let allDone = true;

  for (const dir of directives) {
    if (dir.kind === "action") {
      steps.push(dir.action);
    } else if (dir.kind === "plan") {
      steps.push(...dir.plan.steps);
      if (dir.plan.planId) planId = dir.plan.planId;
      if (!goal && dir.plan.goal) goal = dir.plan.goal;
      if (dir.plan.done === false) allDone = false;
    }
  }

  if (steps.length === 0) return { kind: "answer" };
  return {
    kind: "plan",
    plan: {
      planId,
      steps,
      ...(goal ? { goal } : {}),
      done: allDone,
    },
  };
}

export async function runJarvisActionLoop(params: {
  readonly initialDirective: JarvisDirective;
  readonly initialText: string;
  readonly initialModel: string;
  readonly spokenOrTyped: string;
  readonly originAt: number;
  readonly stepDoneMs: number[];
  readonly liveCards: JarvisRichCard[];
  readonly summonBridge: DesktopSummonBridge | undefined;
  readonly frontmostApp: DesktopFrontmostAppInfo | null;
  readonly setFrontmostApp: (info: DesktopFrontmostAppInfo) => void;
  readonly bots: readonly BotProfile[];
  readonly activeBot: BotProfile | null;
  readonly tasksByBotId: Readonly<Record<string, readonly BotTask[]>>;
  readonly needsYouItems: readonly BotInboxItem[];
  readonly orchestratorState?: string | null;
  readonly accessibilityGranted: boolean;
  readonly screenGranted: boolean;
  readonly mergedHistory: readonly JarvisContextTurn[];
  readonly onFollowUpDirective?: (directive: JarvisDirective) => void;
  readonly executeActionQueue: (
    steps: readonly DesktopComputerAction[],
    options?: {
      readonly skipFirstConfirm?: boolean;
      readonly note?: string;
      readonly telemetry?: { readonly baseAt: number; readonly stepDoneMs: number[] };
    },
  ) => Promise<SummonActionOutcome>;
  readonly abortRef: RefObject<boolean>;
  readonly setActionStatusLabel: Dispatch<SetStateAction<string | null>>;
  readonly setDirectReply: Dispatch<SetStateAction<DirectReplyState | null>>;
}): Promise<{
  readonly finalAssistantText: string;
  readonly allExecutedSteps: readonly JarvisExecutedStepSummary[];
  readonly loopRounds: number;
}> {
  const allExecutedSteps: JarvisExecutedStepSummary[] = [];
  let finalAssistantText = params.initialText;
  let currentDirective = params.initialDirective;
  let currentGoal =
    currentDirective.kind === "plan" && currentDirective.plan.goal
      ? currentDirective.plan.goal
      : params.spokenOrTyped;
  let currentRound = 1;
  let loopRounds = 1;
  let consecutiveFailures = 0;
  let latestFrontmost = params.frontmostApp;
  const loopStartedAt = Date.now();

  while (!params.abortRef.current && currentRound <= MAX_JARVIS_LOOP_ROUNDS) {
    const actionSteps: readonly DesktopComputerAction[] =
      currentDirective.kind === "plan"
        ? currentDirective.plan.steps
        : currentDirective.kind === "action"
          ? [currentDirective.action]
          : [];
    if (actionSteps.length === 0) break;

    const planMarkedDone =
      currentDirective.kind === "plan" ? currentDirective.plan.done !== false : true;
    const execOutcome = await params.executeActionQueue(actionSteps, {
      note: finalAssistantText,
      telemetry: { baseAt: params.originAt, stepDoneMs: params.stepDoneMs },
    });
    allExecutedSteps.push(...execOutcome.executed);

    if (
      execOutcome.pausedForConfirm ||
      execOutcome.cancelled ||
      execOutcome.permissionDenied
    ) {
      break;
    }
    if (execOutcome.ok) {
      consecutiveFailures = 0;
      if (planMarkedDone) break;
    } else {
      consecutiveFailures += 1;
      if (consecutiveFailures >= MAX_CONSECUTIVE_STEP_FAILURES) {
        const lastFail = allExecutedSteps.at(-1);
        const stuckNote = lastFail
          ? `Stopped after 2 failed attempts on "${lastFail.summary}"${lastFail.error ? ` (${lastFail.error})` : ""}.`
          : "Stopped after 2 failed attempts.";
        finalAssistantText = finalAssistantText
          ? `${finalAssistantText}\n${stuckNote}`
          : stuckNote;
        params.setDirectReply((prev) =>
          prev ? { ...prev, text: finalAssistantText, streaming: false } : prev,
        );
        break;
      }
    }
    if (
      currentRound >= MAX_JARVIS_LOOP_ROUNDS ||
      Date.now() - loopStartedAt >= MAX_JARVIS_LOOP_MS
    ) {
      const limitNote =
        "Stopped at the action loop limit — tell me if you want me to continue.";
      finalAssistantText = finalAssistantText
        ? `${finalAssistantText}\n${limitNote}`
        : limitNote;
      params.setDirectReply((prev) =>
        prev ? { ...prev, text: finalAssistantText, streaming: false } : prev,
      );
      break;
    }

    params.setActionStatusLabel("Checking active window…");
    await new Promise((resolve) => window.setTimeout(resolve, 260));
    const refreshedApp =
      (await params.summonBridge?.getFrontmostApp?.().catch(() => null)) ?? latestFrontmost;
    if (refreshedApp) {
      latestFrontmost = refreshedApp;
      params.setFrontmostApp(refreshedApp);
    }

    let observeScreen: ScreenCaptureSuccess | null = null;
    if (
      (!refreshedApp?.axTree || refreshedApp.axTree.length === 0) &&
      params.screenGranted &&
      params.summonBridge
    ) {
      const shot = await params.summonBridge.captureScreen("window").catch(() => null);
      if (shot?.ok) observeScreen = shot;
    }

    currentRound += 1;
    loopRounds = currentRound;
    const nextContext = buildJarvisWorkspaceContext({
      bots: params.bots,
      activeBot: params.activeBot,
      tasksByBotId: params.tasksByBotId,
      needsYouItems: params.needsYouItems,
      frontmostApp: refreshedApp,
      canControlMac: Boolean(params.summonBridge?.executeComputerAction),
      accessibilityGranted: params.accessibilityGranted,
      screenGranted: params.screenGranted,
      ...(params.orchestratorState ? { orchestratorState: params.orchestratorState } : {}),
      recentTurns: [
        ...params.mergedHistory,
        ...(params.spokenOrTyped ? [{ role: "user" as const, text: params.spokenOrTyped }] : []),
      ],
    });

    const followUp = await streamJarvisRequest(
      {
        ...(observeScreen
          ? {
              imageBase64: observeScreen.imageBase64,
              imageMimeType: observeScreen.mimeType,
              sourceTitle: observeScreen.sourceTitle,
            }
          : {}),
        context: nextContext,
        continuation: {
          goal: currentGoal || "Complete the user's request",
          round: currentRound,
          executedSteps: allExecutedSteps,
        },
      },
      {
        onDirective: (dir) => {
          params.onFollowUpDirective?.(dir);
        },
        onCard: (card) => {
          params.liveCards.push(card);
          params.setDirectReply((prev) => (prev ? { ...prev, cards: [...params.liveCards] } : prev));
        },
        onDelta: (delta) => {
          params.setDirectReply((prev) => ({
            text: (prev?.text ?? "") + delta,
            model: prev?.model ?? params.initialModel,
            ...(prev?.transcript ? { transcript: prev.transcript } : {}),
            ...(prev?.prompt ? { prompt: prev.prompt } : {}),
            ...(prev?.sttMs !== undefined ? { sttMs: prev.sttMs } : {}),
            ...(prev?.ttftMs !== undefined ? { ttftMs: prev.ttftMs } : {}),
            ...(prev?.cards ? { cards: prev.cards } : {}),
            ...(prev?.visuals ? { visuals: prev.visuals } : {}),
            ...(prev?.actionSummary ? { actionSummary: prev.actionSummary } : {}),
            streaming: true,
          }));
        },
      },
    );
    params.setActionStatusLabel(null);
    if (followUp.text) {
      finalAssistantText = finalAssistantText
        ? `${finalAssistantText}\n${followUp.text}`
        : followUp.text;
    }
    params.setDirectReply((prev) =>
      prev
        ? {
            ...prev,
            text: finalAssistantText,
            ...(params.liveCards.length > 0 ? { cards: [...params.liveCards] } : {}),
            streaming: false,
          }
        : prev,
    );
    currentDirective = extractActionDirective(followUp.directives);
    if (currentDirective.kind === "plan" && currentDirective.plan.goal) {
      currentGoal = currentDirective.plan.goal;
    }
    if (currentDirective.kind !== "action" && currentDirective.kind !== "plan") {
      break;
    }
  }
  params.setActionStatusLabel(null);

  return { finalAssistantText, allExecutedSteps, loopRounds };
}
