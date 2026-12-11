/**
 * Bot Settings tabs that read from other services: Schedules (cloud timers),
 * Connectors (the account's Gmail / Drive / Notion / GitHub, switched on per
 * bot), Telegram (connect a BotFather token, test, disconnect — next to the
 * old bot that keeps running in parallel) and Memory.
 *
 * @module components/uno2/BotSettingsSections
 */
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, PlusIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotProfile } from "../../uno2/types";
import {
  connectorName,
  KNOWN_CONNECTORS,
  uno2QueryKeys,
  useBotMutations,
  useBotSchedules,
  useWorkConnectors,
} from "../../uno2/useUno2Data";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { BotMemoryList } from "./BotMemoryDrawer";
import { NewScheduleDialog, ScheduleRow } from "./BotSchedules";
import {
  BOTFATHER_URL,
  checkTelegramForm,
  describeTelegramCheck,
  normalizeTelegramUsername,
  telegramBotLink,
  telegramConnectPatch,
  telegramDisconnectPatch,
  telegramLegacyText,
  telegramStatusText,
} from "./botTelegram.logic";
import {
  CALM_SWITCH_CLASS,
  PrimaryButton,
  QUIET_BUTTON_CLASS,
  QuietButton,
  StatusDot,
  TextAction,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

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
  const { bot } = props;
  const telegram = bot.telegram;
  const connected = telegram?.connected === true;
  const queryClient = useQueryClient();
  const { updateBot } = useBotMutations();
  const [editing, setEditing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [testing, setTesting] = useState(false);
  const status = telegramStatusText(bot);
  const legacy = telegramLegacyText(telegram);
  const botLink = telegramBotLink(telegram?.username);
  const username = telegram?.username ? normalizeTelegramUsername(telegram.username) : null;

  // A fresh read from the bot service: is it there, and does it still hold the binding?
  const testConnection = async () => {
    setTesting(true);
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: uno2QueryKeys.bots,
        queryFn: () => getSharedFluidBotsClient().listBots(),
        staleTime: 0,
      });
      const result = describeTelegramCheck(
        fresh.find((item) => item.id === bot.id),
        bot.name,
      );
      toastManager.add({
        type: result.tone === "ok" ? "success" : result.tone === "attention" ? "warning" : "error",
        title: result.title,
        description: result.description,
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Can't reach the bot service",
        description: errorText(error),
      });
    } finally {
      setTesting(false);
    }
  };

  const disconnect = async () => {
    try {
      await updateBot.mutateAsync({ botId: bot.id, patch: telegramDisconnectPatch(telegram) });
      setConfirmDisconnect(false);
      setEditing(false);
      toastManager.add({ type: "success", title: `Telegram disconnected from ${bot.name}` });
    } catch (error) {
      toastManager.add({ type: "error", title: "Not disconnected", description: errorText(error) });
    }
  };

  return (
    <div className="flex flex-col gap-9" data-testid="bot-settings-telegram">
      <Uno2Section label="Telegram">
        <Uno2Row
          leading={
            <StatusDot tone={connected ? (telegram?.chat_id ? "ok" : "attention") : "off"} />
          }
          title={status.title}
          description={status.description}
          testId="bot-telegram-status"
        />
        {legacy ? (
          <Uno2Row
            leading={<StatusDot tone="ok" />}
            title={legacy.title}
            description={legacy.description}
            testId="bot-telegram-legacy"
          />
        ) : null}
        {connected ? (
          confirmDisconnect ? (
            <div
              className="flex items-center justify-between gap-4 px-5 py-3"
              data-testid="bot-telegram-confirm-disconnect"
            >
              <p className="text-[13px] text-foreground">Disconnect Telegram from {bot.name}?</p>
              <div className="flex items-center gap-3">
                <TextAction onClick={() => setConfirmDisconnect(false)}>Cancel</TextAction>
                <TextAction
                  disabled={updateBot.isPending}
                  onClick={() => void disconnect()}
                  className="text-destructive hover:text-destructive"
                  data-testid="bot-telegram-disconnect-confirm"
                >
                  Disconnect
                </TextAction>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2 px-5 py-3">
              {botLink ? (
                <a
                  href={botLink}
                  target="_blank"
                  rel="noreferrer"
                  className={QUIET_BUTTON_CLASS}
                  data-testid="bot-telegram-open"
                >
                  Open {username}
                  <ArrowUpRightIcon />
                </a>
              ) : null}
              <QuietButton
                disabled={testing}
                onClick={() => void testConnection()}
                data-testid="bot-telegram-test"
              >
                {testing ? "Testing…" : "Test connection"}
              </QuietButton>
              <QuietButton
                aria-pressed={editing}
                onClick={() => setEditing((value) => !value)}
                data-testid="bot-telegram-edit"
              >
                Update token
              </QuietButton>
              <TextAction
                onClick={() => setConfirmDisconnect(true)}
                className="ml-auto"
                data-testid="bot-telegram-disconnect"
              >
                Disconnect
              </TextAction>
            </div>
          )
        ) : null}
      </Uno2Section>
      {!connected || editing ? (
        <TelegramConnectForm
          bot={bot}
          connected={connected}
          onDone={() => setEditing(false)}
          {...(connected ? { onCancel: () => setEditing(false) } : {})}
        />
      ) : null}
    </div>
  );
}

