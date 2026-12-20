/**
 * Home's "Message" block in Work 2.0 — a regular Home block (hide it, move
 * it; Customize → Add widget brings it back). The box writes to the main bot
 * (the last one opened, else Cooper); a bot's chip opens its conversation
 * with the history (what was typed goes along); "Direct thread" turns the box
 * into the thread composer, model first. Under the box, quietly: the model
 * doing the bot's work and where it comes from — a click changes it right
 * there (`BotModelLine`), kept for the bot.
 *
 * A message to a bot is sent and Home opens that bot's conversation. No bots
 * (the bot service is down or there are none yet): the box is a direct thread
 * and the strip says why, quietly.
 *
 * @module components/uno2/HomeUniversalComposer
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, SquareTerminalIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { resolveBotProjectCwd } from "../../mediaCapture/rawMediaRuntime";
import { selectEnvironmentState, useStore } from "../../store";
import { markBotAwaitingReply, maxBotMessageSeq } from "../../uno2/botStreamState";
import { buildSidebarBotsSummary, resolveDefaultBotId } from "../../uno2/sidebar2.logic";
import { selectBotOrder, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";
import type { BotProfile, BotStreamResponse } from "../../uno2/types";
import {
  readLastBotId,
  uno2QueryKeys,
  useAllBotTasksMap,
  useBotMutations,
  useFluidBots,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import type { PickedFolder } from "../computer/FolderChipMenu";
import { HomeComposer, type HomeStartOptions } from "../computer/home/HomeComposer";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { toastManager } from "../ui/toast";
import { ProjectRequests } from "./ProjectRequests";
import { BotComposer } from "./BotComposer";
import { BotModelLine } from "./AiModelPicker";
import { useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { formatSummonShortcutLabel } from "./summonBar.logic";
import { BotMonogram } from "./uno2Layout";
import { newTaskPlaceholder, useNewTaskHint } from "../../uno2/newTaskHint";

/** The menu's value for the v1 composer. */
export const DIRECT_THREAD = "direct";

const NO_BOTS: readonly BotProfile[] = [];

/** Max bots shown directly as one-click tabs before folding extras into a tidy overflow menu. */
const VISIBLE_BOT_TABS = 4;

/** Who gets the message before the person picks: the main bot, else a direct thread. */
export function defaultComposerTarget(
  bots: readonly Pick<BotProfile, "id">[],
  lastBotId: string | null,
): string {
  return resolveDefaultBotId(bots, lastBotId) ?? DIRECT_THREAD;
}

/** What a click on a bot's chip does: pick it, or — already picked — open its chat. */
export function botChipClickAction(selectedTarget: string, botId: string): "select" | "open-chat" {
  return selectedTarget === botId ? "open-chat" : "select";
}

/** The hint on the picked bot's chip. */
export const OPEN_CHAT_HINT = "Click again to open chat";

/**
 * The bots above Home's box. Clicking a chip switches who you're about to
 * write to right on Home (keeping your place and draft); clicking the picked
 * one again (or Enter on it) opens that bot's chat, the draft going along;
 * sending the message opens it too. "Direct thread" turns the box into the v1
 * composer in place.
 */
