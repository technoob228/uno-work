/**
 * Bot screen (CONTRACTS.md §2.3) — the conversation is the screen.
 *
 * - 48px top bar: bot name, a quiet `Memory` toggle (closed by default) and a
 *   `···` menu (New bot, Import from Hermes, Access key). Nothing else.
 * - A live bot service that answers `401` shows one calm key card instead of
 *   the conversation — never sample bots pretending to be yours.
 * - A calm centered reading column: the user's messages in a soft neutral
 *   bubble, the bot's replies as borderless prose on the canvas; the model and
 *   time appear only on hover.
 * - Active tasks fold into ONE line above the composer
 *   (`2 active · Fix VPS version check, Uno Cut 4K proxy`); it expands into a
 *   `divide-y` list with quiet `Steer` / `Stop` actions.
 * - Memory is a slide-over with plain notes grouped by scope.
 *
 * Zero colored side stripes, zero pills, zero emoji.
 *
 * @module components/uno2/FluidBotView
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowUpIcon,
  BookOpenIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  ExternalLinkIcon,
  FolderIcon,
  KeyRoundIcon,
  ListChecksIcon,
  PlusIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { isActiveBotTask } from "../../uno2/fluidBotsClient";
import type { BotMessage, BotProfile, BotTask } from "../../uno2/types";
import {
  useBotMemory,
  useBotMutations,
  useBotStream,
  useBotTasks,
  useFluidBots,
  useFluidBotsAccessKey,
} from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { BotAccessKeyCard, BotAccessKeyDialog, botServiceHost } from "./BotAccessKey";
import { CreateBotDialog, ImportHermesDialog } from "./BotDialogs";
import {
  BotMonogram,
  MoreMenuTrigger,
  PrimaryButton,
  StatusDot,
  TextAction,
  Uno2TopBar,
} from "./uno2Layout";

export const TASK_STATUS_LABEL: Readonly<Record<BotTask["status"], string>> = {
  queued: "Queued",
  running: "Running",
  waiting_user: "Needs input",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** `Gemini · 10:42` — the provider in plain words, never model ids or roles. */
export function formatMessageFootnote(msg: BotMessage): string {
  const time = formatTime(msg.created_at);
  if (!msg.route) return time;
  const provider = msg.route.provider.charAt(0).toUpperCase() + msg.route.provider.slice(1);
  return time ? `${provider} · ${time}` : provider;
}

/** `bot` → General, `project:uno-2.0` → uno-2.0. */
export function memoryScopeLabel(scope: string): string {
  if (scope === "bot") return "General";
  if (scope.startsWith("project:")) return scope.slice("project:".length);
  return scope;
}

/** One quiet line for the collapsed tasks bar. */
export function summarizeActiveTasks(tasks: readonly BotTask[]): string {
  return tasks.map((task) => task.title).join(", ");
}

// ── Active tasks ─────────────────────────────────────────────────────────────

