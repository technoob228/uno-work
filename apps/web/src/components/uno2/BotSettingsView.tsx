/**
 * Bot Settings (`/bots/$botId/settings`) — one screen, no tabs (Misha 14.12:
 * "not a developer form"). On top its face (click to change) and its name
 * (edited in place); then five choices, each a pick from what is there and
 * saved at once: Role, Projects, How it works, Can run things on, Can use
 * (`BotSettingsChoices.tsx`). Below, quiet links open Telegram, Schedules
 * or Memory on this same screen; everything typed by hand is in Advanced
 * (`BotSettingsAdvanced.tsx`).
 *
 * `?tab=` is still read so old links land well: `telegram`, `schedules` and
 * `memory` open that part; `access` (and the older `computers`,
 * `connectors`) is the main screen, where computers and connectors now are.
 *
 * @module components/uno2/BotSettingsView
 */
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import { useBotMutations, useFluidBots } from "../../uno2/useUno2Data";
import { toastManager } from "../ui/toast";
import { BotAdvancedSection } from "./BotSettingsAdvanced";
import {
  BotCanUseSection,
  BotProjectsSection,
  BotRoleSection,
  BotRoutingSection,
  BotRunOnSection,
} from "./BotSettingsChoices";
import { BotFacePicker } from "./BotFacePicker";
import { BotMemorySection, BotSchedulesSection, BotTelegramSection } from "./BotSettingsSections";
import { BotMonogram, Uno2Page } from "./uno2Layout";

export const BOT_SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "telegram", label: "Telegram" },
  { id: "schedules", label: "Schedules" },
  { id: "access", label: "Connectors & Computers" },
  { id: "memory", label: "Memory" },
] as const;

export type BotSettingsTab = (typeof BOT_SETTINGS_TABS)[number]["id"];

/** Tabs that were merged into Connectors & Computers. */
const MERGED_TABS: ReadonlyMap<string, BotSettingsTab> = new Map([
  ["computers", "access"],
  ["connectors", "access"],
]);

export function parseBotSettingsTab(value: unknown): BotSettingsTab {
  if (typeof value !== "string") return "general";
  const merged = MERGED_TABS.get(value);
  if (merged) return merged;
  return BOT_SETTINGS_TABS.some((tab) => tab.id === value) ? (value as BotSettingsTab) : "general";
}

/** The parts the quiet links open on the same screen. */
type BotSettingsExtra = "telegram" | "schedules" | "memory";

const EXTRAS: readonly { readonly id: BotSettingsExtra; readonly label: string }[] = [
  { id: "telegram", label: "Telegram" },
  { id: "schedules", label: "Schedules" },
  { id: "memory", label: "Memory" },
];

const extraOf = (tab: BotSettingsTab): BotSettingsExtra | null =>
  tab === "telegram" || tab === "schedules" || tab === "memory" ? tab : null;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

function BotIdentity(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const { updateBot } = useBotMutations();
  const [name, setName] = useState(bot.name);
  const [faceOpen, setFaceOpen] = useState(false);

  useEffect(() => setName(bot.name), [bot.name]);

  const saveName = async () => {
    const next = name.trim();
    if (!next) {
      setName(bot.name);
      return;
    }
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
      setName(bot.name);
      event.currentTarget.blur();
    }
  };

  return (
    <div className="flex items-center gap-3.5" data-testid="bot-settings-identity">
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
        className="min-w-0 flex-1 rounded-md bg-transparent px-1 text-xl font-semibold tracking-[-0.01em] text-foreground outline-none hover:bg-muted/40 focus:bg-muted/40"
      />
      <BotFacePicker bot={bot} open={faceOpen} onOpenChange={setFaceOpen} />
    </div>
  );
}

function BotSettingsScreen(props: { readonly bot: BotProfile; readonly tab: BotSettingsTab }) {
  const { bot } = props;
  const [extra, setExtra] = useState<BotSettingsExtra | null>(() => extraOf(props.tab));
  useEffect(() => setExtra(extraOf(props.tab)), [props.tab]);
  const extraRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (extra === null) return;
    // After the part has rendered (and its data may still be loading): bring its top in.
    const frame = requestAnimationFrame(() =>
      extraRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [extra]);

  return (
    <>
      <BotRoleSection bot={bot} />
      <BotProjectsSection bot={bot} />
      <BotRoutingSection bot={bot} />
      <BotRunOnSection bot={bot} />
      <BotCanUseSection bot={bot} />

      <nav className="flex items-center gap-1 px-1 text-[13px]" aria-label="More settings">
        {EXTRAS.map((item, index) => (
          <span key={item.id} className="flex items-center gap-1">
            {index > 0 ? <span className="text-muted-foreground/50">·</span> : null}
            <button
              type="button"
              aria-expanded={extra === item.id}
              onClick={() => setExtra((prev) => (prev === item.id ? null : item.id))}
              data-testid={`bot-settings-link-${item.id}`}
              className={cn(
                "cursor-pointer rounded-md px-1 transition-colors",
                extra === item.id
                  ? "font-medium text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {item.label}
            </button>
          </span>
        ))}
      </nav>
      {/* The opened part comes into view: it sits below the fold on most screens. */}
      <div ref={extraRef} className="flex flex-col gap-9 empty:hidden scroll-mt-4">
        {extra === "telegram" ? <BotTelegramSection bot={bot} /> : null}
        {extra === "schedules" ? <BotSchedulesSection bot={bot} /> : null}
        {extra === "memory" ? <BotMemorySection bot={bot} /> : null}
      </div>

      <BotAdvancedSection bot={bot} />
    </>
  );
}

export function BotSettingsView(props: { readonly botId: string; readonly tab: BotSettingsTab }) {
  const navigate = useNavigate();
  const { bots, isLoading } = useFluidBots();
  const bot = bots.find((item) => item.id === props.botId) ?? null;

  return (
    <Uno2Page testId="bot-settings-view" width="wide">
      <div className="flex flex-col gap-4">
        <Link
          to="/bots/$botId"
          params={{ botId: props.botId }}
          className="inline-flex w-fit items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground"
          data-testid="bot-settings-back"
        >
          <ArrowLeftIcon className="size-3.5" />
          Back to {bot?.name ?? "the bot"}
        </Link>
        {bot ? (
          <BotIdentity bot={bot} />
        ) : (
          <h1 className="text-xl font-semibold tracking-[-0.01em] text-foreground">Bot settings</h1>
        )}
      </div>
      {isLoading ? null : !bot ? (
        <>
          <p className="text-[15px] text-muted-foreground">This bot doesn't exist anymore.</p>
          <button
            type="button"
            onClick={() => void navigate({ to: "/bots" })}
            className="w-fit cursor-pointer text-[13px] text-muted-foreground hover:text-foreground"
          >
            All bots
          </button>
        </>
      ) : (
        <BotSettingsScreen bot={bot} tab={props.tab} />
      )}
    </Uno2Page>
  );
}
