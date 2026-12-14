/**
 * A bot's face, changed by a click on its avatar in Settings. The same emoji
 * set and avatar as the v1 assistant face picker (`AssistantFacePicker`), but
 * only the Emoji tab: a cloud bot stores its face as one emoji, and there is
 * nowhere to keep an uploaded or drawn picture for it yet (no endpoint).
 *
 * @module components/uno2/BotFacePicker
 */
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import { AssistantAvatar } from "../assistants/AssistantAvatar";
import { EMOJI_GROUPS } from "../assistants/assistantAvatar.logic";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { botFace, storedEmojiFor } from "./botProfile.logic";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The emoji without its variation selector: a picked robot and the default look alike. */
const plain = (emoji: string) => emoji.replace(/️/g, "");

export function BotFacePicker(props: {
  readonly bot: BotProfile;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const face = botFace(bot);
  const [busy, setBusy] = useState(false);

  const pick = async (emoji: string) => {
    setBusy(true);
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch: { emoji: storedEmojiFor(emoji) } });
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
            <AssistantAvatar
              emoji={face.emoji}
              tone={face.tone}
              className="size-12"
              emojiClassName="text-2xl"
            />
            <DialogTitle className="text-base">{bot.name}'s face</DialogTitle>
          </div>
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
            {EMOJI_GROUPS.map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-muted-foreground">{group.label}</span>
                <div className="flex flex-wrap gap-1">
                  {group.emojis.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      disabled={busy}
                      onClick={() => void pick(emoji)}
                      aria-label={emoji}
                      aria-pressed={plain(face.emoji) === plain(emoji)}
                      className={cn(
                        "grid size-9 cursor-pointer place-items-center rounded-lg text-xl hover:bg-accent disabled:cursor-default",
                        plain(face.emoji) === plain(emoji) &&
                          "bg-primary/10 ring-1 ring-primary/40",
                      )}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