function TelegramConnectForm(props: {
  readonly bot: BotProfile;
  readonly connected: boolean;
  readonly onDone: () => void;
  readonly onCancel?: () => void;
}) {
  const { bot, connected } = props;
  const telegram = bot.telegram;
  const { updateBot } = useBotMutations();
  const [token, setToken] = useState("");
  const [username, setUsername] = useState(connected ? (telegram?.username ?? "") : "");
  const [chatId, setChatId] = useState(connected ? (telegram?.chat_id ?? "") : "");
  const [problem, setProblem] = useState<{ field: string; error: string } | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const check = checkTelegramForm({ token, username, chatId }, { tokenRequired: !connected });
    if (!check.ok) {
      setProblem({ field: check.field, error: check.error });
      return;
    }
    setProblem(null);
    try {
      const saved = await updateBot.mutateAsync({
        botId: bot.id,
        patch: telegramConnectPatch(telegram, check.value),
      });
      setToken("");
      const savedName = saved.telegram?.username
        ? normalizeTelegramUsername(saved.telegram.username)
        : check.value.username;
      toastManager.add({
        type: "success",
        title: connected ? "Telegram updated" : "Telegram connected",
        ...(saved.telegram?.chat_id || check.value.chatId
          ? {}
          : { description: `Send /start to ${savedName ?? "your bot"} to link your chat.` }),
      });
      props.onDone();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Telegram not connected",
        description: errorText(error),
      });
    }
  };

  const fieldError = (field: string) =>
    problem?.field === field ? (
      <span className="text-xs font-normal text-destructive" role="alert">
        {problem.error}
      </span>
    ) : null;

  return (
    <Uno2Section
      label={connected ? "Update token" : "Connect a Telegram bot"}
      testId="bot-telegram-form"
      aside={
        <a
          href={BOTFATHER_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 transition-colors hover:text-foreground [&_svg]:size-3"
          data-testid="bot-telegram-botfather"
        >
          Open @BotFather
          <ArrowUpRightIcon />
        </a>
      }
    >
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-4 p-5">
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          Bot token
          <Input
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder={connected ? "Leave empty to keep the current token" : "123456789:AAE…"}
            aria-invalid={problem?.field === "token" || undefined}
            className="font-mono"
            data-testid="bot-telegram-token"
          />
          {fieldError("token")}
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          <span>
            Bot username <span className="font-normal text-muted-foreground">optional</span>
          </span>
          <Input
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            onBlur={() => {
              const normalized = normalizeTelegramUsername(username);
              if (normalized) setUsername(normalized);
            }}
            placeholder="@cooper_v2_bot"
            aria-invalid={problem?.field === "username" || undefined}
            data-testid="bot-telegram-username"
          />
          {fieldError("username")}
        </label>
        <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
          <span>
            Telegram chat ID{" "}
            <span className="font-normal text-muted-foreground">
              optional · auto-links on first /start
            </span>
          </span>
          <Input
            inputMode="numeric"
            value={chatId}
            onChange={(event) => setChatId(event.target.value)}
            placeholder="123456789"
            aria-invalid={problem?.field === "chatId" || undefined}
            data-testid="bot-telegram-chat-id"
          />
          {fieldError("chatId")}
        </label>
        <div className="flex items-center justify-end gap-3">
          {props.onCancel ? <TextAction onClick={props.onCancel}>Cancel</TextAction> : null}
          <PrimaryButton
            type="submit"
            disabled={updateBot.isPending || (!connected && !token.trim())}
            data-testid="bot-telegram-connect"
          >
            {updateBot.isPending ? "Saving…" : connected ? "Save" : "Connect Telegram"}
          </PrimaryButton>
        </div>
      </form>
    </Uno2Section>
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
