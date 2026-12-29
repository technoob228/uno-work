/**
 * Parts of a bot's Settings that read from other services, opened by the
 * quiet links under the five choices: Schedules (cloud timers), Telegram
 * (connect a BotFather token, test, disconnect — next to the old bot that
 * keeps running in parallel) and Memory.
 *
 * @module components/uno2/BotSettingsSections
 */
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpRightIcon, PlusIcon, Trash2Icon, UsersIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { botErrorText as errorText } from "../../uno2/botErrorText";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { getSharedFluidBotsClient } from "../../uno2/fluidBotsClient";
import type {
  BotProfile,
  BotTelegramDmPolicy,
  BotTelegramGroup,
  BotTelegramGroupMode,
} from "../../uno2/types";
import { uno2QueryKeys, useBotMutations, useBotSchedules } from "../../uno2/useUno2Data";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { parseTelegramChatId } from "../helper/telegramPageLogic";
import { useOptionalPreviewPaneActions } from "../preview/PreviewPaneContext";
import { BotMemoryList } from "./BotMemoryDrawer";
import { NewScheduleDialog, ScheduleRow } from "./BotSchedules";
import { TelegramLinkControls, useTelegramLinking } from "./BotTelegramLink";
import { talkPlaceKind } from "./talks/talks.logic";
import { useBotTalks } from "./talks/useBotTalks";
import { parseTeamPersonId } from "./team/team.logic";
import { SegmentedTabs } from "./unifiedSettingsLayout";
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
  PrimaryButton,
  QUIET_BUTTON_CLASS,
  QuietButton,
  StatusDot,
  TextAction,
  Uno2Row,
  Uno2Section,
} from "./uno2Layout";

