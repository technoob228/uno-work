/**
 * Bot Settings tabs that read from other services: Schedules (cloud timers),
 * Connectors (the account's Gmail / Drive / Notion / GitHub, switched on per
 * bot), Telegram (parallel mode with the old bot) and Memory.
 *
 * @module components/uno2/BotSettingsSections
 */
import { Link } from "@tanstack/react-router";
import { PlusIcon } from "lucide-react";
import { useState } from "react";

import type { BotProfile } from "../../uno2/types";
import {
  connectorName,
  KNOWN_CONNECTORS,
  useBotMutations,
  useBotSchedules,
  useWorkConnectors,
} from "../../uno2/useUno2Data";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { BotMemoryList } from "./BotMemoryDrawer";
import { NewScheduleDialog, ScheduleRow } from "./BotSchedules";
import { CALM_SWITCH_CLASS, StatusDot, TextAction, Uno2Row, Uno2Section } from "./uno2Layout";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function BotSchedulesSection(props: { readonly bot: BotProfile }) {
  const schedulesQuery = useBotSchedules(props.bot.id);
  const [open, setOpen] = useState(false);
  const schedules = schedulesQuery.data ?? [];
  return (
    <>
      <Uno2Section
        label="Schedules"
        testId="bot-settings-schedules"
        aside={
          <TextAction onClick={() => setOpen(true)} data-testid="bot-settings-new-schedule">
            <PlusIcon />
            New schedule
          </TextAction>
        }
      >
        {schedulesQuery.isLoading ? (
          <p className="px-5 py-3.5 text-[13px] text-muted-foreground">Loading…</p>
        ) : schedules.length === 0 ? (
          <p className="px-5 py-3.5 text-[13px] text-muted-foreground">
            Nothing scheduled. {props.bot.name} can also set one up when you ask in chat.
          </p>
        ) : (
          schedules.map((schedule) => (
            <ScheduleRow key={schedule.id} schedule={schedule} botId={props.bot.id} />
          ))
        )}
      </Uno2Section>
      {open ? <NewScheduleDialog open onOpenChange={setOpen} bot={props.bot} /> : null}
    </>
  );
}

export function BotConnectorsSection(props: { readonly bot: BotProfile }) {
  const { connectors, isLoading } = useWorkConnectors();
  const { updateBot } = useBotMutations();
  const enabled = new Set(props.bot.connectors ?? []);
  const providers = [...new Set([...KNOWN_CONNECTORS, ...connectors.map((item) => item.provider)])];

  const toggle = async (provider: string, on: boolean) => {
    const next = on ? [...enabled, provider] : [...enabled].filter((item) => item !== provider);
    try {
      await updateBot.mutateAsync({ botId: props.bot.id, patch: { connectors: next } });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not saved", description: errorText(error) });
    }
  };

  return (
    <Uno2Section
      label="Connectors"
      testId="bot-settings-connectors"
      aside={
        <Link
          to="/settings/connectors"
          className="text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          Manage accounts
        </Link>
      }
    >
      {providers.map((provider) => {
        const account = connectors.find((item) => item.provider === provider);
        const linked = account?.connected ?? false;
        return (
          <Uno2Row
            key={provider}
            testId={`bot-connector-${provider}`}
            title={account?.name ?? connectorName(provider)}
            description={
              isLoading
                ? "Checking…"
                : linked
                  ? (account?.account ?? "Connected to your account")
                  : "Not connected to your account yet"
            }
            trailing={
              <Switch
                checked={enabled.has(provider)}
                aria-label={`${props.bot.name} may use ${connectorName(provider)}`}
                disabled={updateBot.isPending}
                onCheckedChange={(checked) => void toggle(provider, Boolean(checked))}
                className={CALM_SWITCH_CLASS}
              />
            }
          />
        );
      })}
    </Uno2Section>
  );
}

export function BotTelegramSection(props: { readonly bot: BotProfile }) {
  const telegram = props.bot.telegram;
  const legacy = telegram?.legacy_username;
  return (
    <div className="flex flex-col gap-9" data-testid="bot-settings-telegram">
      <Uno2Section label="Telegram">
        <Uno2Row
          leading={<StatusDot tone={telegram?.connected ? "ok" : "off"} />}
          title={
            telegram?.connected
              ? `Connected as ${telegram.username ?? "a Telegram bot"}`
              : "Not connected"
          }
          description={
            telegram?.connected
              ? "Messages there and here are one conversation."
              : `${props.bot.name} answers here, in Uno Work.`
          }
        />
        {legacy ? (
          <Uno2Row
            leading={<StatusDot tone="ok" />}
            title={`${legacy} keeps running`}
            description={`The old bot still answers in Telegram${
              telegram?.legacy_host ? ` from ${telegram.legacy_host}` : ""
            }. Both run side by side until you decide to switch over.`}
            testId="bot-telegram-legacy"
          />
        ) : null}
      </Uno2Section>
      {!telegram?.connected ? (
        <Uno2Section label="Give it its own Telegram bot">
          <ol className="flex list-decimal flex-col gap-1.5 px-5 py-4 ps-10 text-[13px] leading-relaxed text-foreground/85">
            <li>In Telegram, open @BotFather and send /newbot.</li>
            <li>Pick a name and a username ending in “bot”.</li>
            <li>Keep the token it gives you — you'll paste it here when switching over.</li>
          </ol>
        </Uno2Section>
      ) : null}
    </div>
  );
}

export function BotMemorySection(props: { readonly bot: BotProfile }) {
  return (
    <BotMemoryList
      botId={props.bot.id}
      botName={props.bot.name}
      projects={props.bot.projects}
      showDistill
    />
  );
}