function TaskRow(props: {
  readonly task: BotTask;
  readonly detailsOpen: boolean;
  readonly onToggleDetails: () => void;
  readonly onSteer: (text: string) => Promise<void>;
  readonly onStop: () => Promise<void>;
  readonly busy: boolean;
}) {
  const [steering, setSteering] = useState(false);
  const [steerText, setSteerText] = useState("");
  const active = isActiveBotTask(props.task);

  const submitSteer = async () => {
    const text = steerText.trim();
    if (!text) return;
    await props.onSteer(text);
    setSteerText("");
    setSteering(false);
  };

  return (
    <div className="px-4 py-3" data-testid={`bot-task-card-${props.task.id}`}>
      <div className="flex items-start gap-4">
        <button
          type="button"
          onClick={props.onToggleDetails}
          aria-expanded={props.detailsOpen}
          className="min-w-0 flex-1 cursor-pointer text-left"
        >
          <p className="truncate text-[13px] font-medium text-foreground">{props.task.title}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {TASK_STATUS_LABEL[props.task.status]}
            {props.task.summary ? ` · ${props.task.summary}` : ""}
          </p>
        </button>
        {active ? (
          <div className="flex shrink-0 items-center gap-3 pt-0.5">
            <TextAction
              disabled={props.busy}
              onClick={() => setSteering((prev) => !prev)}
              data-testid={`steer-toggle-${props.task.id}`}
            >
              Steer
            </TextAction>
            <TextAction
              disabled={props.busy}
              onClick={() => void props.onStop()}
              data-testid={`cancel-task-${props.task.id}`}
            >
              Stop
            </TextAction>
          </div>
        ) : null}
      </div>

      {steering ? (
        <form
          className="mt-2.5 flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submitSteer();
          }}
        >
          <input
            autoFocus
            value={steerText}
            onChange={(event) => setSteerText(event.target.value)}
            placeholder="Tell the task what to change"
            className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-[13px] outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25"
          />
          <button
            type="submit"
            disabled={props.busy || !steerText.trim()}
            className="h-8 shrink-0 cursor-pointer rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 disabled:cursor-default disabled:opacity-50"
          >
            Send
          </button>
        </form>
      ) : null}

      {props.detailsOpen ? (
        <div className="mt-2.5 space-y-1.5 text-xs text-muted-foreground">
          {props.task.rules.map((rule) => (
            <p key={rule}>{rule}</p>
          ))}
          {(props.task.steering_queue ?? []).map((item) => (
            <p key={item} className="text-foreground/80">
              You: {item}
            </p>
          ))}
          {(props.task.artifact_urls ?? []).slice(0, 1).map((url) => (
            <a
              key={url}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-medium text-foreground/80 hover:text-foreground"
            >
              Open log
              <ExternalLinkIcon className="size-3" />
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ActiveTasksBar(props: {
  readonly activeTasks: readonly BotTask[];
  readonly finishedTasks: readonly BotTask[];
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly selectedTaskId: string | null;
  readonly onSelectTask: (taskId: string | null) => void;
  readonly onSteer: (task: BotTask, text: string) => Promise<void>;
  readonly onStop: (task: BotTask) => Promise<void>;
  readonly busy: boolean;
}) {
  const [showFinished, setShowFinished] = useState(false);
  if (props.activeTasks.length === 0) return null;
  const needsInput = props.activeTasks.some((task) => task.status === "waiting_user");
  const visible = showFinished ? [...props.activeTasks, ...props.finishedTasks] : props.activeTasks;

  return (
    <section
      data-testid="bot-active-tasks-shelf"
      className="mb-2 overflow-hidden rounded-xl border border-border bg-card"
    >
      <button
        type="button"
        onClick={() => props.onExpandedChange(!props.expanded)}
        aria-expanded={props.expanded}
        className="flex h-10 w-full cursor-pointer items-center gap-2.5 px-4 text-left text-[13px] transition-colors hover:bg-muted/30"
      >
        <StatusDot tone={needsInput ? "attention" : "ok"} />
        <span className="shrink-0 font-medium text-foreground">
          {props.activeTasks.length} active
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {summarizeActiveTasks(props.activeTasks)}
        </span>
        {props.expanded ? (
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>

      {props.expanded ? (
        <div className="divide-y divide-border border-t border-border">
          {visible.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              busy={props.busy}
              detailsOpen={props.selectedTaskId === task.id}
              onToggleDetails={() =>
                props.onSelectTask(props.selectedTaskId === task.id ? null : task.id)
              }
              onSteer={(text) => props.onSteer(task, text)}
              onStop={() => props.onStop(task)}
            />
          ))}
          {props.finishedTasks.length > 0 ? (
            <div className="px-4 py-2">
              <TextAction onClick={() => setShowFinished((prev) => !prev)}>
                {showFinished ? "Hide finished" : `Show finished (${props.finishedTasks.length})`}
              </TextAction>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

// ── Memory slide-over ────────────────────────────────────────────────────────

function BotMemoryPanel(props: {
  readonly botId: string;
  readonly botName: string;
  readonly onClose: () => void;
}) {
  const memoryQuery = useBotMemory(props.botId);
  const scopes = useMemo(() => {
    const entries = Object.entries(memoryQuery.data?.scopes ?? {});
    // General first, then projects in name order.
    return entries.toSorted(([a], [b]) => {
      if (a === "bot") return -1;
      if (b === "bot") return 1;
      return a.localeCompare(b);
    });
  }, [memoryQuery.data]);

  return (
    <aside
      data-testid="bot-memory-panel"
      aria-label="Memory"
      className="absolute inset-y-0 right-0 z-20 flex w-full max-w-[360px] flex-col border-s border-border bg-background shadow-float"
    >
      <div className="flex h-12 shrink-0 items-center justify-between px-5">
        <h2 className="text-sm font-medium">Memory</h2>
        <button
          type="button"
          aria-label="Close memory"
          onClick={props.onClose}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8">
        <p className="text-[13px] text-muted-foreground">
          What {props.botName} remembers. It updates as you talk.
        </p>
        {scopes.length === 0 ? (
          <p className="mt-6 text-[13px] text-muted-foreground">Nothing saved yet.</p>
        ) : (
          scopes.map(([scope, data]) => (
            <section key={scope} className="mt-6 flex flex-col gap-2">
              <h3 className="px-1 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
                {memoryScopeLabel(scope)}
              </h3>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
                {data.facts.length === 0 ? (
                  <p className="px-4 py-3 text-[13px] text-muted-foreground">Nothing saved yet.</p>
                ) : (
                  data.facts.map((fact) => (
                    <p
                      key={fact.id}
                      className="px-4 py-3 text-[13px] leading-relaxed text-foreground"
                    >
                      {fact.text}
                    </p>
                  ))
                )}
              </div>
            </section>
          ))
        )}
      </div>
    </aside>
  );
}

// ── Messages ─────────────────────────────────────────────────────────────────

function MessageItem(props: {
  readonly message: BotMessage;
  readonly taskById: ReadonlyMap<string, BotTask>;
  readonly onOpenTask: (taskId: string) => void;
}) {
  const { message } = props;
  if (message.sender === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[82%] whitespace-pre-wrap rounded-2xl bg-muted/60 px-4 py-2.5 text-[15px] leading-relaxed text-foreground">
          {message.text}
        </div>
      </div>
    );
  }
  if (message.sender === "system") {
    return <p className="text-center text-xs text-muted-foreground">{message.text}</p>;
  }
  const footnote = formatMessageFootnote(message);
  return (
    <div className="group">
      <div className="whitespace-pre-wrap text-[15px] leading-7 text-foreground">
        {message.text}
      </div>
      {message.task_ids && message.task_ids.length > 0 ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {message.task_ids.map((taskId) => {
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
      ) : null}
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

// ── Composer ─────────────────────────────────────────────────────────────────

function ProjectPicker(props: {
  readonly projects: readonly string[];
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  if (props.projects.length === 0) return <span />;
  return (
    <Menu>
      <MenuTrigger
        data-testid="bot-project-picker"
        className="inline-flex h-7 max-w-56 cursor-pointer items-center gap-1.5 rounded-full border border-border px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground data-[popup-open]:bg-muted/50"
      >
        <FolderIcon className="size-3.5 shrink-0" />
        <span className="truncate">{props.value || "Any project"}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="min-w-48">
        <MenuRadioGroup value={props.value} onValueChange={(value) => props.onChange(value)}>
          <MenuRadioItem value="">Any project</MenuRadioItem>
          {props.projects.map((slug) => (
            <MenuRadioItem key={slug} value={slug}>
              {slug}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

// ── Screen ───────────────────────────────────────────────────────────────────

export function FluidBotView(props: { readonly botId?: string | undefined }) {
  const navigate = useNavigate();
  const {
    bots,
    isLoading,
    isError,
    isFetching,
    authRequired,
    keyRejected,
    baseUrl,
    mode,
    hasApiKey,
  } = useFluidBots();
  const { reload } = useFluidBotsAccessKey();
  // A configured live service we couldn't reach: say so, don't pass samples off as real.
  const showingSamples = Boolean(baseUrl) && mode === "demo" && !isLoading;
  const activeBot: BotProfile | null = useMemo(() => {
    if (bots.length === 0) return null;
    if (props.botId) return bots.find((bot) => bot.id === props.botId) ?? bots[0] ?? null;
    return bots.find((bot) => bot.id === "jarvis") ?? bots[0] ?? null;
  }, [bots, props.botId]);

  const botId = activeBot?.id ?? null;
  const streamQuery = useBotStream(botId);
  const tasksQuery = useBotTasks(botId);
  const { sendMessage, steerTask } = useBotMutations();

  const [draft, setDraft] = useState("");
  const [projectHint, setProjectHint] = useState("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [tasksExpanded, setTasksExpanded] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [accessKeyOpen, setAccessKeyOpen] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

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

  const handleSend = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!botId || !draft.trim() || sendMessage.isPending) return;
    const text = draft.trim();
    setDraft("");
    try {
      await sendMessage.mutateAsync({
        botId,
        input: { text, ...(projectHint ? { project_hint: projectHint } : {}) },
      });
    } catch (error) {
      setDraft(text);
      toastManager.add({
        type: "error",
        title: "Message not sent",
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const openTask = (taskId: string) => {
    setTasksExpanded(true);
    setSelectedTaskId(taskId);
  };

  const draftRows = Math.min(8, Math.max(1, draft.split("\n").length));

  return (
    <SidebarInset className="relative h-dvh min-h-0 overflow-hidden bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="fluid-bot-view">
        <Uno2TopBar
          actions={
            <>
              <button
                type="button"
                onClick={() => setMemoryOpen((prev) => !prev)}
                aria-pressed={memoryOpen}
                data-testid="toggle-bot-memory"
                disabled={!botId}
                className={cn(
                  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors disabled:cursor-default disabled:opacity-50",
                  memoryOpen
                    ? "bg-muted/70 text-foreground"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <BookOpenIcon className="size-4" />
                Memory
              </button>
              <Menu>
                <MoreMenuTrigger label="Bot options" testId="bot-options-menu" />
                <MenuPopup align="end" side="bottom" className="min-w-48">
                  <MenuItem onClick={() => setCreateOpen(true)} data-testid="open-create-bot">
                    <PlusIcon />
                    New bot
                  </MenuItem>
                  <MenuItem onClick={() => setImportOpen(true)} data-testid="open-import-hermes">
                    <UploadIcon />
                    Import from Hermes
                  </MenuItem>
                  {baseUrl ? (
                    <MenuItem
                      onClick={() => setAccessKeyOpen(true)}
                      data-testid="open-bot-access-key"
                    >
                      <KeyRoundIcon />
                      Access key
                    </MenuItem>
                  ) : null}
                </MenuPopup>
              </Menu>
            </>
          }
        >
          {activeBot && !authRequired ? (
            <>
              <BotMonogram name={activeBot.name} size="md" />
              <h1 className="truncate text-sm font-medium">{activeBot.name}</h1>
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
                Can't reach {botServiceHost(baseUrl)} — showing sample bots.{" "}
                <TextAction className="inline" disabled={isFetching} onClick={() => void reload()}>
                  Try again
                </TextAction>
              </p>
            ) : null}
            {isLoading ? null : authRequired ? (
              <BotAccessKeyCard baseUrl={baseUrl} rejected={keyRejected} />
            ) : isError && !activeBot ? (
              <div className="flex flex-col items-center gap-3 pt-[18vh] text-center">
                <p className="text-[15px] text-muted-foreground">Couldn't load your bots.</p>
                <TextAction disabled={isFetching} onClick={() => void reload()}>
                  Try again
                </TextAction>
              </div>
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
            ) : messages.length === 0 ? (
              <p className="pt-[18vh] text-center text-[15px] text-muted-foreground">
                Write to {activeBot.name} — no threads to pick, just talk.
              </p>
            ) : (
              messages.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  taskById={taskById}
                  onOpenTask={openTask}
                />
              ))
            )}
          </div>
        </div>

        {activeBot && !authRequired ? (
          <div className="shrink-0 px-6 pb-5">
            <div className="mx-auto w-full max-w-[720px]">
              <ActiveTasksBar
                activeTasks={activeTasks}
                finishedTasks={finishedTasks}
                expanded={tasksExpanded}
                onExpandedChange={setTasksExpanded}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                busy={steerTask.isPending}
                onSteer={async (task, text) => {
                  await steerTask.mutateAsync({
                    botId: activeBot.id,
                    taskId: task.id,
                    input: { text },
                  });
                  toastManager.add({ type: "success", title: "Sent to the task" });
                }}
                onStop={async (task) => {
                  await steerTask.mutateAsync({
                    botId: activeBot.id,
                    taskId: task.id,
                    input: { text: "Stopped by you", cancel: true },
                  });
                  toastManager.add({ type: "info", title: `Stopped "${task.title}"` });
                }}
              />

              <form
                onSubmit={(event) => void handleSend(event)}
                className="rounded-2xl border border-border bg-card shadow-xs transition-colors focus-within:border-foreground/20"
              >
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  placeholder={`Message ${activeBot.name}`}
                  rows={draftRows}
                  aria-label={`Message ${activeBot.name}`}
                  data-testid="bot-message-input"
                  className="block w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70"
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      void handleSend();
                    }
                  }}
                />
                <div className="flex items-center justify-between gap-2 px-3 pb-3">
                  <ProjectPicker
                    projects={activeBot.projects}
                    value={projectHint}
                    onChange={setProjectHint}
                  />
                  <button
                    type="submit"
                    aria-label="Send"
                    disabled={sendMessage.isPending || !draft.trim()}
                    data-testid="bot-message-send"
                    className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-foreground text-background transition-colors hover:bg-foreground/90 disabled:cursor-default disabled:bg-foreground/15 disabled:text-background"
                  >
                    <ArrowUpIcon className="size-4" />
                  </button>
                </div>
              </form>
            </div>
          </div>
        ) : null}
      </div>

      {memoryOpen && activeBot && !authRequired ? (
        <BotMemoryPanel
          botId={activeBot.id}
          botName={activeBot.name}
          onClose={() => setMemoryOpen(false)}
        />
      ) : null}

      <CreateBotDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreated={(newBotId) => void navigate({ to: "/bots/$botId", params: { botId: newBotId } })}
      />
      <BotAccessKeyDialog
        open={accessKeyOpen}
        onOpenChange={setAccessKeyOpen}
        baseUrl={baseUrl}
        hasKey={hasApiKey}
      />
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
