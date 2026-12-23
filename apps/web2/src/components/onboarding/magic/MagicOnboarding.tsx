/**
 * Work 2.0 onboarding — the container. Owns the hooks (account, bots,
 * computers, keys) and wires them into `MagicOnboardingView`.
 *
 * Flow: hello → 3–5 questions built from what was found (while the reading
 * runs) → "here's what I'm bringing over" → press the summon key → press ⌃1 →
 * the main bot, which already knows the person and offers the first thing.
 *
 * @module components/onboarding/magic/MagicOnboarding
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isElectron } from "../../../env";
import { usePrimaryEnvironmentId } from "../../../environments/primary";
import { useUpdateSettings } from "../../../hooks/useSettings";
import {
  connectGithubAccount,
  type ConnectorProvider,
  openAuthWindow,
  startConnector,
} from "../../../lib/setupApi";
import { useVisibleComputers } from "../../../uno2/baseHosts";
import { setupComputers } from "../../../uno2/onboarding/newBotComputers";
import { useOwnComputersGrant } from "../../uno2/OwnComputersChoice";
import type { AiFamily } from "../../../uno2/onboarding/magic/interview";
import { useAccountAiSetup } from "../../../uno2/useAiSetup";
import { useWorkConnectorSignInWatch } from "../../../uno2/useConnectorSignInWatch";
import { SUMMON_STATE_QUERY_KEY, useSummonShortcuts } from "../../../uno2/useSummonShortcuts";
import { uno2QueryKeys, useFluidBots, useWorkConnectors } from "../../../uno2/useUno2Data";
import { AUTOMATIONS_KEY } from "../../automations/useAutomations";
import { accountReachable, balanceQuery } from "../../myuno/myUnoQueries";
import { toastManager } from "../../ui/toast";
import { AddAISourceDialog, type ConnectChoice } from "../../uno2/AddAISourceDialog";
import { formatSummonShortcutLabel } from "../../uno2/summonBar.logic";
import { createLegacyAutomationDisabler } from "../v2/HandoverScreen";
import { botKeyLabel, type LessonBot, MagicOnboardingView } from "./MagicOnboardingView";
import { useMagicOnboarding } from "./useMagicOnboarding";

/** `right-option` → the KeyboardEvent.code it fires in our own window. */
const LONE_KEY_CODES: Readonly<Record<string, string>> = {
  "right-option": "AltRight",
  "left-option": "AltLeft",
  "right-cmd": "MetaRight",
  "left-cmd": "MetaLeft",
  "right-ctrl": "ControlRight",
  "left-ctrl": "ControlLeft",
  "right-shift": "ShiftRight",
  "left-shift": "ShiftLeft",
};

