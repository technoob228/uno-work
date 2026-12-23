/**
 * Bot shortcuts while the Uno Work window is in front (mounted once in the
 * root): `⌃1…⌃9`, `⌥↑/⌥↓`, number badges on a held `⌃`, and the desktop's
 * "dictate in this bot's chat" commands for global bot hotkeys pressed here.
 *
 * @module components/uno2/WorkHotkeysBridge
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import { buildSidebarBotsSummary, resolveDefaultBotId } from "../../uno2/sidebar2.logic";
import { readLastBotId, useFluidBots } from "../../uno2/useUno2Data";
import {
  BOT_JUMP_BADGE_DELAY_MS,
  botIdFromPathname,
  botJumpBadgesStore,
  isBadgeModifierPress,
  publishWorkDictation,
  resolveWorkBotHotkey,
  resolveWorkBotTarget,
  shouldIgnoreWorkHotkeyTarget,
  workBotOrderStore,
  workKeyLessonStore,
} from "../../uno2/workHotkeys";
import { selectBotOrder, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";

export function WorkHotkeysBridge() {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { bots } = useFluidBots();
  const savedOrder = useWorkspaceUiStore(selectBotOrder);
  const sidebarOrder = useSyncExternalStore(
    workBotOrderStore.subscribe,
    workBotOrderStore.get,
    workBotOrderStore.get,
  );
  // The sidebar's own order when it is on screen; the saved order otherwise.
  const orderedBotIds = useMemo(
    () =>
      sidebarOrder.length > 0
        ? sidebarOrder
        : buildSidebarBotsSummary({ bots, tasksByBotId: {}, botOrder: savedOrder }).items.map(
            (item) => item.bot.id,
          ),
    [bots, savedOrder, sidebarOrder],
  );
  const live = useRef({ pathname, bots, orderedBotIds });
  live.current = { pathname, bots, orderedBotIds };

  const openBot = (botId: string) => {
    if (botIdFromPathname(live.current.pathname) === botId) return;
    void navigate({ to: "/bots/$botId", params: { botId } });
  };
  const openBotRef = useRef(openBot);
  openBotRef.current = openBot;

  // A bot's global hotkey pressed inside Work: open its chat, let the composer listen.
  useEffect(() => {
    const summon = window.desktopBridge?.summon;
    if (!summon?.onWorkDictation) return;
    return summon.onWorkDictation((command) => {
      const lesson = workKeyLessonStore.get();
      if (lesson) {
        lesson(command);
        return;
      }
      const { pathname: path, bots: list } = live.current;
      const botId =
        command.botId ?? botIdFromPathname(path) ?? resolveDefaultBotId(list, readLastBotId());
      if (!botId) return;
      if (
        command.action === "start" ||
        command.action === "retarget" ||
        command.action === "focus"
      ) {
        openBotRef.current(botId);
      }
      publishWorkDictation({ action: command.action, botId, ts: Date.now() });
    });
  }, []);

  useEffect(() => {
    let badgeTimer: ReturnType<typeof setTimeout> | null = null;
    const hideBadges = () => {
      if (badgeTimer !== null) clearTimeout(badgeTimer);
      badgeTimer = null;
      botJumpBadgesStore.set(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (workKeyLessonStore.get()) return;
      if (isBadgeModifierPress(event)) {
        if (!event.repeat && badgeTimer === null) {
          badgeTimer = setTimeout(() => botJumpBadgesStore.set(true), BOT_JUMP_BADGE_DELAY_MS);
        }
        return;
      }
      const hotkey = resolveWorkBotHotkey(event);
      if (!hotkey || event.defaultPrevented || shouldIgnoreWorkHotkeyTarget(event.target)) {
        if (!hotkey) hideBadges();
        return;
      }
      const { orderedBotIds: order, pathname: path } = live.current;
      const target = resolveWorkBotTarget(hotkey, order, botIdFromPathname(path));
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      openBotRef.current(target);
      if (hotkey.kind === "step") hideBadges();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Control") hideBadges();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", hideBadges);
    return () => {
      hideBadges();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", hideBadges);
    };
  }, []);

  return null;
}
