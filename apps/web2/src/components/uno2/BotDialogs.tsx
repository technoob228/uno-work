/**
 * New bot: one field — its name — and Create (Enter creates). Misha 15.12 on
 * roles: "зачем". The rest comes by default and is changed in the bot's
 * settings, which open right after: a persona face, the account's AI setup,
 * every connected computer (the person's own are named here with the folders
 * open there, and come off with one press), no project until the person picks one, and neutral first instructions
 * (what the old "Helper" gave — the bot service reads them only as text in
 * the bot's prompt, nothing else depends on them).
 *
 * Two frames, one form: a small popover by the sidebar's `+`
 * ({@link NewBotPopover}) and a small dialog where `New bot` is a menu item
 * ({@link CreateBotDialog}).
 *
 * @module components/uno2/BotDialogs
 */
import { DicesIcon } from "lucide-react";
import { type FormEvent, type ReactElement, useEffect, useState } from "react";

import { botRulesFromSetup, isTalkRole, type AiRole } from "../../uno2/aiSetup.logic";
import { botErrorText } from "../../uno2/botErrorText";
import { useAccountAiSetup } from "../../uno2/useAiSetup";
import { useBotMutations, useFluidBots } from "../../uno2/useUno2Data";
import {
  ownComputersAccess,
  useWorkComputersPolicy,
  type WorkComputerPolicyRecord,
} from "../../uno2/workComputersPolicy";
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { toastManager } from "../ui/toast";
import {
  botRolePatch,
  DEFAULT_BOT_ROLE,
  newBotAvatar,
  normalizeBotName,
  pickBotName,
} from "./botProfile.logic";
import { OwnComputersChoice, useWaitedEnough } from "./OwnComputersChoice";
import { PrimaryButton, QuietButton } from "./uno2Layout";

function errorText(error: unknown): string {
  return botErrorText(error);
}

/** The name field and Create; `onCreated` gets the new bot's id. */
/** No project until the person picks one in the bot's settings ("All projects" is a choice there). */
export const NEW_BOT_ACCESS = { projects: [], allowed_computers: ["*"] } as const;

/**
 * "*" is every cloud computer; the person's own go by name. Their list is always sent, empty too: it is the
 * person's answer.
 */
export function newBotAccess(own: readonly Pick<WorkComputerPolicyRecord, "id">[]) {
  const access = ownComputersAccess(own);
  return {
    ...NEW_BOT_ACCESS,
    allowed_computers: [...NEW_BOT_ACCESS.allowed_computers, ...access.allowed_computers],
    personal_mac_ids: access.personal_mac_ids,
  };
}

/** The bot the quick bar makes when there is none yet. */
export function firstBotInput(own: readonly Pick<WorkComputerPolicyRecord, "id">[]) {
  const { allowed_computers, personal_mac_ids } = newBotAccess(own);
  return { name: "Nova", role: "Personal assistant", allowed_computers, personal_mac_ids };
}

export function NewBotForm(props: {
  readonly enabled: boolean;
  readonly onCreated: (botId: string) => void;
}) {
  const { createBot } = useBotMutations();
  const { bots } = useFluidBots({ enabled: props.enabled });
  const ai = useAccountAiSetup();
  const own = useWorkComputersPolicy(props.enabled);
  const waitedEnough = useWaitedEnough(own.isLoading);
  const checkingComputers = own.isLoading && !waitedEnough;
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  // null: the suggested name until the person types.
  const [name, setName] = useState<string | null>(null);
  // A fresh word each time the form opens; the dice gives another.
  const [suggested, setSuggested] = useState(() =>
    pickBotName(
      Math.random,
      bots.map((bot) => bot.name),
    ),
  );
  const botNames = bots.map((bot) => bot.name).join("\n");
  useEffect(() => {
    if (!props.enabled) return;
    setName(null);
    setSuggested(pickBotName(Math.random, botNames ? botNames.split("\n") : []));
  }, [props.enabled, botNames]);
  useEffect(() => {
    if (props.enabled) setOff(new Set());
  }, [props.enabled]);
  const finalName = normalizeBotName(name ?? suggested);
  const anotherName = () => {
    setName(null);
    setSuggested((previous) =>
      pickBotName(
        Math.random,
        bots.map((bot) => bot.name),
        previous,
      ),
    );
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!finalName || createBot.isPending || checkingComputers) return;
    try {
      const created = await createBot.mutateAsync({
        name: finalName,
        emoji: newBotAvatar(Math.random, bots),
        ...botRolePatch(DEFAULT_BOT_ROLE),
        ...newBotAccess(own.computers.filter((computer) => !off.has(computer.id))),
        worker_tier: "coder",
        start_onboarding: true,
        // A new bot follows the account's work rows (Settings → AI); talking
        // stays on Default — no row (the plan in a dialog, Uno AI in the quick bar).
        routing_rules: botRulesFromSetup(ai.setup, ai.plans, { followsAccount: true }).filter(
          (rule) => !isTalkRole(rule.task_type as AiRole),
        ),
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
      className="grid gap-3"
      onSubmit={(event) => void handleSubmit(event)}
      data-testid="create-bot-form"
    >
      <div className="flex items-center gap-2">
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
        <QuietButton
          onClick={anotherName}
          aria-label="Another name"
          title="Another name"
          className="px-2"
          data-testid="create-bot-another-name"
        >
          <DicesIcon />
        </QuietButton>
        <PrimaryButton
          type="submit"
          disabled={createBot.isPending || !finalName || checkingComputers}
          data-testid="create-bot-submit"
        >
          {createBot.isPending ? "Creating…" : "Create"}
        </PrimaryButton>
      </div>
      <OwnComputersChoice
        lang="en"
        computers={own.computers}
        off={off}
        onChange={setOff}
        disabled={createBot.isPending}
      />
    </form>
  );
}

/** `+` by the sidebar's Bots (or collapsed rail): the form in a small popover anchored to the button. */
export function NewBotPopover(props: {
  readonly trigger: ReactElement;
  readonly onCreated: (botId: string) => void;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly sideOffset?: number | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = props.open ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (props.open === undefined) setUncontrolledOpen(next);
    props.onOpenChange?.(next);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={props.trigger} />
      <PopoverPopup
        side={props.side ?? "bottom"}
        align={props.align ?? "start"}
        sideOffset={props.sideOffset ?? 6}
        collisionPadding={12}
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
