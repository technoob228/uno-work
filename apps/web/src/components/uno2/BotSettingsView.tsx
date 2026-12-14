/**
 * Bot Settings (`/bots/$botId/settings?tab=…`) — one calm page per bot with a
 * quiet five-tab strip: General, Telegram, Schedules, Connectors & Computers,
 * Memory. Every change saves to the bot service at once or with one Save.
 * Old links (`?tab=computers`, `?tab=connectors`) land on Connectors & Computers.
 *
 * @module components/uno2/BotSettingsView
 */
import { Link, useNavigate } from "@tanstack/react-router";
import { ArrowLeftIcon } from "lucide-react";
import { type FormEvent, useEffect, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile } from "../../uno2/types";
import {
  BUILTIN_HANDS,
  handIdForComputer,
  useBotMutations,
  useConnectedComputers,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { friendlyModelLabel } from "./BotTaskTrace";
import {
  BotConnectorsSection,
  BotMemorySection,
  BotSchedulesSection,
  BotTelegramSection,
} from "./BotSettingsSections";
import {
  CALM_SWITCH_CLASS,
  PrimaryButton,
  TextAction,
  Uno2Page,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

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

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const TIER_LABEL: Readonly<Record<string, string>> = {
  voice: "Quick reply",
  coder: "Fast",
  deep: "Thorough",
};

const splitList = (text: string, separator: RegExp) =>
  text
    .split(separator)
    .map((item) => item.trim())
    .filter(Boolean);

function GeneralTab(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const navigate = useNavigate();
  const { updateBot, deleteBot } = useBotMutations();
  const [name, setName] = useState(bot.name);
  const [role, setRole] = useState(bot.role);
  const [character, setCharacter] = useState(bot.character ?? "");
  const [duties, setDuties] = useState((bot.duties ?? []).join("\n"));
  const [projects, setProjects] = useState(bot.projects.join(", "));
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    setName(bot.name);
    setRole(bot.role);
    setCharacter(bot.character ?? "");
    setDuties((bot.duties ?? []).join("\n"));
    setProjects(bot.projects.join(", "));
  }, [bot]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      await updateBot.mutateAsync({
        botId: bot.id,
        patch: {
          name: name.trim(),
          role: role.trim(),
          character: character.trim(),
          duties: splitList(duties, /\n/),
          projects: splitList(projects, /,/),
        },
      });
      toastManager.add({ type: "success", title: "Saved" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  const remove = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    try {
      await deleteBot.mutateAsync(bot.id);
      toastManager.add({ type: "success", title: `${bot.name} deleted` });
      void navigate({ to: "/bots" });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not deleted", description: errorText(error) });
    }
  };

  return (
    <>
      <form
        onSubmit={(event) => void save(event)}
        className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5"
        data-testid="bot-settings-general"
      >
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          Name
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          What it does
          <Textarea value={role} onChange={(event) => setRole(event.target.value)} rows={3} />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          <span>
            Character <span className="font-normal text-muted-foreground">how it talks</span>
          </span>
          <Input
            value={character}
            onChange={(event) => setCharacter(event.target.value)}
            placeholder="Direct · Brief · Nerdy"
          />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          <span>
            Duties <span className="font-normal text-muted-foreground">one per line</span>
          </span>
          <Textarea value={duties} onChange={(event) => setDuties(event.target.value)} rows={3} />
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          <span>
            Projects <span className="font-normal text-muted-foreground">comma-separated</span>
          </span>
          <Input value={projects} onChange={(event) => setProjects(event.target.value)} />
        </label>
        <div className="flex justify-end">
          <PrimaryButton type="submit" disabled={updateBot.isPending || !name.trim()}>
            {updateBot.isPending ? "Saving…" : "Save"}
          </PrimaryButton>
        </div>
      </form>
      <div className="flex items-center justify-between gap-4 px-1">
        <p className="text-[13px] text-muted-foreground">
          {confirmDelete
            ? `Delete ${bot.name} with its conversation and memory?`
            : "Deleting removes the conversation and memory."}
        </p>
        <div className="flex items-center gap-3">
          {confirmDelete ? (
            <TextAction onClick={() => setConfirmDelete(false)}>Cancel</TextAction>
          ) : null}
          <TextAction
            disabled={deleteBot.isPending}
            onClick={() => void remove()}
            data-testid="bot-settings-delete"
            className={confirmDelete ? "text-destructive hover:text-destructive" : undefined}
          >
            {confirmDelete ? "Delete" : "Delete bot"}
          </TextAction>
        </div>
      </div>
    </>
  );
}

function AccessTab(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const computers = useConnectedComputers();
  const { updateBot } = useBotMutations();
  const allowAll = bot.allowed_computers.includes("*");
  const hands = useMemo(
    () => [
      ...BUILTIN_HANDS,
      ...computers.map((comp) => ({ id: handIdForComputer(comp), label: comp.name })),
    ],
    [computers],
  );
  const defaultHand = bot.default_hand ?? "ephemeral";

  const save = async (patch: Parameters<typeof updateBot.mutateAsync>[0]["patch"]) => {
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  const toggleComputer = (handId: string, on: boolean) => {
    const current = allowAll ? [] : bot.allowed_computers;
    const next = on ? [...new Set([...current, handId])] : current.filter((id) => id !== handId);
    void save({ allowed_computers: next });
  };

  return (
    <>
      <BotConnectorsSection bot={bot} />
      <Uno2Section label="Where tasks run" testId="bot-settings-computers">
        <Uno2Row
          title="By default"
          description="Unless a task needs a specific computer."
          trailing={
            <select
              aria-label="Default place for tasks"
              value={hands.some((hand) => hand.id === defaultHand) ? defaultHand : "ephemeral"}
              onChange={(event) => void save({ default_hand: event.target.value })}
              className="h-8 max-w-48 rounded-lg border border-border bg-background px-2 text-[13px] text-foreground outline-none"
              data-testid="bot-default-hand"
            >
              {hands.map((hand) => (
                <option key={hand.id} value={hand.id}>
                  {hand.label}
                </option>
              ))}
            </select>
          }
        />
        <Uno2Row
          title="Any connected computer"
          description="Turn off to pick computers one by one."
          trailing={
            <Switch
              checked={allowAll}
              aria-label="Any connected computer"
              onCheckedChange={(checked) =>
                void save({
                  allowed_computers: checked ? ["*"] : computers.map(handIdForComputer),
                })
              }
              className={CALM_SWITCH_CLASS}
            />
          }
        />
        {!allowAll
          ? computers.map((comp) => {
              const handId = handIdForComputer(comp);
              return (
                <Uno2Row
                  key={comp.id}
                  title={comp.name}
                  description={comp.detail}
                  trailing={
                    <Switch
                      checked={bot.allowed_computers.includes(handId)}
                      aria-label={`${bot.name} may use ${comp.name}`}
                      onCheckedChange={(checked) => toggleComputer(handId, Boolean(checked))}
                      className={CALM_SWITCH_CLASS}
                    />
                  }
                />
              );
            })
          : null}
      </Uno2Section>

      <Uno2Section
        label="AI"
        aside={
          <Link to="/settings/ai" className="transition-colors hover:text-foreground">
            Your AI accounts
          </Link>
        }
      >
        <Uno2Row
          title="Background tasks"
          description="Fast for quick changes, Thorough for careful work."
          trailing={
            <div className="flex rounded-lg border border-border p-0.5">
              {(["coder", "deep"] as const).map((tier) => (
                <button
                  key={tier}
                  type="button"
                  aria-pressed={bot.model_roles.worker === tier}
                  onClick={() => void save({ worker_tier: tier })}
                  className={cn(
                    "h-7 cursor-pointer rounded-md px-2.5 text-[13px] transition-colors",
                    bot.model_roles.worker === tier
                      ? "bg-muted font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {TIER_LABEL[tier]}
                </button>
              ))}
            </div>
          }
        />
        {(bot.routing_rules ?? []).map((rule) => {
          const modelName = friendlyModelLabel(rule.model);
          const tierName = TIER_LABEL[rule.tier] ?? rule.tier;
          return (
            <Uno2Row
              key={rule.task_type}
              title={rule.task_type}
              description={rule.note}
              trailing={
                <span className="text-[13px] text-muted-foreground">
                  {modelName ? `${modelName} · ${tierName}` : tierName}
                </span>
              }
            />
          );
        })}
      </Uno2Section>
    </>
  );
}

export function BotSettingsView(props: { readonly botId: string; readonly tab: BotSettingsTab }) {
  const navigate = useNavigate();
  const { bots, isLoading } = useFluidBots();
  const bot = bots.find((item) => item.id === props.botId) ?? null;

  const selectTab = (tab: BotSettingsTab) =>
    void navigate({
      to: "/bots/$botId/settings",
      params: { botId: props.botId },
      search: { tab },
      replace: true,
    });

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
        <h1 className="text-xl font-semibold tracking-[-0.01em] text-foreground">
          {bot ? `${bot.name} settings` : "Bot settings"}
        </h1>
        <div
          role="tablist"
          aria-label="Bot settings"
          className="flex gap-1 overflow-x-auto overflow-y-hidden border-b border-border [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {BOT_SETTINGS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={props.tab === tab.id}
              onClick={() => selectTab(tab.id)}
              data-testid={`bot-settings-tab-${tab.id}`}
              className={cn(
                "shrink-0 cursor-pointer border-b-2 px-2.5 pb-2 text-[13px] transition-colors",
                props.tab === tab.id
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? null : !bot ? (
        <p className="text-[15px] text-muted-foreground">This bot doesn't exist anymore.</p>
      ) : props.tab === "access" ? (
        <AccessTab bot={bot} />
      ) : props.tab === "schedules" ? (
        <BotSchedulesSection bot={bot} />
      ) : props.tab === "telegram" ? (
        <BotTelegramSection bot={bot} />
      ) : props.tab === "memory" ? (
        <BotMemorySection bot={bot} />
      ) : (
        <GeneralTab bot={bot} />
      )}
    </Uno2Page>
  );
}
