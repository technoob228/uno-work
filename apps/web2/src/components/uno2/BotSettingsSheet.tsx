/**
 * A bot's settings: a spacious wide slide-over panel on the right (leaving the
 * conversation partially visible on the left) organized into four focused tabs:
 *
 * 1. **Role & AI** (`role`) — basic instructions (no skills), two-step Model +
 *    Reasoning pickers with provider icons, Shortcut right at hand, and Delete.
 * 2. **Access** (`access`) — permissions for Projects (auto-synced via Uno
 *    cloud), all account & custom Connectors (multi-account ready), and
 *    persistent Computers (with drill-in to each computer's settings + return).
 * 3. **Connections** (`connections`) — Telegram (with group chats & who can
 *    message) and upcoming external channels like Slack.
 * 4. **Schedules** (`schedules`) — recurring cloud tasks.
 *
 * Opening the panel writes nothing. `/bots/$botId/settings?tab=…` opens the
 * conversation with this panel open on the requested tab.
 *
 * @module components/uno2/BotSettingsSheet
 */
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { botErrorText as errorText } from "../../uno2/botErrorText";
import type { BotProfile } from "../../uno2/types";
import { useBotMutations } from "../../uno2/useUno2Data";
import { Sheet, SheetPanel, SheetPopup, SheetTitle } from "../ui/sheet";
import { toastManager } from "../ui/toast";
import { BotFacePicker } from "./BotFacePicker";
import { normalizeBotName } from "./botProfile.logic";
import { BotDeleteRow, BotKnowledgeField } from "./BotSettingsAdvanced";
import {
  BotComputersSection,
  BotConnectorsSection,
  BotModelsSection,
  BotProjectsSection,
} from "./BotSettingsChoices";
import { BotConnectionsSection, BotSchedulesSection } from "./BotSettingsSections";
import { BOT_SETTINGS_TABS, type BotSettingsSectionTab } from "./BotSettingsView";
import { BotShortcutSlot } from "./BotShortcutSlot";
import { WhoAsks } from "./team/TeamRules";
import { SegmentedTabs } from "./unifiedSettingsLayout";
import { BotMonogram } from "./uno2Layout";

/** Accepted initial tab identifiers (`telegram` aliases to `connections`, `team` to its side of `access`). */
export type BotSettingsPart = BotSettingsSectionTab | "telegram" | "team";

function resolveInitialTab(part: BotSettingsPart | null | undefined): BotSettingsSectionTab {
  if (part === "telegram" || part === "connections") return "connections";
  if (part === "access" || part === "team") return "access";
  if (part === "schedules") return "schedules";
  return "role";
}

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

/** Tabbed settings content (also rendered directly by unit tests). */
export function BotSettingsBody(props: {
  readonly bot: BotProfile;
  readonly initialPart?: BotSettingsPart | null;
  readonly onClose?: (() => void) | undefined;
}) {
  const { bot } = props;
  const [tab, setTab] = useState<BotSettingsSectionTab>(() => resolveInitialTab(props.initialPart));

  useEffect(() => {
    if (props.initialPart) {
      setTab(resolveInitialTab(props.initialPart));
    }
  }, [props.initialPart]);

  return (
    <div className="flex flex-col gap-6" data-testid="bot-settings-view">
      <div className="flex flex-col gap-4 border-b border-border/60 pb-4">
        <BotIdentity bot={bot} />
        <SegmentedTabs
          label="Bot settings sections"
          testId="bot-settings-tabs"
          value={tab}
          onChange={setTab}
          tabs={BOT_SETTINGS_TABS}
        />
      </div>

      {tab === "role" ? (
        <div className="flex flex-col gap-7" data-testid="bot-settings-tab-role">
          <BotModelsSection bot={bot} />
          <BotShortcutSlot bot={bot} />
          <BotKnowledgeField bot={bot} defaultOpen onOnboardingRestarted={props.onClose} />
          <div className="border-t border-border/60 pt-5 pb-2">
            <BotDeleteRow bot={bot} />
          </div>
        </div>
      ) : null}

      {tab === "access" ? (
        <div className="flex flex-col gap-7" data-testid="bot-settings-tab-access">
          <p className="px-1 text-xs text-muted-foreground">
            Permissions for {bot.name}: choose which projects, connectors, and computers it can work
            with.
          </p>
          <WhoAsks bot={bot} team={props.initialPart === "team"}>
            <BotProjectsSection bot={bot} />
            <BotConnectorsSection bot={bot} />
            <BotComputersSection bot={bot} onNavigateAway={props.onClose} />
          </WhoAsks>
        </div>
      ) : null}

      {tab === "connections" ? (
        <div className="flex flex-col gap-7" data-testid="bot-settings-tab-connections">
          <BotConnectionsSection bot={bot} />
        </div>
      ) : null}

      {tab === "schedules" ? (
        <div className="flex flex-col gap-7" data-testid="bot-settings-tab-schedules">
          <BotSchedulesSection bot={bot} />
        </div>
      ) : null}
    </div>
  );
}

const MENU_DISMISS_GUARD_MS = 180;

export function BotSettingsSheet(props: {
  readonly bot: BotProfile | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialPart?: BotSettingsPart | null;
}) {
  const effectiveOpen = props.open && props.bot !== null;
  const openedAtRef = useRef(0);

  useEffect(() => {
    if (effectiveOpen) {
      openedAtRef.current = performance.now();
    }
  }, [effectiveOpen]);

  const handleOpenChange = (
    nextOpen: boolean,
    eventDetails?: { readonly reason?: string | undefined },
  ) => {
    if (
      !nextOpen &&
      (eventDetails?.reason === "outside-press" || eventDetails?.reason === "focus-out") &&
      performance.now() - openedAtRef.current < MENU_DISMISS_GUARD_MS
    ) {
      return;
    }
    props.onOpenChange(nextOpen);
  };

  return (
    <Sheet open={effectiveOpen} onOpenChange={handleOpenChange}>
      <SheetPopup
        side="right"
        className="w-[min(46rem,82vw)] max-w-none max-sm:col-span-full max-sm:w-full max-sm:border-s-0"
        data-testid="bot-settings-sheet"
      >
        <SheetPanel className="px-6 pt-6 pb-8 max-sm:px-4">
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
