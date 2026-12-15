/**
 * New bot: one field — its name — and Create (Enter creates). Misha 15.12 on
 * roles: "зачем". The rest comes by default and is changed in the bot's
 * settings, which open right after: a persona face, the account's AI setup,
 * every connected computer, all projects, and neutral first instructions
 * (what the old "Helper" gave — the bot service reads them only as text in
 * the bot's prompt, nothing else depends on them).
 *
 * Two frames, one form: a small popover by the sidebar's `+`
 * ({@link NewBotPopover}) and a small dialog where `New bot` is a menu item
 * ({@link CreateBotDialog}).
 *
 * @module components/uno2/BotDialogs
 */
import { type FormEvent, type ReactElement, useState } from "react";

import { botRulesFromSetup } from "../../uno2/aiSetup.logic";
import { useAccountAiSetup } from "../../uno2/useAiSetup";
import { useBotMutations, useFluidBots } from "../../uno2/useUno2Data";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import {
  botFace,
  botRolePatch,
  DEFAULT_BOT_ROLE,
  newBotEmoji,
  suggestBotName,
} from "./botProfile.logic";
import { PrimaryButton } from "./uno2Layout";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The name field and Create; `onCreated` gets the new bot's id. */
export function NewBotForm(props: {
  readonly enabled: boolean;
  readonly onCreated: (botId: string) => void;
}) {
  const { createBot } = useBotMutations();
  const { bots } = useFluidBots({ enabled: props.enabled });
  const ai = useAccountAiSetup();
  // null: the suggested name until the person types.
  const [name, setName] = useState<string | null>(null);

  const suggested = suggestBotName(
    DEFAULT_BOT_ROLE,
    bots.map((bot) => bot.name),
  );
  const finalName = (name ?? suggested).trim();

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!finalName || createBot.isPending) return;
    try {
      const created = await createBot.mutateAsync({
        name: finalName,
        emoji: newBotEmoji(
          Math.random,
          bots.map((bot) => botFace(bot).emoji),
        ),
        ...botRolePatch(DEFAULT_BOT_ROLE),
        projects: [],
        allowed_computers: ["*"],
        worker_tier: "coder",
        // A new bot follows the account's setup (Settings → AI).
        routing_rules: botRulesFromSetup(ai.setup, ai.plans, { followsAccount: true }),
      });
      setName(null);
      props.onCreated(created.id);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't create the bot",
        description: errorText(error),
      });
    }
  };

  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => void handleSubmit(event)}
      data-testid="create-bot-form"
    >
      <Input
        value={name ?? suggested}
        onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        aria-label="Name"
        placeholder="Name"
        autoFocus
        spellCheck={false}
        className="min-w-0 flex-1"
        data-testid="create-bot-name"
      />
      <PrimaryButton
        type="submit"
        disabled={createBot.isPending || !finalName}
        data-testid="create-bot-submit"
      >
        {createBot.isPending ? "Creating…" : "Create"}
      </PrimaryButton>
    </form>
  );
}

/** `+` by the sidebar's Bots: the form in a small popover under it. */
export function NewBotPopover(props: {
  readonly trigger: ReactElement;
  readonly onCreated: (botId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={props.trigger} />
      <PopoverPopup
        side="bottom"
        align="start"
        className="w-72"
        data-testid="create-bot-popover"
      >
        <p className="mb-2.5 text-sm font-medium text-foreground">New bot</p>
        <NewBotForm
          enabled={open}
          onCreated={(botId) => {
            setOpen(false);
            props.onCreated(botId);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** `New bot` from a menu (the trigger is gone once the menu closes): the same form in a small dialog. */
export function CreateBotDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (botId: string) => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup className="max-w-[360px]" data-testid="create-bot-dialog">
        <DialogHeader>
          <DialogTitle>New bot</DialogTitle>
        </DialogHeader>
        <div className="px-6 pb-6">
          <NewBotForm
            enabled={props.open}
            onCreated={(botId) => {
              props.onOpenChange(false);
              props.onCreated?.(botId);
            }}
          />
        </div>
      </DialogPopup>
    </Dialog>
  );
}
