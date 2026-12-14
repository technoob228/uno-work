/**
 * Home's one box in Work 2.0 (WORK_V2_SIMPLIFICATION.md §1): it writes to the
 * main bot by default (the last one opened, else Cooper) and a quiet pill in
 * its footer switches who gets the message — any live bot, or "Direct
 * thread": the v1 Home composer itself, with its computer, folder and model,
 * that starts a coding / project thread.
 *
 * A message to a bot is sent and Home opens that bot's conversation. No bots
 * (the bot service is down or there are none yet): the box is a direct thread
 * and the pill says why, quietly.
 *
 * @module components/uno2/HomeUniversalComposer
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDownIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { markBotAwaitingReply, maxBotMessageSeq } from "../../uno2/botStreamState";
import { resolveDefaultBotId } from "../../uno2/sidebar2.logic";
import type { BotProfile, BotStreamResponse } from "../../uno2/types";
import {
  readLastBotId,
  uno2QueryKeys,
  useBotMutations,
  useFluidBots,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import type { PickedFolder } from "../computer/FolderChipMenu";
import { HomeComposer, type HomeStartOptions } from "../computer/home/HomeComposer";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { BotComposer } from "./BotComposer";
import { botRoleLine } from "./botProfile.logic";
import { BotMonogram } from "./uno2Layout";

/** The menu's value for the v1 composer. */
export const DIRECT_THREAD = "direct";

/** Max bots shown directly as one-click tabs before folding extras into a tidy overflow menu. */
const VISIBLE_BOT_TABS = 4;

/** Who gets the message before the person picks: the main bot, else a direct thread. */
export function defaultComposerTarget(
  bots: readonly Pick<BotProfile, "id">[],
  lastBotId: string | null,
): string {
  return resolveDefaultBotId(bots, lastBotId) ?? DIRECT_THREAD;
}

/**
 * Tactile segmented bot selector above the Home composer:
 * one-click switching between live bots with color-coded avatars, plus a clean
 * Direct thread toggle on the right (zero cramped dropdown pills).
 */
function BotTargetStrip(props: {
  readonly bots: readonly BotProfile[];
  readonly value: string;
  readonly botsUnavailable: boolean;
  readonly onChange: (value: string) => void;
}) {
  const directActive = props.value === DIRECT_THREAD;
  const visibleBots = props.bots.slice(0, VISIBLE_BOT_TABS);
  const overflowBots = props.bots.slice(VISIBLE_BOT_TABS);
  const overflowSelected = overflowBots.find((entry) => entry.id === props.value) ?? null;

  return (
    <div
      className="flex flex-wrap items-center gap-1.5"
      role="radiogroup"
      aria-label="Send to"
      data-testid="home-composer-target"
    >
      {visibleBots.map((entry) => {
        const active = props.value === entry.id;
        return (
          <button
            key={entry.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => props.onChange(entry.id)}
            data-testid="home-target-bot"
            data-bot-id={entry.id}
            title={botRoleLine(entry) || entry.name}
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-2.5 pe-3 text-[13px] font-medium transition-all",
              active
                ? "border-primary/40 bg-primary/10 text-foreground shadow-2xs"
                : "border-border/80 bg-card/70 text-muted-foreground hover:border-border hover:bg-card hover:text-foreground",
            )}
          >
            <BotMonogram name={entry.name} bot={entry} />
            <span className="max-w-32 truncate">{entry.name}</span>
          </button>
        );
      })}
      {overflowBots.length > 0 ? (
        <Menu>
          <MenuTrigger
            className={cn(
              "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-all",
              overflowSelected
                ? "border-primary/40 bg-primary/10 text-foreground shadow-2xs"
                : "border-border/80 bg-card/70 text-muted-foreground hover:border-border hover:bg-card hover:text-foreground",
            )}
          >
            {overflowSelected ? (
              <>
                <BotMonogram name={overflowSelected.name} bot={overflowSelected} />
                <span className="max-w-28 truncate">{overflowSelected.name}</span>
              </>
            ) : (
              <span>+{overflowBots.length} more</span>
            )}
            <ChevronDownIcon className="size-3 opacity-65" />
          </MenuTrigger>
          <MenuPopup align="start" side="bottom" className="min-w-52">
            <MenuGroup>
              <MenuGroupLabel>More bots</MenuGroupLabel>
              <MenuRadioGroup value={props.value} onValueChange={props.onChange}>
                {overflowBots.map((entry) => (
                  <MenuRadioItem key={entry.id} value={entry.id} data-testid="home-target-bot">
                    <BotMonogram name={entry.name} bot={entry} />
                    <span className="truncate">{entry.name}</span>
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
      <button
        type="button"
        role="radio"
        aria-checked={directActive}
        onClick={() => props.onChange(DIRECT_THREAD)}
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
      {props.botsUnavailable ? (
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
  const { bots, isLoading, isError, authRequired } = useFluidBots();
  const { sendMessage } = useBotMutations();
  const liveBots = isError || authRequired ? [] : bots;
  const [picked, setPicked] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const fallback = defaultComposerTarget(liveBots, readLastBotId());
  // A picked bot that is gone (deleted, service down) falls back like a fresh Home.
  const target =
    picked === DIRECT_THREAD || liveBots.some((bot) => bot.id === picked)
      ? (picked as string)
      : fallback;
  const bot = liveBots.find((entry) => entry.id === target) ?? null;

  const pick = (value: string) => {
    setPicked(value);
    if (value !== DIRECT_THREAD) writeLastBotId(value);
  };

  // Until the bots answer the box waits in place — no direct box that turns
  // into a bot box (and drops what was typed) a moment later.
  if (isLoading) {
    return (
      <div
        className="h-[104px] rounded-2xl border border-border bg-card"
        aria-busy="true"
        data-testid="home-composer-loading"
      />
    );
  }

  const targetStrip = (
    <BotTargetStrip
      bots={liveBots}
      value={bot ? bot.id : DIRECT_THREAD}
      botsUnavailable={isError || authRequired}
      onChange={pick}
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
          onStart={props.onStart}
          placeholder="What do you want to build?"
          onDropProject={props.onDropProject}
        />
      </div>
    );
  }

  const send = async (text: string): Promise<boolean> => {
    if (!text.trim()) return false;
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
    <div className="flex flex-col gap-2.5" data-testid="home-universal-composer">
      {targetStrip}
      <BotComposer
        key={bot.id}
        botId={bot.id}
        botName={bot.name}
        environmentId={props.environmentId}
        draft={draft}
        onDraftChange={setDraft}
        busy={sendMessage.isPending}
        onSend={send}
        autoFocus
      />
    </div>
  );
}
