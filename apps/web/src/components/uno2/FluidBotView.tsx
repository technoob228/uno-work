/**
 * Bot workspace (`/bots`, `/bots/$botId`) — the conversation is the screen.
 *
 * - 48px top bar: monogram, name and one quiet line of role; `Settings`,
 *   `Memory` and a `···` menu (New bot, Import existing assistant, Bot
 *   settings, and Access key only when not behind the `/_bots` proxy).
 * - A calm centered reading column: the person's messages in a soft bubble,
 *   the bot's replies as safe Markdown on the canvas with inline choice and
 *   report cards; the model and time appear only on hover.
 * - Active tasks fold into ONE line above the composer; it expands into a list
 *   with Answer / Steer / Stop and a step-by-step Trace.
 * - Memory is an editable slide-over.
 * - The right panel is the bot's co-working canvas: `Docs` opens the bot's
 *   documents there (editable), the bot opens what it made there as it
 *   replies, and what is open goes along with the next message (`Working on`).
 *
 * Zero colored side stripes, zero pills, zero emoji in the chrome.
 *
 * @module components/uno2/FluidBotView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenIcon,
  KeyRoundIcon,
  ListChecksIcon,
  PlusIcon,
  Settings2Icon,
  UploadIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { isActiveBotTask, isProxyBotsBaseUrl } from "../../uno2/fluidBotsClient";
import { resolveDefaultBotId } from "../../uno2/sidebar2.logic";
import { refreshWorkspaceUI } from "../../uno2/workspaceUiStore";
import type {
  BotChoiceCard,
  BotChoiceOption,
  BotMessage,
  BotProfile,
  BotTask,
} from "../../uno2/types";
import {
  readLastBotId,
  useBotMutations,
  useBotStream,
  useBotTasks,
  useConnectedComputers,
  useFluidBots,
  useFluidBotsAccessKey,
  writeLastBotId,
} from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAccessKeyCard, BotAccessKeyDialog, botServiceHost } from "./BotAccessKey";
import { BotCards, type BotPromptSender, choiceAnswer } from "./BotCards";
import { BotComposer, StarterPrompts } from "./BotComposer";
import { CreateBotDialog, ImportHermesDialog } from "./BotDialogs";
import { BotMemoryDrawer } from "./BotMemoryDrawer";
import { BotMessageContent } from "./BotMessageContent";
import { ActiveTasksBar, providerLabel, TASK_STATUS_LABEL } from "./BotTaskTrace";
import {
  BotMonogram,
  MoreMenuTrigger,
  PrimaryButton,
  QuietButton,
  TextAction,
  Uno2TopBar,
} from "./uno2Layout";
import { BotDocsMenu, BotPanelToggle } from "./BotDocsMenu";
import { BotDynamicBlocks } from "./BotDynamicBlocks";
import { useBotWorkspaceChangeSync } from "./botPanelAutoOpen";
import { useBotWorkspacePanel } from "./useBotWorkspacePanel";
import { useWorkspaceEnvironmentId } from "./WorkspaceComputerControls";

export { TASK_STATUS_LABEL } from "./BotTaskTrace";
export { memoryScopeLabel } from "./BotMemoryDrawer";
export { summarizeTaskBar as summarizeActiveTasks } from "./BotTaskTrace";

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** `Gemini · 10:42` — the provider in plain words, never model ids or roles. */
export function formatMessageFootnote(msg: BotMessage): string {
  const time = formatTime(msg.created_at);
  if (!msg.route) return time;
  const provider = providerLabel(msg.route.provider);
  return time ? `${provider} · ${time}` : provider;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ── Messages ─────────────────────────────────────────────────────────────────

function TaskLinks(props: {
  readonly message: BotMessage;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly onOpenTask: (taskId: string) => void;
}) {
  const taskIds = props.message.task_ids ?? [];
  if (taskIds.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {taskIds.map((taskId) => {
        const task = props.taskById.get(taskId);
        return (
          <button
            key={taskId}
            type="button"
            onClick={() => props.onOpenTask(taskId)}
            className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
          >
            <ListChecksIcon className="size-3.5 shrink-0" />
            <span className="truncate text-foreground/85">{task?.title ?? "Task"}</span>
            {task ? <span className="shrink-0">· {TASK_STATUS_LABEL[task.status]}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

function MessageItem(props: {
  readonly message: BotMessage;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly onOpenTask: (taskId: string) => void;
  readonly onChoose: (card: BotChoiceCard, option: BotChoiceOption) => Promise<void>;
  readonly onSendPrompt: BotPromptSender;
  readonly onOpenDoc: (docId: string) => void;
  readonly openDocId: string | null;
  readonly botId: string;
}) {
  const { message } = props;
  const hasCards = Boolean(message.cards && message.cards.length > 0);
  const hasBlocks = Boolean(message.blocks && message.blocks.length > 0);
  if (message.sender === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] whitespace-pre-wrap rounded-2xl bg-muted/60 px-4 py-2.5 text-[15px] leading-relaxed text-foreground [overflow-wrap:anywhere]">
          {message.text}
        </div>
      </div>
    );
  }
  // A system note is one quiet caption — unless it brings cards or blocks
  // (a scheduled report, a reminder with choices): those render like a bot's.
  if (message.sender === "system" && !hasCards && !hasBlocks) {
    return <p className="text-center text-xs text-muted-foreground">{message.text}</p>;
  }
  const extras = (
    <>
      {hasCards ? (
        <BotCards
          cards={message.cards ?? []}
          onChoose={props.onChoose}
          onSendPrompt={props.onSendPrompt}
        />
      ) : null}
      {hasBlocks ? (
        <BotDynamicBlocks
          blocks={message.blocks ?? []}
          botId={props.botId}
          onSendPrompt={props.onSendPrompt}
          onOpenDoc={props.onOpenDoc}
          openDocId={props.openDocId}
        />
      ) : null}
    </>
  );
  if (message.sender === "system") {
    return (
      <div data-testid={`bot-message-${message.id}`}>
        {message.text.trim() ? (
          <p className="mb-3 text-center text-xs text-muted-foreground">{message.text}</p>
        ) : null}
        {extras}
        <TaskLinks message={message} taskById={props.taskById} onOpenTask={props.onOpenTask} />
      </div>
    );
  }
  const footnote = formatMessageFootnote(message);
  return (
    <div className="group" data-testid={`bot-message-${message.id}`}>
      {message.text.trim() ? <BotMessageContent text={message.text} /> : null}
      {extras}
      <TaskLinks message={message} taskById={props.taskById} onOpenTask={props.onOpenTask} />
      {footnote ? (
        <p
          data-testid="bot-message-route"
          className="mt-1.5 text-xs text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100"
        >
          {footnote}
        </p>
      ) : null}
    </div>
  );
}

/** The bot service is down or answered 404/5xx: say so calmly, offer one retry. */
function BotsUnreachableCard(props: {
  readonly error: unknown;
  readonly retrying: boolean;
  readonly onRetry: () => void;
}) {
  const detail = errorText(props.error).trim();
  return (
    <div
      className="mx-auto mt-[14vh] flex w-full max-w-[420px] flex-col items-center gap-3 rounded-xl border border-border bg-card px-6 py-7 text-center"
      data-testid="bot-service-error"
      role="alert"
    >
      <p className="text-[15px] font-medium text-foreground">Couldn't reach your bots.</p>
      {detail ? (
        <p className="line-clamp-2 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {detail}
        </p>
      ) : null}
      <QuietButton disabled={props.retrying} onClick={props.onRetry} data-testid="bot-retry">
        {props.retrying ? "Trying…" : "Try again"}
      </QuietButton>
    </div>
  );
}

/** Behind the `/_bots` proxy a 401 means the Work session ended — no key to type. */
function SessionEndedCard() {
  return (
    <div
      className="mx-auto mt-[14vh] flex max-w-[420px] flex-col items-center gap-3 text-center"
      data-testid="bot-session-ended"
    >
      <p className="text-[15px] text-foreground">Your session ended.</p>
      <p className="text-[13px] text-muted-foreground">Sign in again to reach your bots.</p>
      <PrimaryButton onClick={() => window.location.reload()}>Reload</PrimaryButton>
    </div>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function FluidBotView(props: {
  readonly botId?: string | undefined;
  /** Open this doc in the right panel once the bot is ready (`?doc=`). */
  readonly initialDocId?: string | undefined;
  /** Prefill the composer once the bot is ready (`?draft=`). */
  readonly initialDraft?: string | undefined;
  /** `initialDocId` / `initialDraft` were used: clear them from the address. */
  readonly onInitialSearchConsumed?: (() => void) | undefined;
}) {
  const navigate = useNavigate();
  const {
    bots,
    isLoading,
    isError,
    isFetching,
    error: botsError,
    authRequired,
    keyRejected,
    baseUrl,
    mode,
    hasApiKey,
  } = useFluidBots();
  const { reload } = useFluidBotsAccessKey();
  const viaProxy = isProxyBotsBaseUrl(baseUrl);
  // Sample bots asked for with `?demo=1` while the live service is down. A live
  // service that fails shows the error card instead — never samples.
  const showingSamples = Boolean(baseUrl) && mode === "demo" && !isLoading && !isError;

  const activeBot: BotProfile | null = useMemo(() => {
    const requested = props.botId ? bots.find((bot) => bot.id === props.botId) : undefined;
    if (requested) return requested;
    const fallbackId = resolveDefaultBotId(bots, readLastBotId());
    return bots.find((bot) => bot.id === fallbackId) ?? null;
  }, [bots, props.botId]);
  const botId = activeBot?.id ?? null;

  useEffect(() => {
    if (botId) writeLastBotId(botId);
  }, [botId]);

  const streamQuery = useBotStream(botId);
  const tasksQuery = useBotTasks(botId);
  const computers = useConnectedComputers();
  const { sendMessage, steerTask } = useBotMutations();
  const workspaceEnvironmentId = useWorkspaceEnvironmentId();
  const panel = useBotWorkspacePanel({
    botId,
    environmentId: workspaceEnvironmentId,
    messages: streamQuery.data?.messages,
  });

  const [draft, setDraft] = useState("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [focusTaskId, setFocusTaskId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [accessKeyOpen, setAccessKeyOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // A different bot starts clean.
  useEffect(() => {
    setDraft("");
    setFocusTaskId(null);
    setTasksExpanded(false);
  }, [botId]);

  // The bot changed the sidebar, Home or look: morph them live.
  useBotWorkspaceChangeSync({
    botId,
    messages: streamQuery.data?.messages,
    onWorkspaceChange: () => void refreshWorkspaceUI(),
  });

  // `?draft=` / `?doc=`: after the reset above, so the draft survives it.
  const { initialDraft, initialDocId, onInitialSearchConsumed } = props;
  const consumeInitialSearch = useEffectEvent(() => onInitialSearchConsumed?.());
  useEffect(() => {
    if (!botId || !initialDraft) return;
    setDraft(initialDraft);
    consumeInitialSearch();
  }, [botId, initialDraft]);
  const openInitialDoc = useEffectEvent((docId: string) => void panel.openDoc(docId, "person"));
  useEffect(() => {
    if (!botId || !initialDocId || !panel.available) return;
    openInitialDoc(initialDocId);
    consumeInitialSearch();
  }, [botId, initialDocId, panel.available]);

  const messages = useMemo(() => streamQuery.data?.messages ?? [], [streamQuery.data?.messages]);
  const allTasks = useMemo(
    () => tasksQuery.data ?? streamQuery.data?.active_tasks ?? [],
    [streamQuery.data?.active_tasks, tasksQuery.data],
  );
  const activeTasks = useMemo(() => allTasks.filter(isActiveBotTask), [allTasks]);
  const finishedTasks = useMemo(
    () => allTasks.filter((task) => !isActiveBotTask(task)),
    [allTasks],
  );
  const taskById = useMemo(
    () => new Map(allTasks.map((task) => [task.id, task] as const)),
    [allTasks],
  );

  // Keep the newest message in view.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, botId]);

  const send = async (text: string, projectHint: string): Promise<boolean> => {
    if (!botId || !text.trim() || sendMessage.isPending) return false;
    const previous = draft;
    setDraft("");
    try {
      await sendMessage.mutateAsync({
        botId,
        input: {
          text,
          ...(projectHint ? { project_hint: projectHint } : {}),
          ...(panel.activePanel ? { active_panel: panel.activePanel } : {}),
        },
      });
      panel.resetDetach();
      return true;
    } catch (error) {
      setDraft(previous);
      toastManager.add({ type: "error", title: "Message not sent", description: errorText(error) });
      return false;
    }
  };

  const steer = async (taskId: string, text: string) => {
    if (!botId) return;
    await steerTask.mutateAsync({ botId, taskId, input: { text } });
  };

  const choose = async (card: BotChoiceCard, option: BotChoiceOption) => {
    const answer = choiceAnswer(option);
    try {
      if (card.task_id) await steer(card.task_id, answer);
      else if (botId) await sendMessage.mutateAsync({ botId, input: { text: answer } });
    } catch (error) {
      toastManager.add({ type: "error", title: "Answer not sent", description: errorText(error) });
      throw error;
    }
  };

  /** A button in a card or block answers for the person: the prompt goes as their message. */
  const sendPrompt: BotPromptSender = async (text) => {
    if (!botId || !text.trim()) return;
    try {
      await sendMessage.mutateAsync({
        botId,
        input: { text, ...(panel.activePanel ? { active_panel: panel.activePanel } : {}) },
      });
    } catch (error) {
      toastManager.add({ type: "error", title: "Message not sent", description: errorText(error) });
      throw error;
    }
  };

  const openDoc = (docId: string) => void panel.openDoc(docId, "person");

  const openTask = (taskId: string) => {
    setTasksExpanded(true);
    setFocusTaskId(taskId);
  };

  const openSettings = () => {
    if (botId) void navigate({ to: "/bots/$botId/settings", params: { botId } });
  };

  const ready = Boolean(activeBot) && !authRequired;

  return (
    <SidebarInset className="relative h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="fluid-bot-view">
        <Uno2TopBar
          actions={
            <>
              {ready && activeBot ? (
                <>
                  <BotDocsMenu
                    botId={activeBot.id}
                    openDocId={panel.openDocId}
                    onOpenDoc={openDoc}
                  />
                  <button
                    type="button"
                    onClick={openSettings}
                    data-testid="open-bot-settings"
                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                  >
                    <Settings2Icon className="size-4" />
                    <span className="hidden sm:inline">Settings</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setMemoryOpen((prev) => !prev)}
                    aria-pressed={memoryOpen}
                    data-testid="toggle-bot-memory"
                    className={cn(
                      "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors",
                      memoryOpen
                        ? "bg-muted/70 text-foreground"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <BookOpenIcon className="size-4" />
                    <span className="hidden sm:inline">Memory</span>
                  </button>
                  {panel.available ? (
                    <BotPanelToggle
                      open={panel.open}
                      tabCount={panel.tabCount}
                      unseenCount={panel.unseenCount}
                      onToggle={panel.toggle}
                    />
                  ) : null}
                </>
              ) : null}
              <Menu>
                <MoreMenuTrigger label="Bot options" testId="bot-options-menu" />
                <MenuPopup align="end" side="bottom" className="min-w-52">
                  <MenuItem onClick={() => setCreateOpen(true)} data-testid="open-create-bot">
                    <PlusIcon />
                    New bot
                  </MenuItem>
                  <MenuItem onClick={() => setImportOpen(true)} data-testid="open-import-hermes">
                    <UploadIcon />
                    Import existing assistant
                  </MenuItem>
                  {ready ? (
                    <MenuItem onClick={openSettings}>
                      <Settings2Icon />
                      Bot settings
                    </MenuItem>
                  ) : null}
                  {baseUrl && !viaProxy ? (
                    <>
                      <MenuSeparator />
                      <MenuItem
                        onClick={() => setAccessKeyOpen(true)}
                        data-testid="open-bot-access-key"
                      >
                        <KeyRoundIcon />
                        Access key
                      </MenuItem>
                    </>
                  ) : null}
                </MenuPopup>
              </Menu>
            </>
          }
        >
          {ready && activeBot ? (
            <>
              <BotMonogram name={activeBot.name} size="md" />
              <h1 className="shrink-0 truncate text-sm font-medium">{activeBot.name}</h1>
              {activeBot.role ? (
                <p className="hidden min-w-0 truncate text-[13px] text-muted-foreground md:block">
                  {activeBot.role}
                </p>
              ) : null}
            </>
          ) : (
            <h1 className="text-sm font-medium">Bots</h1>
          )}
        </Uno2TopBar>

        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="bot-stream">
          <div className="mx-auto flex w-full max-w-[720px] flex-col gap-8 px-6 pt-6 pb-10">
            {showingSamples ? (
              <p
                className="text-center text-xs text-muted-foreground"
                data-testid="bot-service-unreachable"
              >
                Can't reach {viaProxy ? "your bots" : botServiceHost(baseUrl)} — showing sample
                bots.{" "}
                <TextAction className="inline" disabled={isFetching} onClick={() => void reload()}>
                  Try again
                </TextAction>
              </p>
            ) : null}
            {isLoading ? null : authRequired ? (
              viaProxy ? (
                <SessionEndedCard />
              ) : (
                <BotAccessKeyCard baseUrl={baseUrl} rejected={keyRejected} />
              )
            ) : isError && !activeBot ? (
              <BotsUnreachableCard
                error={botsError}
                retrying={isFetching}
                onRetry={() => void reload()}
              />
            ) : !activeBot ? (
              <div className="flex flex-col items-center gap-4 pt-[18vh] text-center">
                <p className="text-[15px] text-muted-foreground">
                  A bot answers right away and works in the background.
                </p>
                <PrimaryButton onClick={() => setCreateOpen(true)}>
                  <PlusIcon />
                  New bot
                </PrimaryButton>
              </div>
            ) : streamQuery.isLoading ? null : messages.length === 0 ? (
              <StarterPrompts bot={activeBot} onPick={setDraft} />
            ) : (
              messages.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  taskById={taskById}
                  onOpenTask={openTask}
                  onChoose={choose}
                  onSendPrompt={sendPrompt}
                  onOpenDoc={openDoc}
                  openDocId={panel.openDocId}
                  botId={activeBot.id}
                />
              ))
            )}
          </div>
        </div>

        {ready && activeBot ? (
          <div className="shrink-0 px-6 pb-5">
            <div className="mx-auto w-full max-w-[720px]">
              <ActiveTasksBar
                botId={activeBot.id}
                activeTasks={activeTasks}
                finishedTasks={finishedTasks}
                computers={computers}
                expanded={tasksExpanded}
                onExpandedChange={setTasksExpanded}
                focusTaskId={focusTaskId}
                busy={steerTask.isPending}
                onSteer={async (task, text) => {
                  try {
                    await steer(task.id, text);
                    toastManager.add({
                      type: "success",
                      title: task.status === "waiting_user" ? "Answer sent" : "Sent to the task",
                    });
                  } catch (error) {
                    toastManager.add({
                      type: "error",
                      title: "Not sent",
                      description: errorText(error),
                    });
                  }
                }}
                onStop={async (task) => {
                  await steerTask.mutateAsync({
                    botId: activeBot.id,
                    taskId: task.id,
                    input: { text: "Stopped by you", cancel: true },
                  });
                  toastManager.add({ type: "info", title: `Stopped “${task.title}”` });
                }}
              />
              <BotComposer
                botName={activeBot.name}
                projects={activeBot.projects}
                draft={draft}
                onDraftChange={setDraft}
                busy={sendMessage.isPending}
                onSend={send}
                activePanel={
                  panel.activePanel
                    ? {
                        title: panel.activePanel.title,
                        ...(panel.activePanel.kind ? { kind: panel.activePanel.kind } : {}),
                        onDetach: panel.detach,
                      }
                    : null
                }
              />
            </div>
          </div>
        ) : null}
      </div>

      {memoryOpen && activeBot && !authRequired ? (
        <BotMemoryDrawer
          botId={activeBot.id}
          botName={activeBot.name}
          projects={activeBot.projects}
          onClose={() => setMemoryOpen(false)}
        />
      ) : null}

      <CreateBotDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(newBotId) => void navigate({ to: "/bots/$botId", params: { botId: newBotId } })}
      />
      {!viaProxy ? (
        <BotAccessKeyDialog
          open={accessKeyOpen}
          onOpenChange={setAccessKeyOpen}
          baseUrl={baseUrl}
          hasKey={hasApiKey}
        />
      ) : null}
      <ImportHermesDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={(newBotId) =>
          void navigate({ to: "/bots/$botId", params: { botId: newBotId } })
        }
      />
    </SidebarInset>
  );
}