function BotTargetStrip(props: {
  readonly bots: readonly BotProfile[];
  readonly value: string;
  readonly botShortcuts?: Readonly<Record<string, string | readonly string[]>>;
  readonly botsConnecting?: boolean;
  /** Nobody is signed in to Uno here: say so instead of "Connecting…" forever. */
  readonly botsSignInNeeded?: boolean;
  readonly botsUnavailable: boolean;
  readonly onSelectBot: (botId: string) => void;
  readonly onOpenBot: (botId: string) => void;
  readonly onDirect: (direct: boolean) => void;
}) {
  const clickBot = (botId: string) => {
    if (botChipClickAction(props.value, botId) === "open-chat") props.onOpenBot(botId);
    else props.onSelectBot(botId);
  };
  const directActive = props.value === DIRECT_THREAD;
  const activeOverflowIndex = !directActive
    ? props.bots.findIndex((entry, idx) => idx >= VISIBLE_BOT_TABS && entry.id === props.value)
    : -1;
  const visibleBots =
    activeOverflowIndex >= 0
      ? [...props.bots.slice(0, VISIBLE_BOT_TABS - 1), props.bots[activeOverflowIndex]!]
      : props.bots.slice(0, VISIBLE_BOT_TABS);
  const overflowBots =
    activeOverflowIndex >= 0
      ? [
          props.bots[VISIBLE_BOT_TABS - 1]!,
          ...props.bots
            .slice(VISIBLE_BOT_TABS)
            .filter((_, i) => i + VISIBLE_BOT_TABS !== activeOverflowIndex),
        ]
      : props.bots.slice(VISIBLE_BOT_TABS);

  return (
    <div
      className="flex min-h-8 flex-wrap items-center gap-1.5"
      role="group"
      aria-label="Your bots"
      data-testid="home-composer-target"
    >
      {visibleBots.map((entry) => {
        const main = props.value === entry.id;
        const rawShortcut = props.botShortcuts?.[entry.id];
        const shortcut = Array.isArray(rawShortcut) ? rawShortcut[0] : rawShortcut;
        const shortcutLabel =
          typeof shortcut === "string" && shortcut ? formatSummonShortcutLabel(shortcut) : "";
        const face = (
          <>
            <BotMonogram name={entry.name} bot={entry} />
            <span className="max-w-32 truncate">{entry.name}</span>
          </>
        );
        const chip = (children: ReactNode) => (
          <button
            key={entry.id}
            type="button"
            aria-current={main ? "true" : undefined}
            aria-description={main ? OPEN_CHAT_HINT : undefined}
            onClick={() => clickBot(entry.id)}
            data-testid="home-target-bot"
            data-bot-id={entry.id}
            title={
              main
                ? undefined
                : shortcutLabel
                  ? `Write to ${entry.name} (${shortcutLabel})`
                  : `Write to ${entry.name}`
            }
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-2.5 pe-3 text-[0.8125rem] font-medium transition-all",
              main
                ? "border-primary/40 bg-primary/10 text-foreground shadow-2xs hover:bg-primary/15"
                : "border-border/80 bg-card/70 text-muted-foreground hover:border-border hover:bg-card hover:text-foreground",
            )}
          >
            {children}
          </button>
        );
        if (!main) return chip(face);
        // The picked bot: a second click (or Enter) opens its chat, and says so.
        return (
          <Tooltip key={entry.id}>
            <TooltipTrigger render={chip(face)} />
            <TooltipPopup side="top" className="whitespace-nowrap">
              {OPEN_CHAT_HINT}
            </TooltipPopup>
          </Tooltip>
        );
      })}
      {overflowBots.length > 0 ? (
        <Menu>
          <MenuTrigger className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border/80 bg-card/70 px-2.5 text-xs font-medium text-muted-foreground transition-all hover:border-border hover:bg-card hover:text-foreground">
            <span>+{overflowBots.length} more</span>
            <ChevronDownIcon className="size-3 opacity-65" />
          </MenuTrigger>
          <MenuPopup align="start" side="bottom" className="min-w-52">
            <MenuGroup>
              <MenuGroupLabel>More bots</MenuGroupLabel>
              {overflowBots.map((entry) => (
                <MenuItem
                  key={entry.id}
                  onClick={() => props.onSelectBot(entry.id)}
                  data-testid="home-target-bot"
                >
                  <BotMonogram name={entry.name} bot={entry} />
                  <span className="truncate">{entry.name}</span>
                </MenuItem>
              ))}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
      <button
        type="button"
        aria-pressed={directActive}
        onClick={() => props.onDirect(!directActive)}
        data-testid="home-target-direct"
        title="Start a direct coding thread"
        className={cn(
          "ms-auto inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-all",
          directActive
            ? "border-primary/40 bg-primary/10 text-foreground shadow-2xs"
            : "border-transparent pe-1 text-muted-foreground hover:border-border/80 hover:bg-card/70 hover:text-foreground",
        )}
      >
        <SquareTerminalIcon className="size-3.5 shrink-0" />
        <span className="hidden sm:inline">Direct thread</span>
        <span className="sm:hidden">Direct</span>
      </button>
      {props.botsSignInNeeded ? (
        <span className="text-xs text-muted-foreground">Sign in to Uno to see your bots</span>
      ) : props.botsConnecting ? (
        <span className="text-xs text-muted-foreground">Connecting your bots…</span>
      ) : props.botsUnavailable ? (
        <span className="text-xs text-muted-foreground">Bots unreachable</span>
      ) : null}
    </div>
  );
}

