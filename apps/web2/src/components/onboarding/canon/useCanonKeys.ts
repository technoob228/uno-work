/**
 * Listens to the keys the last screens of the setup teach and says what comes
 * next: a bot's key lights it up; Uno's key opens the chat with Uno listening.
 * Nothing to teach (a phone, a browser without free keys): the chat opens
 * right away.
 *
 * @module components/onboarding/canon/useCanonKeys
 */
import type { DesktopWorkDictationCommand } from "@t3tools/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { isElectron } from "../../../env";
import { isMacPlatform } from "../../../lib/utils";
import { keyBots, LIT_MS, summonKey } from "../../../uno2/onboarding/canon/canonKeys";
import { buildSidebarBotsSummary } from "../../../uno2/sidebar2.logic";
import type { BotProfile } from "../../../uno2/types";
import { SUMMON_STATE_QUERY_KEY, useSummonShortcuts } from "../../../uno2/useSummonShortcuts";
import {
  botJumpBadgeLabel,
  publishWorkDictation,
  resolveWorkBotHotkey,
  workKeyLessonStore,
} from "../../../uno2/workHotkeys";
import { selectBotOrder, useWorkspaceUiStore } from "../../../uno2/workspaceUiStore";
import { botShortcutLabel } from "../../uno2/BotShortcutHint";
import { formatSummonShortcutLabel } from "../../uno2/summonBar.logic";
import type { CanonKeysStepProps } from "./CanonKeysStep";

export interface CanonKeysLesson {
  readonly step: CanonKeysStepProps;
  readonly button: { readonly label: string; readonly onPress: () => void };
}

export function useCanonKeys(input: {
  /** The bot the setup ends in; null until the bots are in. */
  readonly landingBotId: string | null;
  readonly phone: boolean;
  readonly bots: readonly BotProfile[] | undefined;
  /** The bots there were before this setup. */
  readonly before: ReadonlySet<string>;
  readonly onOpen: (botId: string) => void;
}): CanonKeysLesson | null {
  const { landingBotId, phone, bots, before } = input;
  const queryClient = useQueryClient();
  const summon = useSummonShortcuts();
  const savedOrder = useWorkspaceUiStore(selectBotOrder);
  const [stage, setStage] = useState<"bots" | "summon">("bots");
  const [litId, setLitId] = useState<string | null>(null);
  const [pressed, setPressed] = useState(false);

  const mac = typeof navigator !== "undefined" && isMacPlatform(navigator.platform);
  const active = landingBotId !== null && !phone;
  const ordered = useMemo(
    () =>
      buildSidebarBotsSummary({ bots: bots ?? [], tasksByBotId: {}, botOrder: savedOrder }).items.map(
        (item) => item.bot,
      ),
    [bots, savedOrder],
  );
  const shortcuts = summon.state?.shortcuts;
  const shown = useMemo(
    () =>
      keyBots({
        bots: ordered.map((bot) => ({ id: bot.id, name: bot.name, emoji: bot.emoji ?? null })),
        ownKey: (id) => botShortcutLabel(shortcuts, id, { orListenKey: false }),
        // In a browser Ctrl+1 belongs to its tabs everywhere but on a Mac.
        jumpKey: (index) => (isElectron || mac ? botJumpBadgeLabel(index, mac) : null),
        fresh: new Set(ordered.map((bot) => bot.id).filter((id) => !before.has(id))),
      }),
    [before, mac, ordered, shortcuts],
  );
  const call = summon.available ? summonKey(summon.state) : null;
  const more = call !== null;
  const at = !active ? null : stage === "bots" && shown.length > 0 ? "bots" : more ? "summon" : null;

  const openRef = useRef(input.onOpen);
  openRef.current = input.onOpen;
  const next = useCallback(
    (botId: string) => {
      if (more) setStage("summon");
      else openRef.current(botId);
    },
    [more],
  );
  const pick = useCallback((botId: string) => setLitId((lit) => lit ?? botId), []);
  useEffect(() => {
    if (litId === null || at !== "bots") return;
    const timer = window.setTimeout(() => next(litId), LIT_MS);
    return () => window.clearTimeout(timer);
  }, [at, litId, next]);

  /** The key was pressed for real: into the chat, which listens from here on. */
  const talkingTo = useRef<string | null>(null);
  const talk = useCallback(
    (command: DesktopWorkDictationCommand) => {
      if (command.action === "start" || command.action === "retarget") {
        talkingTo.current = command.botId ?? landingBotId;
        setPressed(true);
        if (talkingTo.current) openRef.current(talkingTo.current);
      }
      if (talkingTo.current) {
        publishWorkDictation({
          action: command.action,
          botId: talkingTo.current,
          ts: Date.now(),
        });
      }
    },
    [landingBotId],
  );

  const live = useRef({ shown, ordered });
  live.current = { shown, ordered };
  useEffect(() => {
    if (at === null) return;
    const bridge = window.desktopBridge?.summon;
    workKeyLessonStore.set((command) => {
      if (at === "summon" || command.botId === null) {
        talk(command);
        return;
      }
      // A bot's own key: the lesson only shows whose it is, nobody listens yet.
      if (live.current.shown.some((bot) => bot.id === command.botId)) pick(command.botId);
      if (command.action === "start" || command.action === "retarget") {
        void bridge?.setListening?.(false);
      }
    });
    const onKeyDown = (event: KeyboardEvent) => {
      const hotkey = resolveWorkBotHotkey(event);
      if (at !== "bots" || hotkey?.kind !== "jump") return;
      const bot = live.current.ordered[hotkey.index];
      if (!bot || !live.current.shown.some((one) => one.id === bot.id)) return;
      event.preventDefault();
      pick(bot.id);
    };
    window.addEventListener("keydown", onKeyDown, true);
    // Pressed while another app was in front: Uno came there.
    const offShown = bridge?.onQuickBarShown?.((event) => {
      if (event.reason === "hotkey" && (event.shortcut ?? "toggle") === "toggle") setPressed(true);
    });
    return () => {
      workKeyLessonStore.set(null);
      window.removeEventListener("keydown", onKeyDown, true);
      offShown?.();
    };
  }, [at, pick, talk]);

  // Nothing (more) to teach: straight to the chat.
  const landed = useRef(false);
  useEffect(() => {
    if (landingBotId === null || at !== null || landed.current) return;
    landed.current = true;
    openRef.current(landingBotId);
  }, [at, landingBotId]);

  if (at === null || landingBotId === null) return null;
  const landingName = ordered.find((bot) => bot.id === landingBotId)?.name ?? "the chat";
  const open = { label: `Open ${landingName}`, onPress: () => openRef.current(landingBotId) };
  if (at === "bots") {
    return {
      step: { kind: "bots", bots: shown, litId, more, onPick: pick },
      button: more ? { label: "Continue", onPress: () => next(landingBotId) } : open,
    };
  }
  return {
    step: {
      kind: "summon",
      keyLabel: formatSummonShortcutLabel(call?.shortcut ?? ""),
      pressed,
      needsPermission: call?.needsPermission === true,
      onAllow: () => {
        void window.desktopBridge?.summon?.openPermissionSettings("input-monitoring");
        void queryClient.invalidateQueries({ queryKey: SUMMON_STATE_QUERY_KEY });
      },
    },
    button: open,
  };
}
