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
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { BotComposer } from "./BotComposer";
import { BotMonogram } from "./uno2Layout";

/** The menu's value for the v1 composer. */
export const DIRECT_THREAD = "direct";

/** Who gets the message before the person picks: the main bot, else a direct thread. */
export function defaultComposerTarget(
  bots: readonly Pick<BotProfile, "id">[],
  lastBotId: string | null,
): string {
  return resolveDefaultBotId(bots, lastBotId) ?? DIRECT_THREAD;
}

function TargetMenu(props: {
  readonly bots: readonly BotProfile[];
  readonly value: string;
  /** The bot service didn't answer: say so in the menu, offer only a direct thread. */
  readonly botsUnavailable: boolean;
  readonly onChange: (value: string) => void;
}) {
  const bot = props.bots.find((entry) => entry.id === props.value) ?? null;
  return (
    <Menu>
      <MenuTrigger
        data-testid="home-composer-target"
        aria-label={`Send to ${bot ? bot.name : "a direct thread"}`}
        className="inline-flex h-7 max-w-48 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground data-[popup-open]:bg-muted/60"
      >
        {bot ? (
          <BotMonogram name={bot.name} />
        ) : (
          <SquareTerminalIcon className="size-3.5 shrink-0" />
        )}
        <span className="truncate">{bot ? bot.name : "Direct thread"}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="min-w-56">
        <MenuGroup>
          <MenuGroupLabel>Send to</MenuGroupLabel>
          <MenuRadioGroup value={props.value} onValueChange={(value) => props.onChange(value)}>
            {props.bots.map((entry) => (
              <MenuRadioItem key={entry.id} value={entry.id} data-testid="home-target-bot">
                <BotMonogram name={entry.name} />
                <span className="truncate">{entry.name}</span>
              </MenuRadioItem>
            ))}
            {props.bots.length > 0 ? <MenuSeparator /> : null}
            <MenuRadioItem value={DIRECT_THREAD} data-testid="home-target-direct">
              <SquareTerminalIcon className="size-4 text-muted-foreground" />
              <span>Direct thread</span>
            </MenuRadioItem>
          </MenuRadioGroup>
          {props.botsUnavailable ? (
            <MenuItem disabled className="text-xs text-muted-foreground">
              Your bots aren't reachable right now
            </MenuItem>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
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

  const targetMenu = (
    <TargetMenu
      bots={liveBots}
      value={bot ? bot.id : DIRECT_THREAD}
      botsUnavailable={isError || authRequired}
      onChange={pick}
    />
  );

  if (!bot) {
    return (
      <HomeComposer
        environmentId={props.environmentId}
        starters={[]}
        defaultFolder={props.defaultFolder}
        onStart={props.onStart}
        placeholder="What do you want to build?"
        onDropProject={props.onDropProject}
        toolbarStart={targetMenu}
      />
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
    <div data-testid="home-universal-composer">
      <BotComposer
        key={bot.id}
        botId={bot.id}
        botName={bot.name}
        draft={draft}
        onDraftChange={setDraft}
        busy={sendMessage.isPending}
        onSend={send}
        toolbarStart={targetMenu}
        autoFocus
      />
    </div>
  );
}