export function HomeUniversalComposer(props: {
  readonly environmentId: EnvironmentId | null;
  readonly defaultFolder: PickedFolder | null;
  readonly onStart: (prompt: string, options: HomeStartOptions) => Promise<void>;
  readonly onDropProject: (data: DataTransfer) => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [taskHint, clearTaskHint] = useNewTaskHint();
  const { bots, isLoading, isError, connecting, signInNeeded, authRequired } = useFluidBots();
  const { state: summonState } = useSummonShortcuts();
  const envProjectById = useStore(
    (state) => selectEnvironmentState(state, props.environmentId).projectById,
  );
  const { sendMessage } = useBotMutations();
  const botsReady = !(isError || authRequired || connecting);
  const readyBots = useMemo(() => (botsReady ? bots : NO_BOTS), [bots, botsReady]);
  // The same order as the sidebar (saved order, then Cooper, Uno, who waits…):
  // the chips, the sidebar and the Quick Bar never disagree (night QA 18.12).
  const botOrder = useWorkspaceUiStore(selectBotOrder);
  const botTasks = useAllBotTasksMap(readyBots);
  const liveBots = useMemo(
    () =>
      buildSidebarBotsSummary({
        bots: readyBots,
        tasksByBotId: botTasks.data ?? {},
        botOrder,
      }).items.map((item) => item.bot),
    [botOrder, botTasks.data, readyBots],
  );
  const [direct, setDirect] = useState(false);
  const [selectedBotId, setSelectedBotId] = useState<string | null>(() => readLastBotId());
  const [draft, setDraft] = useState("");

  // Switching chips stays on Home; sending navigates into the chosen bot's chat.
  const target = defaultComposerTarget(liveBots, selectedBotId);
  const bot = direct ? null : (liveBots.find((entry) => entry.id === target) ?? null);

  const selectBot = (botId: string) => {
    setDirect(false);
    setSelectedBotId(botId);
    writeLastBotId(botId);
  };

  // The picked bot clicked again: its chat, with what was typed here.
  const openBotChat = (botId: string) => {
    writeLastBotId(botId);
    const typed = draft.trim();
    void navigate({
      to: "/bots/$botId",
      params: { botId },
      ...(typed ? { search: { draft: typed } } : {}),
    });
  };

  // Until the bots answer the box reserves the full 3-row footprint (bot pills
  // strip + composer + model caption) so widgets below never jump when bots arrive.
  if (isLoading) {
    return (
      <div className="flex flex-col gap-2.5" aria-busy="true" data-testid="home-composer-loading">
        <div className="h-8" />
        <div className="h-[92px] rounded-2xl border border-border bg-card" />
        <div className="h-5" />
      </div>
    );
  }

  const targetStrip = (
    <BotTargetStrip
      bots={liveBots}
      value={bot ? bot.id : DIRECT_THREAD}
      {...(summonState?.shortcuts.botShortcuts
        ? { botShortcuts: summonState.shortcuts.botShortcuts }
        : {})}
      botsConnecting={connecting}
      botsSignInNeeded={signInNeeded}
      botsUnavailable={!connecting && (isError || authRequired)}
      onSelectBot={selectBot}
      onOpenBot={openBotChat}
      onDirect={setDirect}
    />
  );

  if (!bot) {
    return (
      <div className="flex flex-col gap-2.5" data-testid="home-universal-composer">
        {targetStrip}
        <HomeComposer
          environmentId={props.environmentId}
          starters={[]}
          defaultFolder={props.defaultFolder}
          onStart={(prompt, options) => {
            useWorkspaceUiStore.getState().ensureThreadsVisible();
            return props.onStart(prompt, options);
          }}
          placeholder="What do you want to build?"
          onDropProject={props.onDropProject}
        />
      </div>
    );
  }

  const send = async (text: string): Promise<boolean> => {
    if (!text.trim()) return false;
    clearTaskHint();
    const cachedStream = queryClient.getQueryData<BotStreamResponse>(
      uno2QueryKeys.botStream(bot.id),
    );
    const baselineBotSeq = maxBotMessageSeq(cachedStream?.messages ?? []);
    try {
      const res = await sendMessage.mutateAsync({
        botId: bot.id,
        input: { text },
      });
      if ((res.queued === true || res.reply === null) && res.mode !== "no_reply") {
        markBotAwaitingReply(bot.id, { baselineBotSeq });
      }
      setDraft("");
      writeLastBotId(bot.id);
      void navigate({ to: "/bots/$botId", params: { botId: bot.id } });
      return true;
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Message not sent",
        description: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  };

  return (
    <div
      className="flex flex-col gap-2.5"
      data-testid="home-universal-composer"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) clearTaskHint();
      }}
    >
      {targetStrip}
      <ProjectRequests
        key={"requests-" + bot.id}
        botId={bot.id}
        projects={bot.projects}
        draft={draft}
        edit={setDraft}
      />
      <BotComposer
        key={bot.id}
        botId={bot.id}
        botName={bot.name}
        {...(taskHint ? { placeholder: newTaskPlaceholder(bot.name) } : {})}
        environmentId={props.environmentId}
        projectCwd={
          resolveBotProjectCwd(bot, props.environmentId, Object.values(envProjectById)) ??
          props.defaultFolder?.cwd ??
          null
        }
        draft={draft}
        onDraftChange={setDraft}
        busy={sendMessage.isPending}
        onSend={send}
        autoFocus
      />
      <BotModelLine bot={bot} />
    </div>
  );
}
