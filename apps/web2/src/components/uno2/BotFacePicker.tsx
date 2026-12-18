/**
 * A bot's face, changed by a click on its avatar on top of its settings:
 * the drawn avatars first (Misha 15.12), then the emoji of the v1 assistant
 * face picker. The bot service keeps one string for it (`emoji`): a drawn
 * avatar is stored as `avatar:<name>`, an emoji as itself. There is nowhere
 * to keep an uploaded picture for a cloud bot yet (no endpoint).
 *
 * @module components/uno2/BotFacePicker
 */
import { QueryClientContext } from "@tanstack/react-query";
import { useContext, useState } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import { uno2QueryKeys, useBotMutations } from "../../uno2/useUno2Data";
import { EMOJI_GROUPS } from "../assistants/assistantAvatar.logic";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { BotAvatarArt } from "./BotAvatarArt";
import { BOT_AVATARS, botFace, storedAvatar, storedEmojiFor } from "./botProfile.logic";
import { BotFaceView } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The emoji without its variation selector: a picked robot and the default look alike. */
const plain = (emoji: string) => emoji.replace(/️/g, "");

const CELL_CLASS =
  "grid cursor-pointer place-items-center rounded-xl transition-colors hover:bg-accent disabled:cursor-default";
const CELL_ON_CLASS = "bg-primary/10 ring-1 ring-primary/40";

export function BotFacePicker(props: {
  readonly bot: BotProfile;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const queryClient = useContext(QueryClientContext);
  const peers = queryClient?.getQueryData<readonly BotProfile[]>(uno2QueryKeys.bots) ?? [];
  const face = botFace(bot, peers);
  const [busy, setBusy] = useState(false);

  const save = async (stored: string) => {
    setBusy(true);
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch: { emoji: stored } });
      props.onOpenChange(false);
    } catch (error) {
      toastManager.add({ type: "error", title: "Face not saved", description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[28rem]" data-testid="bot-face-picker">
        <div className="flex flex-col gap-4 p-5">
          <div className="flex items-center gap-3 pr-8">
            <BotFaceView face={face} size="lg" />
            <DialogTitle className="text-base">{bot.name}'s face</DialogTitle>
          </div>
          <div className="flex max-h-[26rem] flex-col gap-3 overflow-y-auto">
            <div className="grid grid-cols-8 gap-1" data-testid="bot-face-avatars">
              {BOT_AVATARS.map((name) => {
                const on = face.kind === "avatar" && face.avatar === name;
                return (
                  <button
                    key={name}
                    type="button"
                    disabled={busy}
                    onClick={() => void save(storedAvatar(name))}
                    aria-label={name}
                    aria-pressed={on}
                    data-testid={`bot-face-avatar-${name}`}
                    className={cn(CELL_CLASS, "aspect-square p-1", on && CELL_ON_CLASS)}
                  >
                    <BotAvatarArt name={name} className="size-9" />
                  </button>
                );
              })}
            </div>
            {EMOJI_GROUPS.map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">{group.label}</span>
                <div className="flex flex-wrap gap-1">
                  {group.emojis.map((emoji) => {
                    const on = face.kind === "emoji" && plain(face.emoji) === plain(emoji);
                    return (
                      <button
                        key={emoji}
                        type="button"
                        disabled={busy}
                        onClick={() => void save(storedEmojiFor(emoji))}
                        aria-label={emoji}
                        aria-pressed={on}
                        className={cn(CELL_CLASS, "size-9 rounded-lg text-xl", on && CELL_ON_CLASS)}
                      >
                        {emoji}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
