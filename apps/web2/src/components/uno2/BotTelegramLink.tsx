/**
 * Linking the person's own Telegram to a bot. The service gives a one-time
 * address for it (15 minutes, a new one cancels the last), so it is taken only
 * on a press and lives only here: not in the query cache, not in a log.
 *
 * @module components/uno2/BotTelegramLink
 */
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { botErrorText } from "../../uno2/botErrorText";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotProfile } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import {
  openableTelegramLink,
  type TelegramLinkStep,
  telegramLinkRefusal,
} from "./botTelegram.logic";
import { PRIMARY_BUTTON_CLASS, PrimaryButton, QuietButton, TextAction } from "./uno2Layout";

const LINK_LIVES_MS = 15 * 60_000;

export interface TelegramLinking {
  readonly step: TelegramLinkStep;
  readonly url: string | null;
  readonly pending: boolean;
  readonly request: () => Promise<void>;
}

export function useTelegramLinking(
  bot: BotProfile,
  onUsernameNeeded: () => void,
): TelegramLinking {
  const queryClient = useQueryClient();
  const chatId = bot.telegram?.chat_id;
  const [taken, setTaken] = useState<{
    readonly url: string;
    readonly botId: string;
    readonly chatId: string | undefined;
  } | null>(null);
  const [pending, setPending] = useState(false);
  const [byStart, setByStart] = useState(false);
  // Another chat on the bot: the link has done its work.
  const url = taken && taken.botId === bot.id && taken.chatId === chatId ? taken.url : null;

  useEffect(() => {
    if (!url) return;
    // Back from Telegram: the bot may be linked already.
    const reread = () => {
      if (document.visibilityState !== "visible") return;
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots });
    };
    window.addEventListener("focus", reread);
    document.addEventListener("visibilitychange", reread);
    const spent = setTimeout(() => setTaken(null), LINK_LIVES_MS);
    return () => {
      window.removeEventListener("focus", reread);
      document.removeEventListener("visibilitychange", reread);
      clearTimeout(spent);
    };
  }, [queryClient, url]);

  const request = async () => {
    setPending(true);
    try {
      const link = await getSharedFluidBotsClient().createTelegramLink(bot.id);
      setTaken({ url: openableTelegramLink(link), botId: bot.id, chatId });
    } catch (error) {
      setTaken(null);
      const refusal = telegramLinkRefusal(error);
      if (refusal === "old_service") setByStart(true);
      else if (refusal === "username") onUsernameNeeded();
      else {
        toastManager.add({
          type: "error",
          title: "No link this time",
          description: botErrorText(error),
        });
      }
    } finally {
      setPending(false);
    }
  };

  return { step: byStart ? "start" : url ? "open" : "link", url, pending, request };
}

export function TelegramLinkControls(props: {
  readonly linking: TelegramLinking;
  /** Somebody's chat is linked already: linking another one is a quiet action. */
  readonly linked: boolean;
  /** Another solid button is on the screen. */
  readonly quiet: boolean;
}) {
  const { step, url, pending, request } = props.linking;
  if (step === "start") return null;
  if (url) {
    // A link, not window.open: browsers block a window opened after a request.
    return (
      <div className="flex basis-full flex-wrap items-center gap-3">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className={PRIMARY_BUTTON_CLASS}
          data-testid="bot-telegram-link-open"
        >
          Open in Telegram
          <ArrowUpRightIcon />
        </a>
        <span className="text-xs text-muted-foreground">Works once, for 15 minutes</span>
        <TextAction
          disabled={pending}
          onClick={() => void request()}
          data-testid="bot-telegram-link-new"
        >
          New link
        </TextAction>
      </div>
    );
  }
  const button = {
    disabled: pending,
    onClick: () => void request(),
    "data-testid": "bot-telegram-link",
  };
  if (props.linked) {
    return <TextAction {...button}>{pending ? "Getting a link…" : "Link another Telegram"}</TextAction>;
  }
  const label = pending ? "Getting a link…" : "Link my Telegram";
  return props.quiet ? (
    <QuietButton {...button}>{label}</QuietButton>
  ) : (
    <PrimaryButton {...button}>{label}</PrimaryButton>
  );
}