export function MagicOnboarding(props: { readonly rerun?: boolean }) {
  const rerun = props.rerun === true;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { updateSettings } = useUpdateSettings();
  const computers = useVisibleComputers();
  const { data: existingBots, isLoading: botsLoading, isSuccess: botsKnown } = useFluidBots();
  const aiAccount = useAccountAiSetup();
  const { connectors } = useWorkConnectors();
  const { watch: watchSignIn, stop: stopWatching } = useWorkConnectorSignInWatch();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const reachable = accountReachable();
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const summon = useSummonShortcuts();

  const connectedFamilies = useMemo(() => {
    const set = new Set<AiFamily>();
    for (const plan of aiAccount.yourAi.plans) {
      if (plan.state !== "ready") continue;
      if (plan.family === "claude" || plan.family === "chatgpt" || plan.family === "gemini") {
        set.add(plan.family);
      }
    }
    return set as ReadonlySet<AiFamily>;
  }, [aiAccount.yourAi.plans]);

  const connectedAiSources = useMemo(() => {
    const out = ["uno-ai"];
    for (const plan of aiAccount.yourAi.plans) {
      if (plan.state !== "ready") continue;
      const id = plan.sourceId ?? plan.key;
      if (id && !out.includes(id)) out.push(id);
    }
    return out;
  }, [aiAccount.yourAi.plans]);

  const connectedProviders = useMemo(
    () => new Set(connectors.filter((c) => c.connected).map((c) => c.provider)) as ReadonlySet<string>,
    [connectors],
  );

  const toggleShortcut = summon.state?.shortcuts.enabled ? summon.state.shortcuts.toggleShortcut.trim() : "";
  const showSummonLesson = isElectron && summon.available && toggleShortcut.length > 0;

  const disableLegacyAutomation = useMemo(() => createLegacyAutomationDisabler(), []);
  const completeSettings = useCallback(async () => {
    if (!rerun) await updateSettings({ onboardingCompleted: true, machineOnboarded: true });
  }, [rerun, updateSettings]);

  const ownGrant = useOwnComputersGrant();
  const flow = useMagicOnboarding({
    newBotComputers: setupComputers(computers, ownGrant.computers, ownGrant.off),
    computers,
    existingBots: existingBots ?? [],
    existingBotsKnown: botsKnown,
    primaryEnvironmentId,
    connectedFamilies,
    connectedAiSources,
    connectedProviders,
    personName: balance?.name ?? null,
    includeCliHistory: isElectron,
    showSummonLesson,
    applyDeps: { disableLegacyAutomation, completeOnboardingSettings: completeSettings },
  });

  // ── AI plan sign-in from the interview ────────────────────────────────────
  const [aiDialog, setAiDialog] = useState<ConnectChoice | null>(null);
  const onAnswer = useCallback(
    (id: Parameters<typeof flow.answer>[0], optionId: string, text?: string) => {
      flow.answer(id, optionId, text);
      if (id === "ai" && optionId.startsWith("plan:")) {
        const family = optionId.slice("plan:".length) as ConnectChoice;
        setAiDialog(family);
      }
    },
    [flow],
  );

  // ── Connectors from the summary ───────────────────────────────────────────
  const onConnect = useCallback(
    async (provider: ConnectorProvider) => {
      if (!primaryEnvironmentId) {
        toastManager.add({ type: "info", title: "Connect it later in Settings → Connections" });
        return;
      }
      watchSignIn(provider);
      try {
        const { authorizeUrl } =
          provider === "github"
            ? await connectGithubAccount({ environmentId: primaryEnvironmentId })
            : await startConnector({ environmentId: primaryEnvironmentId, provider });
        void openAuthWindow(authorizeUrl, "uno-connector");
      } catch (error) {
        stopWatching(provider);
        toastManager.add({
          type: "error",
          title: "Couldn’t open sign-in",
          description: error instanceof Error ? error.message : String(error),
        });
      }
    },
    [primaryEnvironmentId, stopWatching, watchSignIn],
  );

  // ── Lesson 1: the summon key ──────────────────────────────────────────────
  const [summonShown, setSummonShown] = useState(false);
  useEffect(() => {
    if (flow.step !== "key_summon") return;
    const bridge = typeof window !== "undefined" ? window.desktopBridge?.summon : undefined;
    const unsubs: (() => void)[] = [];
    if (bridge && typeof bridge.onQuickBarShown === "function") {
      unsubs.push(
        bridge.onQuickBarShown((e) => {
          if (e.reason === "hotkey" && (e.shortcut === undefined || e.shortcut === "toggle")) {
            setSummonShown(true);
          }
        }),
      );
    }
    const code = LONE_KEY_CODES[toggleShortcut.toLowerCase()];
    const onKey = (e: KeyboardEvent) => {
      if (code && e.code === code) setSummonShown(true);
    };
    window.addEventListener("keydown", onKey);
    unsubs.push(() => window.removeEventListener("keydown", onKey));
    return () => {
      for (const u of unsubs) u();
    };
  }, [flow.step, toggleShortcut]);

  useEffect(() => {
    if (!summonShown || flow.step !== "key_summon") return;
    const t = window.setTimeout(() => flow.summonLearned(), 1_800);
    return () => window.clearTimeout(t);
  }, [flow, summonShown]);

  const needsKeyPermission =
    summon.state?.nativeHotkeyStatus === "no-permission" ||
    Boolean(
      summon.state?.registrations.some(
        (r) => r.target.kind === "toggle" && r.issue === "needs-permission",
      ),
    );

  const openKeyPermission = useCallback(() => {
    const bridge = window.desktopBridge?.summon;
    if (bridge && typeof bridge.openPermissionSettings === "function") {
      void bridge.openPermissionSettings("input-monitoring");
    }
    void queryClient.invalidateQueries({ queryKey: SUMMON_STATE_QUERY_KEY });
  }, [queryClient]);

  // ── Lesson 2: ⌃1…⌃9 ─────────────────────────────────────────────────────────
  const lessonBots = useMemo<readonly LessonBot[]>(() => {
    // Until the bots exist, only the main bot (⌃1) is shown: the rest may change.
    const main = flow.plan?.bots.find((b) => b.is_main);
    const source =
      flow.applied?.bots ?? (main ? [{ id: `pending:${main.bot_key}`, name: main.name }] : []);
    return source.slice(0, 9).map((b, i) => ({ ...b, keyLabel: botKeyLabel(i) }));
  }, [flow.applied, flow.plan]);

  const [litIndex, setLitIndex] = useState<number | null>(null);
  const finishedRef = useRef(false);

  const finish = useCallback(
    (botId: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
      void queryClient.invalidateQueries({ queryKey: AUTOMATIONS_KEY });
      void navigate({ to: "/bots/$botId", params: { botId }, replace: true });
    },
    [navigate, queryClient],
  );

  const pickBotIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= lessonBots.length) return;
      setLitIndex(index);
    },
    [lessonBots.length],
  );

  // Navigate once the pressed bot exists (apply may still be finishing).
  useEffect(() => {
    if (litIndex === null || !flow.applied) return;
    const target = flow.applied.bots[litIndex] ?? flow.applied.bots[0];
    if (!target) return;
    const t = window.setTimeout(() => finish(target.id), 650);
    return () => window.clearTimeout(t);
  }, [finish, flow.applied, litIndex]);

  useEffect(() => {
    if (flow.step !== "key_bots") return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.metaKey || e.altKey) return;
      const n = Number.parseInt(e.key, 10) || Number.parseInt(e.code.replace(/^Digit/, ""), 10);
      if (!Number.isFinite(n) || n < 1 || n > 9) return;
      e.preventDefault();
      pickBotIndex(n - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [flow.step, pickBotIndex]);

  const onSkip = useCallback(async () => {
    await completeSettings();
    void navigate({ to: "/", replace: true });
  }, [completeSettings, navigate]);

  const onStartKey = flow.start;
  useEffect(() => {
    if (flow.step !== "hello") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || botsLoading) return;
      // Enter on another focused button (Skip) does that button's job only.
      const target = e.target as HTMLElement | null;
      if (target?.closest("button") && target.closest("button")?.dataset.testid !== "magic-start") return;
      onStartKey();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [botsLoading, flow.step, onStartKey]);

  return (
    <>
      <MagicOnboardingView
        step={flow.step}
        rerun={rerun}
        feed={flow.feed}
        progress={flow.progress}
        question={flow.next.kind === "ask" ? flow.next.question : null}
        pickDeals={flow.pickList}
        facts={flow.facts}
        rows={flow.rows}
        enabledRows={flow.enabledRows}
        summaryReady={flow.summaryReady}
        ownComputers={ownGrant}
        summon={{
          keyLabel: formatSummonShortcutLabel(toggleShortcut || "right-option"),
          needsPermission: needsKeyPermission,
          shown: summonShown,
        }}
        bots={lessonBots}
        litBotId={litIndex !== null ? (lessonBots[litIndex]?.id ?? null) : null}
        applying={flow.applying}
        applyError={flow.applyError}
        startReady={!botsLoading}
        onStart={flow.start}
        onSkip={() => void onSkip()}
        onSkipQuestions={flow.skipQuestions}
        onAnswer={onAnswer}
        onToggleDeal={flow.toggleDeal}
        onDonePicking={flow.finishPicking}
        onToggleRow={flow.toggleRow}
        onConnect={(p) => void onConnect(p)}
        onKeepNothing={flow.keepNothing}
        onConfirm={flow.confirm}
        onSummonLater={flow.summonLearned}
        onOpenKeyPermission={openKeyPermission}
        onPickBot={(id) => pickBotIndex(lessonBots.findIndex((b) => b.id === id))}
        onRetryApply={() => void flow.retryApply()}
      />
      <AddAISourceDialog
        open={aiDialog !== null}
        initialChoice={aiDialog ?? "claude"}
        onOpenChange={(open) => {
          if (!open) {
            setAiDialog(null);
            aiAccount.yourAi.refetch();
          }
        }}
      />
    </>
  );
}
