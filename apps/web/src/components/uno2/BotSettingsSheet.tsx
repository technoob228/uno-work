/**
 * A bot's settings (Misha 15.12: "неудобно провалиться… главная настройка
 * должна быть вот эта, и я не могу её сходу менять"): a sheet over the bot's
 * conversation — opened from its ⋯, closed by ×, Esc or a click beside it,
 * and the conversation is right there under it. One screen, top to bottom:
 *
 * 1. Its face and name, changed in place.
 * 2. Models — Talks to you / Does the work / Hard problems, each changed by
 *    one click (no "Change"); "Default" first in each row's menu.
 * 3. Can use — the connectors, then the computers it may run things on.
 * 4. Projects — what it works on (short, not the main thing).
 * 5. What this bot should know — its instructions, one line until opened.
 * 6. Shortcut — desktop only, when the desktop's picker is there.
 * 7. Telegram · Schedules — two quiet links on one line, open in place.
 * 8. Delete bot, alone at the very end under a rule.
 *
 * Gone from here, the bot's data left as it is: Role (a template over the
 * instructions), Folders (paths on a computer — the web is on none), "Goes
 * online through" (Settings → Network), Import, and Memory (the
 * conversation's ⋯ → Memory). Opening the sheet writes nothing.
 *
 * `/bots/$botId/settings` (old links, Settings → Connectors) opens the
 * conversation with this sheet open; `?tab=telegram|schedules` opens that part.
 *
 * @module components/uno2/BotSettingsSheet
 */
import { CalendarClockIcon, SendIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import { Sheet, SheetPanel, SheetPopup, SheetTitle } from "../ui/sheet";
import { toastManager } from "../ui/toast";
import { BotFacePicker } from "./BotFacePicker";
import { normalizeBotName } from "./botProfile.logic";
import { BotDeleteRow, BotKnowledgeField } from "./BotSettingsAdvanced";
import { BotCanUseSection, BotModelsSection, BotProjectsSection } from "./BotSettingsChoices";
import { BotSchedulesSection, BotTelegramSection } from "./BotSettingsSections";
import { BotShortcutSlot } from "./BotShortcutSlot";
import { BotMonogram } from "./uno2Layout";

/** The parts that open in place under the quiet links. */
export type BotSettingsPart = "telegram" | "schedules";

const PARTS: readonly {
  readonly id: BotSettingsPart;
  readonly label: string;
  readonly icon: ReactNode;
}[] = [
  { id: "telegram", label: "Telegram", icon: <SendIcon /> },
  { id: "schedules", label: "Schedules", icon: <CalendarClockIcon /> },
];

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function BotIdentity(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const [name, setName] = useState(bot.name);
  const [faceOpen, setFaceOpen] = useState(false);

  useEffect(() => setName(bot.name), [bot.name]);

  const saveName = async () => {
    const next = normalizeBotName(name);
    if (!next) {
      setName(bot.name);
      return;
    }
    setName(next);
    if (next === bot.name) return;
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch: { name: next } });
    } catch (error) {
      setName(bot.name);
      toastManager.add({ type: "error", title: "Name not saved", description: errorText(error) });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") event.currentTarget.blur();
    if (event.key === "Escape") {
      // Esc puts the name back; it does not close the sheet half-typed.
      event.stopPropagation();
      setName(bot.name);
      event.currentTarget.blur();
    }
  };

  return (
    <div className="flex items-center gap-3 pe-8" data-testid="bot-settings-identity">
      <button
        type="button"
        onClick={() => setFaceOpen(true)}
        aria-label={`Change ${bot.name}'s face`}
        title="Change face"
        data-testid="bot-settings-face"
        className="cursor-pointer rounded-full transition-opacity hover:opacity-80"
      >
        <BotMonogram name={bot.name} bot={bot} size="lg" />
      </button>
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => void saveName()}
        onKeyDown={onKeyDown}
        aria-label="Name"
        spellCheck={false}
        data-testid="bot-settings-name"
        className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-1 text-xl font-semibold tracking-[-0.01em] text-foreground outline-none hover:bg-muted/40 focus:bg-muted/40"
      />
      <BotFacePicker bot={bot} open={faceOpen} onOpenChange={setFaceOpen} />
    </div>
  );
}

/** The sheet's content — everything on one screen (also what the tests render). */
export function BotSettingsBody(props: {
  readonly bot: BotProfile;
  readonly initialPart?: BotSettingsPart | null;
  readonly onClose?: (() => void) | undefined;
}) {
  const { bot } = props;
  const [part, setPart] = useState<BotSettingsPart | null>(props.initialPart ?? null);
  const partRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (part === null) return;
    const frame = requestAnimationFrame(() =>
      partRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [part]);

  return (
    <div className="flex flex-col gap-8" data-testid="bot-settings-view">
      <BotIdentity bot={bot} />
      <BotModelsSection bot={bot} />
      <BotCanUseSection bot={bot} />
      <BotProjectsSection bot={bot} />
      <BotKnowledgeField bot={bot} onOnboardingRestarted={props.onClose} />
      <BotShortcutSlot bot={bot} />

      <div className="flex flex-col gap-6">
        <nav className="flex items-center gap-5 px-1" aria-label="More settings">
          {PARTS.map((item) => (
            <button
              key={item.id}
              type="button"
              aria-expanded={part === item.id}
              onClick={() => setPart((prev) => (prev === item.id ? null : item.id))}
              data-testid={`bot-settings-link-${item.id}`}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1.5 rounded-md text-[0.8125rem] transition-colors [&_svg]:size-3.5 [&_svg]:shrink-0",
                part === item.id
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>
        <div ref={partRef} className="flex scroll-mt-4 flex-col gap-8 empty:hidden">
          {part === "telegram" ? <BotTelegramSection bot={bot} /> : null}
          {part === "schedules" ? <BotSchedulesSection bot={bot} /> : null}
        </div>
      </div>

      <div className="border-t border-border/60 pt-5 pb-2">
        <BotDeleteRow bot={bot} />
      </div>
    </div>
  );
}

export function BotSettingsSheet(props: {
  readonly bot: BotProfile | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialPart?: BotSettingsPart | null;
}) {
  return (
    <Sheet open={props.open && props.bot !== null} onOpenChange={props.onOpenChange}>
      <SheetPopup side="right" className="max-w-[34rem]" data-testid="bot-settings-sheet">
        <SheetPanel className="pt-6">
          <SheetTitle className="sr-only">
            {props.bot ? `${props.bot.name} settings` : "Bot settings"}
          </SheetTitle>
          {props.bot ? (
            <BotSettingsBody
              key={props.bot.id}
              bot={props.bot}
              initialPart={props.initialPart ?? null}
              onClose={() => props.onOpenChange(false)}
            />
          ) : null}
        </SheetPanel>
      </SheetPopup>
    </Sheet>
  );
}