export function BotSchedulesSection(props: { readonly bot: BotProfile }) {
  const schedulesQuery = useBotSchedules(props.bot.id);
  const [open, setOpen] = useState(false);
  const schedules = schedulesQuery.data ?? [];
  return (
    <>
      <Uno2Section
        label="Recurring"
        testId="bot-settings-schedules"
        aside={
          <TextAction onClick={() => setOpen(true)} data-testid="bot-settings-new-schedule">
            <PlusIcon />
            New recurring task
          </TextAction>
        }
      >
        {schedulesQuery.isLoading ? (
          <p className="px-5 py-3.5 text-[13px] text-muted-foreground">Loading…</p>
        ) : schedules.length === 0 ? (
          <p className="px-5 py-3.5 text-[13px] text-muted-foreground">
            Nothing recurring yet. {props.bot.name} can also set one up when you ask in chat.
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

export function BotTelegramSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const telegram = bot.telegram;
  const connected = telegram?.connected === true;
  const queryClient = useQueryClient();
  const { updateBot } = useBotMutations();
  const [editing, setEditing] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [testing, setTesting] = useState(false);
  const [usernameNeeded, setUsernameNeeded] = useState(false);
  const linking = useTelegramLinking(bot, () => {
    setUsernameNeeded(true);
    setEditing(true);
  });
  const closeForm = () => {
    setUsernameNeeded(false);
    setEditing(false);
  };
  const status = telegramStatusText(bot, linking.step);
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
        linking.step,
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
      closeForm();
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
              {!telegram?.chat_id || linking.url ? (
                <TelegramLinkControls linking={linking} linked={false} quiet={editing} />
              ) : null}
              {/* Without a chat it opens a bot that answers nobody: the link above comes first. */}
              {botLink && (telegram?.chat_id || linking.step === "start") ? (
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
                onClick={() => (editing ? closeForm() : setEditing(true))}
                data-testid="bot-telegram-edit"
              >
                Update token
              </QuietButton>
              {telegram?.chat_id && !linking.url ? (
                <TelegramLinkControls linking={linking} linked quiet />
              ) : null}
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
      {telegram?.token_missing ? null : !connected || editing ? (
        <TelegramConnectForm
          bot={bot}
          usernameNeeded={usernameNeeded}
          connected={connected}
          onDone={closeForm}
          {...(connected ? { onCancel: closeForm } : {})}
        />
      ) : null}
      {connected ? <TelegramGroupsAndAccessSection bot={bot} username={username} /> : null}
    </div>
  );
}

function TelegramGroupsAndAccessSection(props: {
  readonly bot: BotProfile;
  readonly username: string | null;
}) {
  const { bot } = props;
  const telegram = bot.telegram;
  const { updateBot } = useBotMutations();
  const dmPolicy: BotTelegramDmPolicy = telegram?.dm_policy ?? "owner";
  const groups = telegram?.groups ?? [];
  const [addingGroup, setAddingGroup] = useState(false);
  const [groupTitle, setGroupTitle] = useState("");
  const [groupChatId, setGroupChatId] = useState("");
  const [groupError, setGroupError] = useState<string | null>(null);

  const patchTelegram = async (patch: Partial<NonNullable<BotProfile["telegram"]>>) => {
    if (!telegram) return;
    try {
      await updateBot.mutateAsync({
        botId: bot.id,
        patch: { telegram: { ...telegram, ...patch } },
      });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Telegram setting not saved",
        description: errorText(error),
      });
    }
  };

  const toggleGroup = (chatId: string, enabled: boolean) => {
    const next = groups.map((g) => (g.chat_id === chatId ? { ...g, enabled } : g));
    void patchTelegram({ groups: next });
  };

  const setGroupMode = (chatId: string, mode: BotTelegramGroupMode) => {
    const next = groups.map((g) => (g.chat_id === chatId ? { ...g, mode } : g));
    void patchTelegram({ groups: next });
  };

  const removeGroup = (chatId: string) => {
    const next = groups.filter((g) => g.chat_id !== chatId);
    void patchTelegram({ groups: next });
  };

  const addGroup = async (event: FormEvent) => {
    event.preventDefault();
    const parsedId = parseTelegramChatId(groupChatId);
    if (!parsedId) {
      setGroupError("Group chat IDs are numbers, usually starting with -100…");
      return;
    }
    if (groups.some((g) => g.chat_id === parsedId)) {
      setGroupError("This group is already in the list.");
      return;
    }
    const nextGroup: BotTelegramGroup = {
      chat_id: parsedId,
      title: groupTitle.trim() || `Group ${parsedId}`,
      enabled: true,
      mode: "mentions",
    };
    setGroupError(null);
    await patchTelegram({ groups: [...groups, nextGroup] });
    setGroupTitle("");
    setGroupChatId("");
    setAddingGroup(false);
  };

  return (
    <div className="flex flex-col gap-6" data-testid="bot-telegram-access">
      <Uno2Section label="Who can message">
        <Uno2Row
          title="Direct messages"
          description={
            dmPolicy === "owner"
              ? "Only your linked Telegram account can chat with this bot."
              : "Anyone who finds this bot in Telegram can message it."
          }
          trailing={
            <SegmentedTabs
              label="Who can message"
              testId="bot-telegram-dm-policy"
              value={dmPolicy}
              onChange={(value) => void patchTelegram({ dm_policy: value })}
              tabs={[
                { id: "owner", label: "Only me" },
                { id: "anyone", label: "Everyone" },
              ]}
            />
          }
        />
      </Uno2Section>

      <Uno2Section
        label="Group chats"
        testId="bot-telegram-groups"
        aside={
          <TextAction
            onClick={() => setAddingGroup((v) => !v)}
            data-testid="bot-telegram-add-group"
          >
            <PlusIcon />
            Add group
          </TextAction>
        }
      >
        {groups.length === 0 ? (
          <div className="flex items-start gap-2.5 px-5 py-3.5 text-xs text-muted-foreground">
            <UsersIcon className="mt-0.5 size-3.5 shrink-0 opacity-70" />
            <p>
              No group chats yet. Add {props.username ?? "this bot"} to a Telegram group and it will
              appear here so you can choose which groups it works in.
            </p>
          </div>
        ) : (
          groups.map((group) => {
            const mode: BotTelegramGroupMode = group.mode ?? "mentions";
            return (
              <Uno2Row
                key={group.chat_id}
                testId={`bot-telegram-group-${group.chat_id}`}
                title={group.title}
                description={
                  group.enabled
                    ? mode === "all"
                      ? `ID ${group.chat_id} · Replies to all messages`
                      : `ID ${group.chat_id} · Replies when @mentioned`
                    : `ID ${group.chat_id} · Paused in this group`
                }
                trailing={
                  <div className="flex items-center gap-2.5">
                    {group.enabled ? (
                      <TextAction
                        disabled={updateBot.isPending}
                        onClick={() =>
                          setGroupMode(group.chat_id, mode === "mentions" ? "all" : "mentions")
                        }
                        className="text-xs text-muted-foreground hover:text-foreground"
                        data-testid={`bot-telegram-group-mode-${group.chat_id}`}
                      >
                        {mode === "all" ? "All messages" : "@mentions only"}
                      </TextAction>
                    ) : null}
                    <Switch
                      checked={group.enabled}
                      disabled={updateBot.isPending}
                      aria-label={`Allow ${group.title}`}
                      onCheckedChange={(checked) => toggleGroup(group.chat_id, Boolean(checked))}
                    />
                    <TextAction
                      aria-label={`Remove ${group.title}`}
                      onClick={() => removeGroup(group.chat_id)}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2Icon className="size-3.5" />
                    </TextAction>
                  </div>
                }
              />
            );
          })
        )}

        {addingGroup ? (
          <form
            onSubmit={(event) => void addGroup(event)}
            className="flex flex-col gap-3 border-t border-border/60 px-5 py-3.5"
            data-testid="bot-telegram-add-group-form"
          >
            <div className="grid gap-2.5 sm:grid-cols-2">
              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                Group name
                <Input
                  size="sm"
                  value={groupTitle}
                  onChange={(event) => setGroupTitle(event.target.value)}
                  placeholder="Product team"
                />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-foreground">
                Group chat ID
                <Input
                  size="sm"
                  value={groupChatId}
                  onChange={(event) => setGroupChatId(event.target.value)}
                  placeholder="-1001234567890"
                  className="font-mono"
                />
              </label>
            </div>
            {groupError ? (
              <p className="text-xs text-destructive" role="alert">
                {groupError}
              </p>
            ) : null}
            <div className="flex items-center justify-end gap-2">
              <TextAction
                onClick={() => {
                  setAddingGroup(false);
                  setGroupError(null);
                }}
              >
                Cancel
              </TextAction>
              <PrimaryButton type="submit" disabled={updateBot.isPending || !groupChatId.trim()}>
                Allow group
              </PrimaryButton>
            </div>
          </form>
        ) : null}
      </Uno2Section>
    </div>
  );
}

function BotDoincSection(props: { readonly bot: BotProfile }) {
  const { bot } = props;
  const navigate = useNavigate();
  const panel = useOptionalPreviewPaneActions();
  const talksData = useBotTalks(bot.id, false).data;
  const doincTalks = (talksData?.talks ?? []).filter(
    (talk) => talkPlaceKind(talk.place, talk.id) === "doinc",
  );
  const hasDoincPeople =
    (talksData?.team?.known ?? []).some((person) => parseTeamPersonId(person.id).place === "doinc") ||
    (bot.team?.people ?? []).some((person) => parseTeamPersonId(person.id).place === "doinc");

  if (doincTalks.length === 0 && !hasDoincPeople) return null;

  const channels = [...new Set(doincTalks.filter((talk) => !talk.direct).map((talk) => talk.title))];
  const summary =
    channels.length > 0
      ? `Active in ${channels.slice(0, 4).join(", ")}${channels.length > 4 ? ` +${channels.length - 4}` : ""} · Replies when @mentioned or in direct messages.`
      : "Replies when @mentioned or in direct messages.";
  const canConfigureTeam = talksData?.team?.known !== undefined || bot.team !== undefined;

  return (
    <Uno2Section label="DOINC" testId="bot-settings-doinc">
      <Uno2Row
        leading={<StatusDot tone="ok" />}
        title="Connected to DOINC"
        description={summary}
        testId="bot-doinc-status"
      />
      {panel || canConfigureTeam ? (
        <div className="flex flex-wrap items-center gap-2 px-5 py-3">
          {panel && doincTalks.length > 0 ? (
            <QuietButton
              onClick={() => {
                useBotReviewPanelStore
                  .getState()
                  .showTalks({ botId: bot.id, talkId: null, seq: null });
                panel.setOpen(true);
              }}
              data-testid="bot-doinc-open-talks"
            >
              View talks
            </QuietButton>
          ) : null}
          {canConfigureTeam ? (
            <QuietButton
              onClick={() =>
                void navigate({
                  to: "/bots/$botId/settings",
                  params: { botId: bot.id },
                  search: { tab: "team" },
                })
              }
              data-testid="bot-doinc-team-access"
            >
              When the team asks
            </QuietButton>
          ) : null}
        </div>
      ) : null}
    </Uno2Section>
  );
}

/**
 * Connections tab body: Telegram (with group chats & access) and DOINC when active.
 * Slack shows up here when it works — no "coming soon" row meanwhile (night QA 18.12).
 */
export function BotConnectionsSection(props: { readonly bot: BotProfile }) {
  return (
    <div className="flex flex-col gap-7" data-testid="bot-settings-connections">
      <BotTelegramSection bot={props.bot} />
      <BotDoincSection bot={props.bot} />
    </div>
  );
}

function TelegramConnectForm(props: {
  readonly bot: BotProfile;
  readonly connected: boolean;
  /** The service gave no link: it doesn't know the bot's username. */
  readonly usernameNeeded: boolean;
  readonly onDone: () => void;
  readonly onCancel?: () => void;
}) {
  const { bot, connected } = props;
  const telegram = bot.telegram;
  const { updateBot } = useBotMutations();
  const [token, setToken] = useState("");
  const [username, setUsername] = useState(connected ? (telegram?.username ?? "") : "");
  const [chatId, setChatId] = useState(connected ? (telegram?.chat_id ?? "") : "");
  const [showAdvanced, setShowAdvanced] = useState(Boolean(connected && telegram?.chat_id));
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
      toastManager.add({
        type: "success",
        title: connected ? "Telegram updated" : "Telegram connected",
        ...(saved.telegram?.chat_id || check.value.chatId
          ? {}
          : { description: "Press Link my Telegram to finish." }),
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

  const shown =
    problem ??
    (props.usernameNeeded
      ? {
          field: "username",
          error: `${telegram?.username ? "Check" : "Add"} the bot’s username, then try again.`,
        }
      : null);
  const fieldError = (field: string) =>
    shown?.field === field ? (
      <span className="text-xs font-normal text-destructive" role="alert">
        {shown.error}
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
            placeholder="@my_bot"
            aria-invalid={shown?.field === "username" || undefined}
            data-testid="bot-telegram-username"
          />
          {fieldError("username")}
        </label>
        {showAdvanced || problem?.field === "chatId" ? (
          <label className="flex flex-col gap-1.5 text-xs font-medium text-foreground">
            <span>
              Telegram chat ID{" "}
              <span className="font-normal text-muted-foreground">
                optional · Link my Telegram fills it in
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
        ) : (
          <div>
            <TextAction
              onClick={() => setShowAdvanced(true)}
              data-testid="bot-telegram-advanced"
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Set chat ID manually (optional)
            </TextAction>
          </div>
        )}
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
